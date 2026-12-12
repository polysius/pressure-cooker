// The Agent engine: one runner per Agent, driven by the Board's events and by Stop and End from the API.
import type { Board } from '../core/board';
import { deliveryTargetId } from '../core/delivery';
import type { AgentId, LoggedEvent } from '../core/model';
import { AgentRunner, TOOL_STOPPED_OUTPUT, type LaunchConfig, type McpLaunch, type Timing } from './agent-runner';
import type { ClaudeCommand } from './claude-process';

export interface EngineOptions {
  board: Board;
  claude: ClaudeCommand;
  mcp: McpLaunch;
  dataDir: string;
  /** The environment Agents start from before it is cleaned. Defaults to this process's environment. */
  baseEnv?: NodeJS.ProcessEnv;
  /** Overrides `settings.idleTimeoutMinutes`, in milliseconds. */
  idleTimeoutMs?: number;
  /**
   * How long to wait, after a turn ends with Messages still unread, before writing them again.
   * The next turn usually starts within a second, and a re-send it overtakes doubles the Message,
   * so this errs long: losing a Message to a drop has not been seen in real claude.
   */
  redeliverMs?: number;
  /** The longest shutdown waits for processes to end. Default 5000. */
  shutdownTimeoutMs?: number;
  stopGraceMs?: number;
  /** The longest `pause` waits for processes to exit. Default 10000. */
  pauseTimeoutMs?: number;
}

export class AgentEngine {
  private readonly board: Board;
  private readonly options: EngineOptions;
  private readonly timing: Timing;
  private readonly runners = new Map<AgentId, AgentRunner>();
  private paused = false;
  private launch: LaunchConfig | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(options: EngineOptions) {
    this.board = options.board;
    this.options = options;
    this.timing = {
      idleTimeoutMs: options.idleTimeoutMs ?? null,
      redeliverMs: options.redeliverMs ?? 10_000,
      stopGraceMs: options.stopGraceMs ?? 5000,
    };
  }

  /** Starts listening to the Board. `boardUrl` is where Agents' MCP servers reach the Board's API. */
  start(boardUrl: string): void {
    this.launch = {
      claude: this.options.claude,
      mcp: this.options.mcp,
      dataDir: this.options.dataDir,
      boardUrl,
      baseEnv: this.options.baseEnv ?? process.env,
    };
    // The processes of the last run are gone, so a tool line it left open will never get its result.
    for (const message of this.board.listOpenToolCalls()) {
      this.board.updateToolCall({ messageId: message.id, output: TOOL_STOPPED_OUTPUT, isError: true });
    }
    // An Agent left Working was cut off when the last run ended, and its background tasks died with its process.
    for (const agent of this.board.listAgents()) {
      this.board.setAgentBackgroundTasks(agent.id, 0);
      if (agent.status === 'working') this.board.setAgentStatus(agent.id, 'idle');
    }
    this.unsubscribe = this.board.subscribe((event) => this.onBoardEvent(event));
    for (const agent of this.board.listAgents()) {
      const runner = this.runnerFor(agent.id);
      // Only a new Message from the Owner wakes an Ended Agent, not one that was waiting when it ended.
      if (agent.status === 'ended') runner.noteEnded();
      else runner.deliverPending();
    }
  }

  stop(agentId: AgentId): void {
    this.runners.get(agentId)?.stop();
  }

  end(agentId: AgentId): void {
    this.runnerFor(agentId).end();
  }

  /**
   * Stops every process so no Agent's folder is in use, and keeps any from starting until `resume`. Idle processes stop
   * as the idle timeout stops them: no status changes, and the next Message resumes the same session.
   * Resolves to false, and stops nothing, when an Agent is Working or the engine is paused already.
   * Also resolves to false, with the engine resumed, when the processes have not exited within `pauseTimeoutMs`.
   */
  async pause(): Promise<boolean> {
    if (this.paused || this.board.listAgents().some((agent) => agent.status === 'working')) return false;
    this.paused = true;
    const exited = Promise.all([...this.runners.values()].map((runner) => runner.pause())).then(() => true);
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), this.options.pauseTimeoutMs ?? 10_000);
    });
    try {
      const stopped = await Promise.race([exited, timedOut]);
      if (!stopped) this.resume();
      return stopped;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Starts delivering again for every Agent with pending Deliveries. One Agent failing to start does not hold back the rest. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    for (const agent of this.board.listAgents()) {
      try {
        this.runnerFor(agent.id).resume();
      } catch (error) {
        console.error(`Could not resume the Agent ${agent.name}`, error);
      }
    }
  }

  /**
   * Kills every process and leaves Working Agents Idle. Call it before the Board closes.
   * Every process is killed at once, and waiting for them stops after `shutdownTimeoutMs`, so quitting cannot hang.
   */
  async shutdown(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    const stopped = Promise.all([...this.runners.values()].map((runner) => runner.shutdown()));
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise((resolve) => {
      giveUp = setTimeout(resolve, this.options.shutdownTimeoutMs ?? 5000);
    });
    await Promise.race([stopped, timedOut]);
    clearTimeout(giveUp);
  }

  private runnerFor(agentId: AgentId): AgentRunner {
    let runner = this.runners.get(agentId);
    if (!runner) {
      if (!this.launch) throw new Error('The Agent engine has not been started');
      runner = new AgentRunner(this.board, agentId, this.launch, this.timing);
      if (this.paused) void runner.pause();
      this.runners.set(agentId, runner);
    }
    return runner;
  }

  /**
   * The Board announces an event while it is still announcing the events before it. A write made right here would
   * be announced ahead of them and reach the API's WebSocket clients out of order, so the reaction waits a tick.
   */
  private onBoardEvent(logged: LoggedEvent): void {
    queueMicrotask(() => {
      try {
        this.react(logged);
      } catch (error) {
        console.error('Agent engine could not react to a Board event', error);
      }
    });
  }

  private react(logged: LoggedEvent): void {
    if (this.unsubscribe === null) return; // shut down since the event was announced
    const { event } = logged;
    if (event.type === 'agent') {
      this.runners.get(event.agent.id)?.noteChoiceChanged();
    } else if (event.type === 'message' && event.message.body.kind === 'text') {
      const thread = this.board.getThread(event.message.threadId);
      const targetId = thread && deliveryTargetId(thread);
      if (targetId) this.runnerFor(targetId).deliverPending();
    }
  }
}
