// The runner of one Agent: the one claude process it may have, what that process is doing, and how its
// output and the Board's Deliveries flow into each other. The Board keeps the Agent's status, session, model and effort.
// The runner owns only the process and its timers.
import fs from 'node:fs';
import path from 'node:path';
import type { Board, PendingDelivery } from '../core/board';
import type { Agent, AgentId, AgentStatus, Author, Effort, MessageId } from '../core/model';
import { ClaudeProcess, cleanClaudeEnv, type ClaudeCommand, type ExitInfo } from './claude-process';
import { deliveryText } from './delivery-text';
import { streamJsonArgs, type ClaudeOutput } from './protocol';
import { buildSystemPrompt } from './system-prompt';

/** How the Janko MCP server is started for each Agent, as an entry in its `--mcp-config` file. */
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
  jankoUrl: string;
  /** The environment to clean and give to claude. */
  baseEnv: NodeJS.ProcessEnv;
}

export interface Timing {
  /** Overrides `settings.idleTimeoutMinutes`. For tests. */
  idleTimeoutMs: number | null;
  /**
   * How long to wait for a new turn that claude owes us: after a turn ends with Deliveries it has not read, they are
   * written again; after the last background task finishes, the Agent goes Idle.
   */
  redeliverMs: number;
  /** How long an interrupt may take before the process is killed instead. */
  stopGraceMs: number;
}

type Timer = ReturnType<typeof setTimeout>;

/** What a tool line shows when its process ended before the tool's result came. */
export const TOOL_STOPPED_OUTPUT = 'Stopped before it finished.';

/**
 * What a live process is doing. The Agent is Idle only in `between`, which needs a turn that has ended,
 * no written Delivery that claude has not yet read, and no background task running.
 * - between: no turn in flight. The idle timer runs.
 * - in-flight: a turn is running, or a Delivery was just written and its turn has not started yet.
 * - awaiting-turn: a turn ended but claude has not read everything written. The next Delivery may start a turn
 *   of its own, so the Agent stays Working. If none starts in time, claude dropped them and they are written again.
 * - backgrounded: the turn ended while background subagents run. The Agent stays Working and no idle timer runs,
 *   because stopping the process would kill the subagents. A Delivery written now starts a turn as usual.
 * - waking: the last background task finished. claude starts a turn by itself to read the result, so the Agent
 *   stays Working. If none starts in time, it goes Idle.
 * - interrupting: Stop was pressed. We wait for the turn to end.
 */
type Turn =
  | { kind: 'between'; idleTimer: Timer | null }
  | { kind: 'in-flight' }
  | { kind: 'awaiting-turn'; timer: Timer }
  | { kind: 'backgrounded' }
  | { kind: 'waking'; timer: Timer }
  | { kind: 'interrupting'; timer: Timer };

interface Running {
  kind: 'running';
  process: ClaudeProcess;
  /** The model and effort the process was started with. */
  model: string | null;
  effort: Effort | null;
  turn: Turn;
  /**
   * True while the session is new and no turn has ended on it. Claude saves a session only once a turn ends,
   * so `--resume` of one that never did fails.
   */
  sessionUnsaved: boolean;
  /**
   * Deliveries written to the process that claude has not echoed yet, oldest first. They stay `pending` on the
   * Board until claude echoes them, so a process that dies with some of them unread loses nothing.
   */
  unacknowledged: MessageId[];
  /** How many background tasks the process reported running last. They die with the process. */
  backgroundTasks: number;
}

type Phase = { kind: 'none' } | Running | { kind: 'stopping'; process: ClaudeProcess };

/** Claude Code takes its model and effort at start, so a different pair on the Agent needs a new process. */
function startedWithOtherChoice(phase: Running, agent: Agent): boolean {
  return phase.model !== agent.model || phase.effort !== agent.effort;
}

function turnTimer(turn: Turn): Timer | null {
  switch (turn.kind) {
    case 'between':
      return turn.idleTimer;
    case 'in-flight':
    case 'backgrounded':
      return null;
    case 'awaiting-turn':
    case 'waking':
    case 'interrupting':
      return turn.timer;
  }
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
  private closed = false;
  /** Messages that were waiting when the Agent ended. Only a Message the Owner writes after End wakes it. */
  private unreadAtEnd = new Set<MessageId>();
  /** Messages that were waiting when Stop killed the process. Only a Message or Delivery that comes after Stop starts it again. */
  private unreadAtStop = new Set<MessageId>();

  constructor(
    private readonly board: Board,
    private readonly agentId: AgentId,
    private readonly launch: LaunchConfig,
    private readonly timing: Timing,
  ) {}

  // ---- what the engine asks for ----

  /** Writes every pending Delivery claude has not been given yet, starting or resuming the process first if needed. */
  deliverPending(): void {
    if (this.closed) return;
    const agent = this.board.getAgent(this.agentId);
    if (!agent) return;
    const pending = this.board.pendingDeliveries(agent.id);
    if (!this.shouldWake(agent, pending)) return;

    // A process that is being killed reports its exit, and that starts the next one.
    if (this.phase.kind === 'stopping') return;
    const phase = this.phase.kind === 'none' ? this.start(agent) : this.phase;
    if (phase === null || phase.kind !== 'running') return;

    if (startedWithOtherChoice(phase, agent)) {
      // The new model or effort applies at the next Message: restart when idle, and hold Messages until the turn ends.
      if (phase.turn.kind === 'between') this.stopProcess(phase);
      return;
    }
    if (phase.turn.kind === 'interrupting') return;
    this.write(phase, agent, pending);
  }

  /** The Agent is Ended: whatever is waiting for it now does not wake it. */
  noteEnded(): void {
    this.unreadAtEnd = new Set(this.board.pendingDeliveries(this.agentId).map((p) => p.message.id));
  }

  /**
   * Stop: the Agent ends up Idle from every Working state. A step in flight is interrupted and the process stays alive.
   * With no step in flight there is nothing to interrupt, and claude's interrupt does not reach background subagents,
   * so the process is killed with its tree and the next Message resumes the session.
   */
  stop(): void {
    const phase = this.phase;
    if (phase.kind !== 'running') return;
    switch (phase.turn.kind) {
      case 'in-flight':
        phase.process.interrupt();
        this.setTurn(phase, { kind: 'interrupting', timer: setTimeout(() => this.interruptTimedOut(phase), this.timing.stopGraceMs) });
        break;
      case 'awaiting-turn':
      case 'backgrounded':
      case 'waking':
        this.killForStop(phase);
        break;
      case 'between':
      case 'interrupting':
        break;
    }
  }

  /** Unread Deliveries stay pending but do not restart the Agent: the Owner asked it to stop, so they wait for the next one. */
  private killForStop(phase: Running): void {
    const agent = this.board.getAgent(this.agentId);
    if (!agent) return;
    this.unreadAtStop = new Set(this.board.pendingDeliveries(agent.id).map((p) => p.message.id));
    const hadBackgroundTasks = phase.backgroundTasks > 0;
    this.stopProcess(phase);
    this.board.setAgentBackgroundTasks(agent.id, 0);
    this.setStatus('idle');
    this.postNote(agent, hadBackgroundTasks ? 'Stopped. The background subagents were stopped too.' : 'Stopped.');
  }

  /** End: kills the process, marks the Agent Ended and releases its Claims. */
  end(): void {
    const phase = this.phase;
    if (phase.kind === 'running') this.stopProcess(phase);
    this.noteEnded();
    this.board.endAgent(this.agentId);
  }

  /** A model or effort change applies at the next Message, so an idle process stops now. A busy one stops when its turn ends. */
  recycleIfChoiceChanged(): void {
    const phase = this.phase;
    if (this.closed || phase.kind !== 'running' || phase.turn.kind !== 'between') return;
    const agent = this.board.getAgent(this.agentId);
    if (agent && startedWithOtherChoice(phase, agent)) this.stopProcess(phase);
  }

  /** Kills the process and leaves a Working Agent Idle. Resolves once the process is gone. */
  async shutdown(): Promise<void> {
    this.closed = true;
    const phase = this.phase;
    if (phase.kind === 'running') {
      clearTimeout(turnTimer(phase.turn) ?? undefined);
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
    if (pending.every((p) => this.unreadAtStop.has(p.message.id))) return false;
    return agent.status !== 'ended' || pending.some((p) => p.message.author.kind === 'owner' && !this.unreadAtEnd.has(p.message.id));
  }

  private start(agent: Agent): Running | null {
    const channel = this.board.getChannel(agent.channelId);
    if (!channel) return null;
    if (!isDirectory(agent.projectFolder)) {
      this.postNote(agent, `${agent.name} cannot start because its Project folder does not exist: ${agent.projectFolder}`);
      return null;
    }

    const args = [
      ...streamJsonArgs,
      '--permission-mode',
      'bypassPermissions',
      '--append-system-prompt',
      buildSystemPrompt(agent, channel, this.board.getSettings()),
      '--mcp-config',
      this.writeMcpConfig(agent),
      ...(agent.model ? ['--model', agent.model] : []),
      ...(agent.effort ? ['--effort', agent.effort] : []),
      ...(agent.sessionId ? ['--resume', agent.sessionId] : []),
    ];
    const child: ClaudeProcess = new ClaudeProcess({
      claude: this.launch.claude,
      args,
      cwd: agent.projectFolder,
      env: cleanClaudeEnv(this.launch.baseEnv),
      onOutput: (output) => this.onOutput(child, output),
      onExit: (info) => this.onExit(child, info),
    });
    const running: Running = {
      kind: 'running',
      process: child,
      model: agent.model,
      effort: agent.effort,
      turn: { kind: 'between', idleTimer: null },
      unacknowledged: [],
      backgroundTasks: 0,
      sessionUnsaved: agent.sessionId === null,
    };
    this.unreadAtEnd.clear();
    this.unreadAtStop.clear();
    this.phase = running;
    return running;
  }

  private writeMcpConfig(agent: Agent): string {
    const file = path.join(this.launch.dataDir, 'mcp', `${agent.id}.json`);
    const { mcp, jankoUrl } = this.launch;
    const config = {
      mcpServers: {
        janko: {
          type: 'stdio',
          command: mcp.command,
          args: mcp.args,
          env: { ...mcp.env, JANKO_URL: jankoUrl, JANKO_AGENT_ID: agent.id },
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
    const alreadyWritten = new Set(phase.unacknowledged);
    let written = 0;
    for (const { message } of pending) {
      const thread = this.board.getThread(message.threadId);
      if (alreadyWritten.has(message.id) || !channel || !thread || message.body.kind !== 'text') continue;
      phase.process.send(
        deliveryText({
          recipient: agent,
          thread,
          channel,
          author: message.author,
          authorName: this.nameOf(message.author),
          markdown: message.body.markdown,
        }),
      );
      phase.unacknowledged.push(message.id);
      written += 1;
    }
    if (written > 0) this.noteWrite(phase);
  }

  private nameOf(author: Author): string {
    if (author.kind === 'agent') return this.board.getAgent(author.agentId)?.name ?? 'an Agent';
    if (author.kind === 'guest') return this.board.getGuest(author.guestId)?.name ?? 'a Guest';
    return '';
  }

  private noteWrite(phase: Running): void {
    switch (phase.turn.kind) {
      case 'between':
        this.setTurn(phase, { kind: 'in-flight' });
        this.setStatus('working');
        break;
      case 'awaiting-turn':
        // The new Message may start the turn we are waiting for, so give it the whole wait again.
        this.setTurn(phase, this.awaitingTurn(phase));
        break;
      case 'backgrounded':
      case 'waking':
        // Already Working. The Message starts a turn, which its echo or init announces.
        this.setTurn(phase, { kind: 'in-flight' });
        break;
      case 'in-flight':
      case 'interrupting':
        break;
    }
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
        // A turn that Stop is waiting on is still that turn, so it keeps waiting.
        if (phase.turn.kind !== 'interrupting') {
          this.setTurn(phase, { kind: 'in-flight' });
          this.setStatus('working');
        }
        break;
      case 'message-consumed': {
        // claude echoes in the order it reads, so the echo acknowledges the oldest Delivery written.
        const messageId = phase.unacknowledged.shift();
        if (messageId !== undefined) this.board.markDeliveriesSent(agent.id, [messageId]);
        break;
      }
      case 'text':
        this.board.postMessage({
          threadId: agent.homeThreadId,
          author: { kind: 'agent', agentId: agent.id },
          body: { kind: 'text', markdown: output.text },
        });
        break;
      case 'tool-use': {
        const message = this.board.postMessage({
          threadId: agent.homeThreadId,
          author: { kind: 'agent', agentId: agent.id },
          body: { kind: 'tool', toolUseId: output.toolUseId, name: output.name, input: output.input, output: null, isError: false },
        });
        this.toolMessages.set(output.toolUseId, message.id);
        break;
      }
      case 'tool-result': {
        const messageId = this.toolMessages.get(output.toolUseId);
        if (messageId === undefined) break;
        this.toolMessages.delete(output.toolUseId);
        this.board.updateToolCall({ messageId, output: output.output, isError: output.isError });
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
        this.onBackgroundTasks(phase, output.tasks.length);
        break;
      case 'turn-ended':
        this.onTurnEnded(phase);
        break;
    }
  }

  private onBackgroundTasks(phase: Running, count: number): void {
    phase.backgroundTasks = count;
    this.board.setAgentBackgroundTasks(this.agentId, count);
    if (phase.turn.kind === 'backgrounded' && count === 0) {
      // claude reads a finished task's result in a turn it starts itself, so the Agent stays Working until then.
      this.setTurn(phase, { kind: 'waking', timer: setTimeout(() => this.wakeTimedOut(phase), this.timing.redeliverMs) });
    } else if (phase.turn.kind === 'waking' && count > 0) {
      this.setTurn(phase, { kind: 'backgrounded' });
    }
  }

  private wakeTimedOut(phase: Running): void {
    if (this.phase === phase && phase.turn.kind === 'waking') this.enterBetween(phase);
  }

  private onTurnEnded(phase: Running): void {
    const { kind } = phase.turn;
    if (kind === 'between' || kind === 'awaiting-turn' || kind === 'backgrounded' || kind === 'waking') return;
    if (this.board.getAgent(this.agentId)?.sessionId !== null) phase.sessionUnsaved = false;
    // Idle needs every written Delivery to have been read. Otherwise claude may be about to start the turn that reads it.
    if (phase.unacknowledged.length > 0) this.setTurn(phase, this.awaitingTurn(phase));
    // Idle also needs the background tasks to be done: stopping the process would kill them, and the Owner would be told too early.
    else if (phase.backgroundTasks > 0) this.setTurn(phase, { kind: 'backgrounded' });
    else this.enterBetween(phase);
  }

  // ---- turn state ----

  private awaitingTurn(phase: Running): Turn {
    const timer = setTimeout(() => this.redeliverDropped(phase), this.timing.redeliverMs);
    return { kind: 'awaiting-turn', timer };
  }

  /** No turn started for the Deliveries claude never echoed, so claude lost them, for example in an interrupt. Write them again. */
  private redeliverDropped(phase: Running): void {
    if (this.phase !== phase || phase.turn.kind !== 'awaiting-turn') return;
    phase.unacknowledged = [];
    this.setTurn(phase, { kind: 'between', idleTimer: null });
    this.deliverPending();
  }

  private enterBetween(phase: Running): void {
    const idleTimer = setTimeout(() => this.onIdleTimeout(phase), this.idleTimeoutMs());
    this.setTurn(phase, { kind: 'between', idleTimer });
    this.setStatus('idle');
    this.recycleIfChoiceChanged();
    this.deliverPending();
  }

  private idleTimeoutMs(): number {
    return this.timing.idleTimeoutMs ?? this.board.getSettings().idleTimeoutMinutes * 60_000;
  }

  /** The process stops but the Agent stays Idle. The next Message resumes its session. */
  private onIdleTimeout(phase: Running): void {
    if (this.phase === phase && phase.turn.kind === 'between') this.stopProcess(phase);
  }

  private interruptTimedOut(phase: Running): void {
    if (this.phase !== phase || phase.turn.kind !== 'interrupting') return;
    this.setStatus('idle');
    this.stopProcess(phase);
  }

  /** Replaces the turn and cancels the old turn's timer. */
  private setTurn(phase: Running, turn: Turn): void {
    clearTimeout(turnTimer(phase.turn) ?? undefined);
    phase.turn = turn;
  }

  // ---- stopping and exiting ----

  /** Kills the process. When it has exited, Messages still waiting start a fresh one. */
  private stopProcess(phase: Running): void {
    this.setTurn(phase, { kind: 'between', idleTimer: null });
    this.phase = { kind: 'stopping', process: phase.process };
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
    const wasWorking = phase.turn.kind !== 'between';
    this.setTurn(phase, { kind: 'between', idleTimer: null });
    // A process that dies between turns costs nothing: the next Message starts it again.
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
      ? ' Make sure `claude` is installed and on PATH. On Windows, set JANKO_CLAUDE_COMMAND to the full path of `claude.exe`.'
      : '';
    return `Janko could not start \`claude\` (${info.startError}).${hint}`;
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
  }

  // ---- Board helpers ----

  private setStatus(status: AgentStatus): void {
    if (this.board.getAgent(this.agentId)?.status !== status) this.board.setAgentStatus(this.agentId, status);
  }

  private postNote(agent: Agent, text: string): void {
    this.board.postMessage({ threadId: agent.homeThreadId, author: { kind: 'janko' }, body: { kind: 'note', text } });
  }
}
