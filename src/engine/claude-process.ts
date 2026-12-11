// One headless `claude -p` child process: starting it, talking stream-json to it, and killing it with its whole tree.
// It knows nothing about the Board. The Agent runner decides what the output means.
import { spawn, type ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import { encodeInterrupt, encodeUserMessage, parseOutputLine, type ClaudeOutput } from './protocol';

/** How to start claude. Tests start the fake with `{ command: process.execPath, prefixArgs: [fakeClaudePath] }`. */
export interface ClaudeCommand {
  command: string;
  prefixArgs: readonly string[];
}

export interface ExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Set when the process could not be started at all, such as when `claude` is not on PATH. */
  startError: string | null;
}

export interface ClaudeProcessOptions {
  claude: ClaudeCommand;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  onOutput(output: ClaudeOutput): void;
  /** Called exactly once, however the process ends. */
  onExit(info: ExitInfo): void;
}

/**
 * The environment an Agent runs in. Claude Code and Anthropic variables are dropped, so an Agent never inherits
 * the Claude Code session Janko was started from and always runs on the Owner's own login.
 * Windows variable names are case-insensitive, so the match is too.
 */
export function cleanClaudeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    const upper = name.toUpperCase();
    const isSessionVariable = (upper.startsWith('CLAUDE') && upper !== 'CLAUDE_CONFIG_DIR') || upper.startsWith('ANTHROPIC');
    if (isSessionVariable || upper === 'ELECTRON_RUN_AS_NODE') continue;
    kept[name] = value;
  }
  return kept;
}

export class ClaudeProcess {
  /** Null when spawning threw, which Node does for a Windows .cmd file that it will not run without a shell. */
  private readonly child: ChildProcess | null;
  private alive = true;
  private interruptCount = 0;
  /** Resolves when the process has ended. */
  readonly exited: Promise<void>;

  constructor(options: ClaudeProcessOptions) {
    const args = [...options.claude.prefixArgs, ...options.args];
    let child: ChildProcess | null = null;
    let spawnError: string | null = null;
    try {
      // No shell: a prompt with quotes and newlines must reach claude as one argument.
      child = spawn(options.claude.command, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch (error) {
      spawnError = error instanceof Error ? error.message : String(error);
    }
    this.child = child;

    this.exited = new Promise<void>((resolve) => {
      const finish = (info: ExitInfo) => {
        if (!this.alive) return;
        this.alive = false;
        options.onExit(info);
        resolve();
      };
      // Report asynchronously, so the caller has its reference to this process by then.
      if (child === null) return void process.nextTick(finish, { code: null, signal: null, startError: spawnError });
      child.once('error', (error) => finish({ code: null, signal: null, startError: error.message }));
      child.once('exit', (code, signal) => finish({ code, signal, startError: null }));
    });

    // A write to a process that just died fails with EPIPE. The exit event reports that, so this one is not news.
    child?.stdin?.on('error', () => {});
    if (child?.stdout) {
      readline.createInterface({ input: child.stdout }).on('line', (line) => {
        if (!this.alive) return;
        for (const output of parseOutputLine(line)) options.onOutput(output);
      });
    }
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  send(text: string): void {
    if (this.alive) this.child?.stdin?.write(encodeUserMessage(text));
  }

  /** Ends the current step. The process stays alive. */
  interrupt(): void {
    this.interruptCount += 1;
    if (this.alive) this.child?.stdin?.write(encodeInterrupt(`janko-interrupt-${this.interruptCount}`));
  }

  /** Kills the process and everything it started. claude starts MCP servers as children, so killing only claude leaves them running. */
  kill(): void {
    const { child } = this;
    const pid = child?.pid;
    if (!this.alive || !child || pid === undefined) return;
    if (process.platform !== 'win32') {
      child.kill();
      return;
    }
    const taskkill = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    taskkill.once('error', () => child.kill());
  }
}
