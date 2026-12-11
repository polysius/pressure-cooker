// The runner of one Agent: the one claude process it may have, and how its output and the Board's Deliveries flow
// into each other. The runner keeps independent facts about the process, and the Agent's status is a pure function
// of them (`agentStatus`), so no two transitions can contradict each other. The Board keeps the Agent's status,
// session, model and effort. The runner owns only the process, the facts and their timers.
import fs from 'node:fs';
import path from 'node:path';
import type { Board, PendingDelivery } from '../core/board';
import type { Agent, AgentId, AgentStatus, Author, Effort, Message, MessageId, Thread } from '../core/model';
import { ClaudeProcess, cleanClaudeEnv, type ClaudeCommand, type ExitInfo } from './claude-process';
import { deliveryText, type TranscriptEntry } from './delivery-text';
import { echoMatches, streamJsonArgs, type ClaudeOutput } from './protocol';
import { buildSystemPrompt } from './system-prompt';

/** How the `janko` MCP server is started for each Agent, as an entry in its `--mcp-config` file. */
export interface McpLaunch {
  command: string;
  /** The built MCP script, `dist/mcp.cjs`. */
  args: readonly string[];
  /** Extra environment for the MCP server only, such as ELECTRON_RUN_AS_NODE when `command` is Electron. */
  env?: Record<string, string>;
}

export interface LaunchConfig {
  claude: ClaudeCommand;
  mcp: McpLaunch;
  /** Where the `mcp/<agentId>.json` config files go. */
  dataDir: string;
  boardUrl: string;
  /** The environment to clean and give to claude. */
  baseEnv: NodeJS.ProcessEnv;
}

export interface Timing {
  /** Overrides `settings.idleTimeoutMinutes`. For tests. */
  idleTimeoutMs: number | null;
  /**
   * How long to wait for a turn that claude owes us. Deliveries it has not read when this runs out are written
   * again, once, and then given up on. After the last background task finishes, a wake turn that does not come in
   * this time is given up on. Neither wait counts while a turn runs.
   */
  redeliverMs: number;
  /** How long an interrupt may take before the process is killed instead. */
  stopGraceMs: number;
}

type Timer = ReturnType<typeof setTimeout>;

/** What a tool line shows when its process ended before the tool's result came. */
export const TOOL_STOPPED_OUTPUT = 'Stopped before it finished.';

/** A Delivery written to the process that claude has not echoed yet. */
export interface UnreadDelivery {
  messageId: MessageId;
  /** What was written. claude echoes the same text when it reads the Message. */
  text: string;
  /** How many times it was written. It is re-sent once, so this is 1 or 2. */
  writes: number;
}

/** How often a Delivery may be written. After the second write, claude most likely read it and its echo was not recognised. */
const MAX_WRITES = 2;

/** Independent facts about a running process. Each changes on its own event, and the status follows from them. */
export interface Facts {
  /** From a turn's start to its end. */
  turnInFlight: boolean;
  /** Written, not yet echoed, in write order. They stay `pending` on the Board until claude echoes them. */
  unread: UnreadDelivery[];
  /** Ids from the latest `background_tasks_changed`. They die with the process. */
  backgroundTasks: string[];
  /** The list went from tasks to none, so claude starts a turn of its own. Cleared by the next turn start. */
  wakeExpected: boolean;
  /** Stop sent an interrupt. Only the Messages unread at that moment are dropped if it comes to a kill. */
  stopping: { graceTimer: Timer; dropOnKill: MessageId[] } | null;
  /** The model or effort changed. At the next Idle moment the process is replaced if they still differ from its own. */
  recycleWanted: boolean;
}

function newFacts(): Facts {
  return { turnInFlight: false, unread: [], backgroundTasks: [], wakeExpected: false, stopping: null, recycleWanted: false };
}

/** Idle is the absence of everything that keeps an Agent busy, so every busy thing is listed here and nowhere else. */
export function agentStatus(facts: Facts | null): AgentStatus {
  if (facts === null) return 'idle'; // no process is running
  const busy =
    facts.turnInFlight ||
    facts.unread.length > 0 ||
    facts.backgroundTasks.length > 0 ||
    facts.wakeExpected ||
    facts.stopping !== null;
  return busy ? 'working' : 'idle';
}

export type StopDecision = 'nothing' | 'interrupt' | 'kill';

/**
 * Stop always ends with the Agent Idle and nothing running until the next Message. A lone step is interrupted and
 * the process survives. Anything else outlives an interrupt (background tasks, a Message claude would run next, a
 * wake turn) or has no step to interrupt (a process that has not started its turn), so the process is killed.
 */
export function decideStop(facts: Facts | null): StopDecision {
  if (facts === null || facts.stopping !== null || agentStatus(facts) === 'idle') return 'nothing';
  const onlyAStep = facts.turnInFlight && facts.unread.length === 0 && facts.backgroundTasks.length === 0 && !facts.wakeExpected;
  return onlyAStep ? 'interrupt' : 'kill';
}

/** The note Stop posts after killing the process. */
export function stopNote(hadBackgroundTasks: boolean, droppedCount: number): string {
  const tasks = hadBackgroundTasks ? ' Its background tasks were stopped too.' : '';
  if (droppedCount === 0) return `Stopped.${tasks}`;
  const unread =
    droppedCount === 1
      ? '1 Message it had not read yet was not delivered. Send it again if you still want it.'
      : `${droppedCount} Messages it had not read yet were not delivered. Send them again if you still want them.`;
  return `Stopped.${tasks} ${unread}`;
}

interface Running {
  kind: 'running';
  process: ClaudeProcess;
  /** The model and effort the process was started with. */
  model: string | null;
  effort: Effort | null;
  facts: Facts;
  /**
   * Texts of Deliveries written twice whose first echo has come, so one more echo of each is on its way. Such an
   * echo is consumed before any unread Delivery is matched, so it cannot mark a new Message with the same text as read.
   */
  expectedDuplicateEchoes: string[];
  /** Whether claude has echoed a Message since the current turn started. A turn that never does was not caused by stdin: it is the wake. */
  turnHadInput: boolean;
  /**
   * Whether this process has started a turn yet. A cold start can take longer than the redeliver wait (about 8 s in
   * ADR 0002), so a Message written before then is not given up on: the first turn is the one that reads it.
   */
  ready: boolean;
  /**
   * True while the session is new and no turn has ended on it. Claude saves a session only once a turn ends,
   * so `--resume` of one that never did fails.
   */
  sessionUnsaved: boolean;
  /** Runs only while the Agent is Idle. When it fires, the process stops. */
  idleTimer: Timer | null;
  /** Runs while Deliveries are unread and no turn runs. When it fires, claude may have dropped them: they are written again, or given up on after a second write. */
  redeliverTimer: Timer | null;
  /** Runs from a turn's end while a wake is expected, and never while a turn runs. When it fires, claude absorbed the wake into an earlier turn. */
  wakeTimer: Timer | null;
}

type StopReason = 'stop' | 'end' | 'shutdown' | 'recycle';

type Phase = { kind: 'none' } | Running | { kind: 'stopping'; process: ClaudeProcess; why: StopReason };

/** Claude Code takes its model and effort at start, so a different pair on the Agent needs a new process. */
function startedWithOtherChoice(phase: Running, agent: Agent): boolean {
  return phase.model !== agent.model || phase.effort !== agent.effort;
}

function clearTimers(phase: Running): void {
  clearTimeout(phase.facts.stopping?.graceTimer);
  clearTimeout(phase.idleTimer ?? undefined);
  clearTimeout(phase.redeliverTimer ?? undefined);
  clearTimeout(phase.wakeTimer ?? undefined);
  phase.idleTimer = phase.redeliverTimer = phase.wakeTimer = null;
}

/** The tail of a process's stderr as a Markdown code block, or nothing when it wrote none. */
function fenced(stderrTail: string): string {
  return stderrTail === '' ? '' : `\n\n\`\`\`\n${stderrTail.replaceAll('```', "'''")}\n\`\`\``;
}

function isDirectory(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

export class AgentRunner {
  private phase: Phase = { kind: 'none' };
  /** Tool calls whose result has not arrived: tool use id to the Message that shows it. */
  private readonly toolMessages = new Map<string, MessageId>();
  /** For each open subagent tool line, the tool call that started its subagent, so they close together. */
  private readonly helperParents = new Map<string, string>();
  private closed = false;
  /** While paused no process starts, and Deliveries stay pending. */
  private paused = false;
  /** Messages that were waiting when the Agent ended. Only a Message the Owner writes after End wakes it. */
  private unreadAtEnd = new Set<MessageId>();

  constructor(
    private readonly board: Board,
    private readonly agentId: AgentId,
    private readonly launch: LaunchConfig,
    private readonly timing: Timing,
  ) {}

  // ---- what the engine asks for ----

  /**
   * Writes every pending Delivery claude has not been given yet, starting or resuming the process first if needed.
   * Nothing waits for a turn, a background task or a model change. Only a process that is being killed is waited for.
   */
  deliverPending(): void {
    if (this.closed || this.paused) return;
    const agent = this.board.getAgent(this.agentId);
    if (!agent) return;
    const pending = this.board.pendingDeliveries(agent.id);
    if (!this.shouldWake(agent, pending)) return;

    // A process that is being killed reports its exit, and that starts the next one.
    if (this.phase.kind === 'stopping') return;
    // During Stop's interrupt, a new Message waits: written now, it would be unread when the turn ends and force a kill.
    if (this.phase.kind === 'running' && this.phase.facts.stopping !== null) return;
    const phase = this.phase.kind === 'none' ? this.start(agent) : this.phase;
    if (phase === null || phase.kind !== 'running') return;
    this.write(phase, agent, pending);
  }

  private pendingMessageIds(): MessageId[] {
    return this.board.pendingDeliveries(this.agentId).map((pending) => pending.message.id);
  }

  /** The Agent is Ended: whatever is waiting for it now does not wake it. */
  noteEnded(): void {
    this.unreadAtEnd = new Set(this.board.pendingDeliveries(this.agentId).map((p) => p.message.id));
  }

  /**
   * Stops the process the way the idle timeout does, so the Agent's status does not change and the next Message
   * resumes the same session, and keeps any process from starting until `resume`. Resolves once the process is gone.
   * The caller makes sure the Agent is not Working.
   */
  async pause(): Promise<void> {
    this.paused = true;
    const phase = this.phase;
    if (phase.kind === 'running') this.killProcess(phase, 'recycle');
    if (phase.kind !== 'none') await phase.process.exited;
  }

  /** Starts delivering again, for an Agent whose Deliveries waited during the pause. */
  resume(): void {
    this.paused = false;
    this.deliverPending();
  }

  /** Stop: see `decideStop`. A second Stop, or one on an Idle Agent, does nothing. */
  stop(): void {
    const phase = this.phase;
    if (phase.kind !== 'running') return;
    switch (decideStop(phase.facts)) {
      case 'nothing':
        break;
      case 'interrupt': {
        const dropOnKill = this.pendingMessageIds();
        phase.process.interrupt();
        phase.facts.stopping = { graceTimer: setTimeout(() => this.stopKill(phase, dropOnKill), this.timing.stopGraceMs), dropOnKill };
        this.factsChanged(phase);
        break;
      }
      case 'kill':
        this.stopKill(phase, this.pendingMessageIds());
        break;
    }
  }

  /**
   * Kills the process tree and gives up the Messages claude had not read, so nothing runs until the next Message.
   * They are dropped rather than left pending because the next start would run them as if Stop had not been pressed.
   */
  private stopKill(phase: Running, unreadAtStop: readonly MessageId[]): void {
    if (this.phase !== phase) return;
    const agent = this.board.getAgent(this.agentId);
    if (!agent) return;
    const hadBackgroundTasks = phase.facts.backgroundTasks.length > 0;
    this.killProcess(phase, 'stop');
    this.completeStop(agent, hadBackgroundTasks, unreadAtStop);
  }

  /** What Stop leaves behind once its process is gone or going: nothing runs, and the Owner is told what was given up. */
  private completeStop(agent: Agent, hadBackgroundTasks: boolean, unreadAtStop: readonly MessageId[]): void {
    // Messages that arrived after Stop was pressed are the Owner's next instructions, so they are kept and sent.
    const droppedCount = this.board.dropDeliveries(agent.id, unreadAtStop);
    this.board.setAgentBackgroundTasks(agent.id, 0);
    this.setStatus('idle');
    this.postNote(agent, stopNote(hadBackgroundTasks, droppedCount));
  }

  /** End: kills the process, marks the Agent Ended and releases its Claims. Waiting Messages are kept. */
  end(): void {
    const phase = this.phase;
    if (phase.kind === 'running') this.killProcess(phase, 'end');
    this.noteEnded();
    this.board.endAgent(this.agentId);
  }

  /** The new model or effort applies to the next process, which starts after the next Idle moment. */
  noteChoiceChanged(): void {
    const phase = this.phase;
    if (this.closed || phase.kind !== 'running') return;
    const agent = this.board.getAgent(this.agentId);
    if (!agent) return;
    // Changing back to what the process runs with cancels the recycle.
    phase.facts.recycleWanted = startedWithOtherChoice(phase, agent);
    this.factsChanged(phase);
  }

  /** Kills the process and leaves a Working Agent Idle. Resolves once the process is gone. */
  async shutdown(): Promise<void> {
    this.closed = true;
    const phase = this.phase;
    if (phase.kind === 'running') {
      clearTimers(phase);
      phase.process.kill();
    }
    if (phase.kind !== 'none') await phase.process.exited;
    this.phase = { kind: 'none' };
    this.closeOpenToolCalls();
    this.board.setAgentBackgroundTasks(this.agentId, 0);
    if (this.board.getAgent(this.agentId)?.status === 'working') this.board.setAgentStatus(this.agentId, 'idle');
  }

  // ---- starting ----

  /** An Ended Agent wakes only on a Message the Owner wrote after End. */
  private shouldWake(agent: Agent, pending: readonly PendingDelivery[]): boolean {
    if (pending.length === 0) return false;
    return agent.status !== 'ended' || pending.some((p) => p.message.author.kind === 'owner' && !this.unreadAtEnd.has(p.message.id));
  }

  private start(agent: Agent): Running | null {
    const channel = this.board.getChannel(agent.channelId);
    const thread = this.board.getThread(agent.threadId);
    if (!channel || thread?.kind !== 'agent') return null;
    if (!isDirectory(thread.folder)) {
      this.postNote(agent, `@${agent.name} cannot start because its folder does not exist: ${thread.folder}`);
      return null;
    }

    const args = [
      ...streamJsonArgs,
      '--permission-mode',
      'bypassPermissions',
      '--append-system-prompt',
      buildSystemPrompt(agent, thread, channel, this.board.getSettings()),
      '--mcp-config',
      this.writeMcpConfig(agent),
      ...(agent.model ? ['--model', agent.model] : []),
      ...(agent.effort ? ['--effort', agent.effort] : []),
      ...(agent.sessionId ? ['--resume', agent.sessionId] : []),
    ];
    const child: ClaudeProcess = new ClaudeProcess({
      claude: this.launch.claude,
      args,
      cwd: thread.folder,
      env: cleanClaudeEnv(this.launch.baseEnv),
      onOutput: (output) => this.onOutput(child, output),
      onExit: (info) => this.onExit(child, info),
    });
    const running: Running = {
      kind: 'running',
      process: child,
      model: agent.model,
      effort: agent.effort,
      facts: newFacts(),
      expectedDuplicateEchoes: [],
      turnHadInput: false,
      sessionUnsaved: agent.sessionId === null,
      ready: false,
      idleTimer: null,
      redeliverTimer: null,
      wakeTimer: null,
    };
    this.unreadAtEnd.clear();
    this.phase = running;
    return running;
  }

  private writeMcpConfig(agent: Agent): string {
    const file = path.join(this.launch.dataDir, 'mcp', `${agent.id}.json`);
    const { mcp, boardUrl } = this.launch;
    const config = {
      mcpServers: {
        janko: {
          type: 'stdio',
          command: mcp.command,
          args: mcp.args,
          env: { ...mcp.env, PRESSURE_COOKER_URL: boardUrl, PRESSURE_COOKER_AGENT_ID: agent.id },
        },
      },
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(config, null, 2));
    return file;
  }

  // ---- writing Deliveries ----

  /** Writes the Deliveries claude has not been given yet. They are marked `sent` only when claude echoes them. */
  private write(phase: Running, agent: Agent, pending: readonly PendingDelivery[]): void {
    const channel = this.board.getChannel(agent.channelId);
    const alreadyWritten = new Set(phase.facts.unread.map((entry) => entry.messageId));
    let written = 0;
    for (const { message } of pending) {
      const thread = this.board.getThread(message.threadId);
      if (alreadyWritten.has(message.id) || !channel || !thread || message.body.kind !== 'text') continue;
      const text = deliveryText({
        recipient: agent,
        thread,
        channel,
        author: message.author,
        authorName: this.nameOf(message.author),
        authorThread: this.threadOfAuthor(message.author),
        markdown: message.body.markdown,
        ...(message.id === agent.startMessageId ? { earlier: this.transcriptBefore(message) } : {}),
      });
      phase.process.send(text);
      phase.facts.unread.push({ messageId: message.id, text, writes: 1 });
      written += 1;
    }
    if (written === 0) return;
    // With no turn running, claude owes us one for what we wrote. A new Message may be the one that starts it, so it
    // gets the whole wait again. If no turn ever comes, the wait ends in a re-send and then in giving up.
    if (phase.ready && !phase.facts.turnInFlight) this.armRedeliverTimer(phase);
    this.factsChanged(phase);
  }

  /** The Thread an Agent author belongs to. Every Agent is called @janko, so Deliveries name the Thread instead. */
  private threadOfAuthor(author: Author): Thread | null {
    if (author.kind !== 'agent') return null;
    const agent = this.board.getAgent(author.agentId);
    return agent ? this.board.getThread(agent.threadId) : null;
  }

  /** The text Messages of the Thread before `message`: what a Note held before the reply that started this Agent. */
  private transcriptBefore(message: Message): TranscriptEntry[] {
    const earlier: TranscriptEntry[] = [];
    for (const other of this.board.listMessages(message.threadId)) {
      if (other.id === message.id) break;
      if (other.body.kind === 'text') earlier.push({ author: other.author, authorName: this.nameOf(other.author), markdown: other.body.markdown });
    }
    return earlier;
  }

  private nameOf(author: Author): string {
    if (author.kind === 'agent') return this.board.getAgent(author.agentId)?.name ?? 'an Agent';
    if (author.kind === 'guest') return this.board.getGuest(author.guestId)?.name ?? 'a Guest';
    return '';
  }

  // ---- process output ----

  private onOutput(child: ClaudeProcess, output: ClaudeOutput): void {
    const phase = this.phase;
    if (this.closed || phase.kind !== 'running' || phase.process !== child) return;
    try {
      this.handleOutput(phase, output);
    } catch (error) {
      // One output the Board refuses must not take the app down.
      console.error(`Agent ${this.agentId}: could not handle ${output.kind}`, error);
    }
  }

  private handleOutput(phase: Running, output: ClaudeOutput): void {
    const agent = this.board.getAgent(this.agentId);
    if (!agent) return;
    switch (output.kind) {
      case 'turn-started':
        if (agent.sessionId !== output.sessionId) this.board.setAgentSession(agent.id, output.sessionId);
        this.onTurnStarted(phase);
        break;
      case 'message-consumed':
        this.onEcho(phase, agent, output.text);
        break;
      case 'text':
        this.board.postMessage({
          threadId: agent.threadId,
          author: { kind: 'agent', agentId: agent.id },
          body: { kind: 'text', markdown: output.text },
        });
        break;
      case 'tool-use': {
        const message = this.board.postMessage({
          threadId: agent.threadId,
          author: { kind: 'agent', agentId: agent.id },
          body: { kind: 'tool', toolUseId: output.toolUseId, name: output.name, input: output.input, output: null, isError: false, parentToolUseId: null },
        });
        this.toolMessages.set(output.toolUseId, message.id);
        break;
      }
      case 'subagent-tool-use': {
        const message = this.board.postMessage({
          threadId: agent.threadId,
          author: { kind: 'agent', agentId: agent.id },
          body: {
            kind: 'tool',
            toolUseId: output.toolUseId,
            name: output.name,
            input: output.input,
            output: null,
            isError: false,
            parentToolUseId: output.parentToolUseId,
          },
        });
        this.toolMessages.set(output.toolUseId, message.id);
        this.helperParents.set(output.toolUseId, output.parentToolUseId);
        break;
      }
      case 'tool-result':
      case 'subagent-tool-result': {
        const messageId = this.toolMessages.get(output.toolUseId);
        if (messageId === undefined) break;
        this.toolMessages.delete(output.toolUseId);
        this.helperParents.delete(output.toolUseId);
        this.board.updateToolCall({ messageId, output: output.output, isError: output.isError });
        // A subagent is done once the call that started it has its result, so a line of its own still open never will.
        this.closeHelperLinesOf(output.toolUseId);
        break;
      }
      case 'sign-in-failed':
        // Claude never saved a session whose first turn failed to sign in, so resuming it would fail.
        if (phase.sessionUnsaved && agent.sessionId !== null) this.board.setAgentSession(agent.id, null);
        this.postNote(
          agent,
          "Claude Code's sign-in has expired or is missing. Run `claude auth login` in a terminal, then send your Message again.",
        );
        break;
      case 'background-tasks':
        this.onBackgroundTasks(phase, output.tasks.map((task) => task.id));
        break;
      case 'turn-ended':
        this.onTurnEnded(phase);
        break;
    }
  }

  private onTurnStarted(phase: Running): void {
    phase.ready = true;
    phase.facts.turnInFlight = true;
    phase.turnHadInput = false;
    // A turn that starts while Messages we wrote are unread is the turn that reads them, not the wake, which still
    // follows. Clearing the wake here would flicker the Agent to Idle between the two. If claude folded the wake
    // into that turn instead, the wake timer, which starts again when this turn ends, clears it.
    if (phase.facts.unread.length === 0) phase.facts.wakeExpected = false;
    // The wake cannot start while a turn runs, so a long turn must not use up its wait.
    clearTimeout(phase.wakeTimer ?? undefined);
    phase.wakeTimer = null;
    clearTimeout(phase.redeliverTimer ?? undefined);
    phase.redeliverTimer = null;
    this.factsChanged(phase);
  }

  /**
   * An echo marks sent the first unread Delivery with the same text. The second echo of a Delivery we wrote twice is
   * expected and consumed first, so it does not mark the next Delivery with the same text, which claude has not read.
   */
  private onEcho(phase: Running, agent: Agent, text: string): void {
    phase.turnHadInput = true;
    const duplicate = phase.expectedDuplicateEchoes.findIndex((expected) => echoMatches(expected, text));
    if (duplicate >= 0) {
      phase.expectedDuplicateEchoes.splice(duplicate, 1);
      return;
    }
    const index = phase.facts.unread.findIndex((entry) => echoMatches(entry.text, text));
    if (index < 0) return;
    const [entry] = phase.facts.unread.splice(index, 1);
    if (entry) {
      this.board.markDeliveriesSent(agent.id, [entry.messageId]);
      if (entry.writes > 1) phase.expectedDuplicateEchoes.push(entry.text);
    }
    this.factsChanged(phase);
  }

  private onBackgroundTasks(phase: Running, taskIds: string[]): void {
    const hadTasks = phase.facts.backgroundTasks.length > 0;
    phase.facts.backgroundTasks = taskIds;
    this.board.setAgentBackgroundTasks(this.agentId, taskIds.length);
    // claude reads a finished task's result in a turn it starts itself, so the Agent stays Working until then.
    if (hadTasks && taskIds.length === 0) {
      phase.facts.wakeExpected = true;
      this.armWakeTimer(phase);
    }
    this.factsChanged(phase);
  }

  private onTurnEnded(phase: Running): void {
    const { facts } = phase;
    facts.turnInFlight = false;
    // The wake is the turn that read no Message. It has come, whichever turn started first.
    if (!phase.turnHadInput) {
      facts.wakeExpected = false;
      clearTimeout(phase.wakeTimer ?? undefined);
      phase.wakeTimer = null;
    }
    if (this.board.getAgent(this.agentId)?.sessionId !== null) phase.sessionUnsaved = false;
    // Messages claude has not echoed may still start a turn of their own, so give it time to before writing them again.
    if (facts.unread.length > 0) this.armRedeliverTimer(phase);
    this.armWakeTimer(phase);
    if (facts.stopping !== null) this.finishInterrupt(phase);
    else this.factsChanged(phase);
  }

  /** The interrupted turn ended. If that left nothing else running, Stop is done with the process kept. */
  private finishInterrupt(phase: Running): void {
    const { stopping, ...rest } = phase.facts;
    if (agentStatus({ ...rest, stopping: null }) === 'working') return this.stopKill(phase, stopping?.dropOnKill ?? []);
    clearTimeout(stopping?.graceTimer);
    phase.facts.stopping = null;
    this.factsChanged(phase);
    // Messages that arrived during the interrupt waited for it, and go out now.
    this.deliverPending();
  }

  // ---- timers ----

  private armRedeliverTimer(phase: Running): void {
    clearTimeout(phase.redeliverTimer ?? undefined);
    phase.redeliverTimer = setTimeout(() => this.redeliverDropped(phase), this.timing.redeliverMs);
  }

  /**
   * No turn started for the Messages claude never echoed, so claude may have dropped them, for example in an interrupt.
   * Each is written once more. One already written twice is given up on: claude most likely read it and its echo has
   * a shape we do not know, and writing it for ever would run it for ever.
   */
  private redeliverDropped(phase: Running): void {
    if (this.phase !== phase) return;
    phase.redeliverTimer = null;
    const { unread } = phase.facts;
    const resend = unread.filter((entry) => entry.writes < MAX_WRITES);
    // The status is looked at only after the re-send, so the Agent does not flicker to Idle in between.
    phase.facts.unread = resend;
    for (const entry of resend) {
      phase.process.send(entry.text);
      entry.writes += 1;
    }
    this.giveUpOn(unread.filter((entry) => !resend.includes(entry)));
    if (resend.length > 0) this.armRedeliverTimer(phase);
    this.factsChanged(phase);
  }

  private giveUpOn(entries: readonly UnreadDelivery[]): void {
    if (entries.length === 0) return;
    this.board.markDeliveriesSent(this.agentId, entries.map((entry) => entry.messageId));
    for (const entry of entries) {
      console.error(JSON.stringify({ event: 'pressure-cooker.echo-unmatched', agentId: this.agentId, messageId: entry.messageId }));
    }
  }

  /** Counts from the end of the last turn, and only while no turn runs: the wake cannot start before then. */
  private armWakeTimer(phase: Running): void {
    clearTimeout(phase.wakeTimer ?? undefined);
    phase.wakeTimer = null;
    if (!phase.facts.wakeExpected || phase.facts.turnInFlight) return;
    phase.wakeTimer = setTimeout(() => this.wakeGivenUp(phase), this.timing.redeliverMs);
  }

  /** claude folded the finished task's result into the turn that was running, so there is no wake turn to wait for. */
  private wakeGivenUp(phase: Running): void {
    if (this.phase !== phase) return;
    phase.wakeTimer = null;
    phase.facts.wakeExpected = false;
    this.factsChanged(phase);
  }

  private idleTimeoutMs(): number {
    return this.timing.idleTimeoutMs ?? this.board.getSettings().idleTimeoutMinutes * 60_000;
  }

  /** The process stops but the Agent stays Idle. The next Message resumes its session. */
  private onIdleTimeout(phase: Running): void {
    if (this.phase === phase) this.killProcess(phase, 'recycle');
  }

  // ---- status ----

  /**
   * Called after every change to the facts. Writes the status they imply, then acts on the Idle moment: a process
   * that is wanted gone goes, and otherwise the idle timer runs for as long as the Agent stays Idle.
   */
  private factsChanged(phase: Running): void {
    if (this.phase !== phase) return;
    const status = agentStatus(phase.facts);
    this.setStatus(status);
    if (status === 'working') {
      clearTimeout(phase.idleTimer ?? undefined);
      phase.idleTimer = null;
    } else if (phase.facts.recycleWanted && this.choiceChanged(phase)) {
      this.killProcess(phase, 'recycle');
    } else if (phase.idleTimer === null) {
      phase.idleTimer = setTimeout(() => this.onIdleTimeout(phase), this.idleTimeoutMs());
    }
  }

  private choiceChanged(phase: Running): boolean {
    const agent = this.board.getAgent(this.agentId);
    return agent !== null && agent !== undefined && startedWithOtherChoice(phase, agent);
  }

  // ---- stopping and exiting ----

  /** Kills the process tree. When it has exited, Messages still waiting start a fresh one. */
  private killProcess(phase: Running, why: StopReason): void {
    clearTimers(phase);
    this.phase = { kind: 'stopping', process: phase.process, why };
    phase.process.kill();
  }

  private onExit(child: ClaudeProcess, info: ExitInfo): void {
    const phase = this.phase;
    if (this.closed || phase.kind === 'none' || phase.process !== child) return;
    this.phase = { kind: 'none' };
    this.closeOpenToolCalls();
    // The background tasks died with the process.
    this.board.setAgentBackgroundTasks(this.agentId, 0);

    if (phase.kind === 'stopping') {
      // A Message may have arrived while the process was being killed, such as the Owner's reply right after End.
      // Whether it starts the process again is up to deliverPending: an Ended Agent wakes only for the Owner.
      this.deliverPending();
      return;
    }
    // A process that dies while Stop waits for its interrupt is Stop finishing, not a crash.
    const { stopping } = phase.facts;
    if (stopping !== null) {
      const agent = this.board.getAgent(this.agentId);
      clearTimers(phase);
      if (agent) this.completeStop(agent, phase.facts.backgroundTasks.length > 0, stopping.dropOnKill);
      // Messages sent after Stop waited for the interrupt, and go out now.
      this.deliverPending();
      return;
    }
    // A process that dies while Idle costs nothing: the next Message starts it again.
    const wasWorking = agentStatus(phase.facts) === 'working';
    clearTimers(phase);
    if (wasWorking) this.reportCrash(info);
  }

  /** Deliveries claude had not echoed stay pending, so the next Message resumes the session. Starting again by itself could loop. */
  private reportCrash(info: ExitInfo): void {
    const agent = this.board.getAgent(this.agentId);
    if (!agent) return;
    this.postNote(agent, `${this.describeExit(agent, info)} Send a Message to resume.${fenced(info.stderrTail)}`);
    this.setStatus('idle');
  }

  private describeExit(agent: Agent, info: ExitInfo): string {
    if (info.startError === null) {
      return `${agent.name}'s Claude Code process exited unexpectedly (exit code ${info.code ?? info.signal}).`;
    }
    // Node cannot start a Windows .cmd shim directly, and that is how npm installs `claude`.
    const hint = /EINVAL|ENOENT/.test(info.startError)
      ? ' Make sure `claude` is installed and on PATH. On Windows, set PRESSURE_COOKER_CLAUDE_COMMAND to the full path of `claude.exe`.'
      : '';
    return `Pressure Cooker could not start \`claude\` (${info.startError}).${hint}`;
  }

  /** Closes the still-open tool lines of the subagent that the tool call `parentToolUseId` started. */
  private closeHelperLinesOf(parentToolUseId: string): void {
    for (const [toolUseId, parent] of this.helperParents) {
      if (parent !== parentToolUseId) continue;
      const messageId = this.toolMessages.get(toolUseId);
      this.helperParents.delete(toolUseId);
      this.toolMessages.delete(toolUseId);
      if (messageId !== undefined) this.board.updateToolCall({ messageId, output: TOOL_STOPPED_OUTPUT, isError: true });
    }
  }

  /** A tool line whose result never came would show Running for ever, so close it with an error. */
  private closeOpenToolCalls(): void {
    for (const messageId of this.toolMessages.values()) {
      try {
        this.board.updateToolCall({ messageId, output: TOOL_STOPPED_OUTPUT, isError: true });
      } catch (error) {
        console.error(`Agent ${this.agentId}: could not close tool call ${messageId}`, error);
      }
    }
    this.toolMessages.clear();
    this.helperParents.clear();
  }

  // ---- Board helpers ----

  /** Writes the status only when it differs. An Ended Agent stays Ended until something makes it Working. */
  private setStatus(status: AgentStatus): void {
    const current = this.board.getAgent(this.agentId)?.status;
    if (current === status || (current === 'ended' && status === 'idle')) return;
    this.board.setAgentStatus(this.agentId, status);
  }

  private postNote(agent: Agent, text: string): void {
    this.board.postMessage({ threadId: agent.threadId, author: { kind: 'app' }, body: { kind: 'notice', text } });
  }
}
