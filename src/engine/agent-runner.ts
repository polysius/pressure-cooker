// The runner of one Agent: the one claude process it may have, what that process is doing, and how its
// output and the Board's Deliveries flow into each other. The Board keeps the Agent's status, session and model.
// The runner owns only the process and its timers.
import fs from 'node:fs';
import path from 'node:path';
import type { Board, PendingDelivery } from '../core/board';
import type { Agent, AgentId, AgentStatus, Author, MessageId } from '../core/model';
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
  /** How long to wait for a new turn after a turn that had Messages written into it ends. */
  settleMs: number;
  /** How long an interrupt may take before the process is killed instead. */
  stopGraceMs: number;
}

type Timer = ReturnType<typeof setTimeout>;

/**
 * What a live process is doing. The Agent is Idle only in `between`.
 * - between: no turn in flight. The idle timer runs.
 * - in-flight: a turn is running. `writesSinceStart` counts Messages written since it started.
 * - settling: a turn that had Messages written into it ended. One of them may have started its own turn.
 * - interrupting: Stop was pressed. We wait for the turn to end.
 */
type Turn =
  | { kind: 'between'; idleTimer: Timer | null }
  | { kind: 'in-flight'; writesSinceStart: number }
  | { kind: 'settling'; timer: Timer }
  | { kind: 'interrupting'; timer: Timer };

/** Why a process is being killed. A `recycle` starts a fresh one afterwards if Messages are waiting. */
type StopReason = 'end' | 'shutdown' | 'recycle';

interface Running {
  kind: 'running';
  process: ClaudeProcess;
  /** The model the process was started with. */
  model: string | null;
  turn: Turn;
}

type Phase = { kind: 'none' } | Running | { kind: 'stopping'; process: ClaudeProcess; reason: StopReason };

function turnTimer(turn: Turn): Timer | null {
  switch (turn.kind) {
    case 'between':
      return turn.idleTimer;
    case 'in-flight':
      return null;
    case 'settling':
    case 'interrupting':
      return turn.timer;
  }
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

  constructor(
    private readonly board: Board,
    private readonly agentId: AgentId,
    private readonly launch: LaunchConfig,
    private readonly timing: Timing,
  ) {}

  // ---- what the engine asks for ----

  /** Writes every pending Delivery to the process, starting or resuming it first if needed. */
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

    if (phase.model !== agent.model) {
      // The new model applies at the next Message: restart when idle, and hold Messages until the turn ends.
      if (phase.turn.kind === 'between') this.stopProcess(phase, 'recycle');
      return;
    }
    if (phase.turn.kind === 'interrupting') return;
    this.write(phase, agent, pending);
  }

  /** Stop: ends the current step and leaves the process alive. */
  stop(): void {
    const phase = this.phase;
    if (phase.kind !== 'running') return;
    switch (phase.turn.kind) {
      case 'in-flight':
        phase.process.interrupt();
        this.setTurn(phase, { kind: 'interrupting', timer: setTimeout(() => this.interruptTimedOut(phase), this.timing.stopGraceMs) });
        break;
      case 'settling':
        // The turn already ended, so there is nothing to interrupt.
        this.enterBetween(phase);
        break;
      case 'between':
      case 'interrupting':
        break;
    }
  }

  /** End: kills the process and marks the Agent Ended. */
  end(): void {
    const phase = this.phase;
    if (phase.kind === 'running') this.stopProcess(phase, 'end');
    else if (phase.kind === 'stopping') phase.reason = 'end';
    this.setStatus('ended');
    // Step 7: release the Agent's Claims here.
  }

  /** A model change applies at the next Message, so an idle process stops now. A busy one stops when its turn ends. */
  recycleIfModelChanged(): void {
    const phase = this.phase;
    if (this.closed || phase.kind !== 'running' || phase.turn.kind !== 'between') return;
    if (phase.model !== this.board.getAgent(this.agentId)?.model) this.stopProcess(phase, 'recycle');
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
    if (this.board.getAgent(this.agentId)?.status === 'working') this.board.setAgentStatus(this.agentId, 'idle');
  }

  // ---- starting ----

  /** An Ended Agent wakes only on a Message from the Owner. */
  private shouldWake(agent: Agent, pending: readonly PendingDelivery[]): boolean {
    if (pending.length === 0) return false;
    return agent.status !== 'ended' || pending.some((p) => p.message.author.kind === 'owner');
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
      buildSystemPrompt(agent, channel),
      '--mcp-config',
      this.writeMcpConfig(agent),
      ...(agent.model ? ['--model', agent.model] : []),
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
    const running: Running = { kind: 'running', process: child, model: agent.model, turn: { kind: 'between', idleTimer: null } };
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

  private write(phase: Running, agent: Agent, pending: readonly PendingDelivery[]): void {
    const channel = this.board.getChannel(agent.channelId);
    const sent: MessageId[] = [];
    for (const { message } of pending) {
      const thread = this.board.getThread(message.threadId);
      if (!channel || !thread || message.body.kind !== 'text') continue;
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
      sent.push(message.id);
    }
    if (sent.length === 0) return;
    this.board.markDeliveriesSent(agent.id, sent);
    this.noteWrites(phase, sent.length);
  }

  private nameOf(author: Author): string {
    if (author.kind === 'agent') return this.board.getAgent(author.agentId)?.name ?? 'an Agent';
    if (author.kind === 'guest') return this.board.getGuest(author.guestId)?.name ?? 'a Guest';
    return '';
  }

  private noteWrites(phase: Running, count: number): void {
    const { turn } = phase;
    switch (turn.kind) {
      case 'between':
        this.setTurn(phase, { kind: 'in-flight', writesSinceStart: count });
        this.setStatus('working');
        break;
      case 'in-flight':
        turn.writesSinceStart += count;
        break;
      case 'settling':
        // The new Message may start its own turn, so keep waiting for one.
        this.setTurn(phase, this.settling(phase));
        break;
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
          this.setTurn(phase, { kind: 'in-flight', writesSinceStart: 0 });
          this.setStatus('working');
        }
        break;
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
        this.postNote(
          agent,
          "Claude Code's sign-in has expired or is missing. Run `claude auth login` in a terminal, then send your Message again.",
        );
        break;
      case 'turn-ended':
        this.onTurnEnded(phase);
        break;
    }
  }

  private onTurnEnded(phase: Running): void {
    const { turn } = phase;
    switch (turn.kind) {
      case 'interrupting':
        this.enterBetween(phase);
        break;
      case 'in-flight':
        // Nothing was written since the turn started, so no other turn can be coming.
        if (turn.writesSinceStart === 0) this.enterBetween(phase);
        else this.setTurn(phase, this.settling(phase));
        break;
      case 'between':
      case 'settling':
        break;
    }
  }

  // ---- turn state ----

  /** A Message written as a turn was about to end may start its own turn. Only a turn-started tells, so wait for one. */
  private settling(phase: Running): Turn {
    const timer = setTimeout(() => {
      if (this.phase === phase && phase.turn.kind === 'settling') this.enterBetween(phase);
    }, this.timing.settleMs);
    return { kind: 'settling', timer };
  }

  private enterBetween(phase: Running): void {
    const idleTimer = setTimeout(() => this.onIdleTimeout(phase), this.idleTimeoutMs());
    this.setTurn(phase, { kind: 'between', idleTimer });
    this.setStatus('idle');
    this.recycleIfModelChanged();
    this.deliverPending();
  }

  private idleTimeoutMs(): number {
    return this.timing.idleTimeoutMs ?? this.board.getSettings().idleTimeoutMinutes * 60_000;
  }

  /** The process stops but the Agent stays Idle. The next Message resumes its session. */
  private onIdleTimeout(phase: Running): void {
    if (this.phase === phase && phase.turn.kind === 'between') this.stopProcess(phase, 'recycle');
  }

  private interruptTimedOut(phase: Running): void {
    if (this.phase !== phase || phase.turn.kind !== 'interrupting') return;
    this.setStatus('idle');
    this.stopProcess(phase, 'recycle');
  }

  /** Replaces the turn and cancels the old turn's timer. */
  private setTurn(phase: Running, turn: Turn): void {
    clearTimeout(turnTimer(phase.turn) ?? undefined);
    phase.turn = turn;
  }

  // ---- stopping and exiting ----

  private stopProcess(phase: Running, reason: StopReason): void {
    this.setTurn(phase, { kind: 'between', idleTimer: null });
    this.phase = { kind: 'stopping', process: phase.process, reason };
    phase.process.kill();
  }

  private onExit(child: ClaudeProcess, info: ExitInfo): void {
    const phase = this.phase;
    if (this.closed || phase.kind === 'none' || phase.process !== child) return;
    this.phase = { kind: 'none' };
    this.toolMessages.clear();

    if (phase.kind === 'stopping') {
      if (phase.reason === 'recycle') this.deliverPending();
      return;
    }
    const wasWorking = phase.turn.kind !== 'between';
    this.setTurn(phase, { kind: 'between', idleTimer: null });
    // A process that dies between turns costs nothing: the next Message starts it again.
    if (wasWorking) this.reportCrash(info);
  }

  /** Undelivered Messages stay pending, so the next Message resumes the session. Starting again by itself could loop. */
  private reportCrash(info: ExitInfo): void {
    const agent = this.board.getAgent(this.agentId);
    if (!agent) return;
    const what =
      info.startError === null
        ? `${agent.name}'s Claude Code process exited unexpectedly (exit code ${info.code ?? info.signal}).`
        : `Claude Code could not be started (${info.startError}). Check that \`claude\` is installed and on PATH.`;
    this.postNote(agent, `${what} Send a Message to resume.`);
    this.setStatus('idle');
  }

  // ---- Board helpers ----

  private setStatus(status: AgentStatus): void {
    if (this.board.getAgent(this.agentId)?.status !== status) this.board.setAgentStatus(this.agentId, status);
  }

  private postNote(agent: Agent, text: string): void {
    this.board.postMessage({ threadId: agent.homeThreadId, author: { kind: 'janko' }, body: { kind: 'note', text } });
  }
}
