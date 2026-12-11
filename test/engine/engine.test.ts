// The Agent engine against a real Board in memory and the fake claude (test/fake-claude.mjs).
// Every test asserts what the Owner would see: Board state, Messages, and what the fake claude was started with.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAgentChoice } from '../../src/core/agent-choice';
import { openBoard, type Board } from '../../src/core/board';
import { inboxItems } from '../../src/core/inbox';
import { defaultSettings, type Agent, type AgentStatus, type BoardEvent, type Channel, type Message } from '../../src/core/model';
import { cleanClaudeEnv, type ClaudeCommand } from '../../src/engine/claude-process';
import { AgentRunner, TOOL_STOPPED_OUTPUT } from '../../src/engine/agent-runner';
import { AgentEngine } from '../../src/engine/engine';
import { buildSystemPrompt } from '../../src/engine/system-prompt';
import { notificationFor } from '../../src/main/notifications';

const fakeClaude = path.join(import.meta.dirname, '..', 'fake-claude.mjs');

interface LogEntry {
  pid: number;
  kind: 'start' | 'stdin';
  argv?: string[];
  cwd?: string;
  envNames?: string[];
  line?: string;
}

interface SetupOptions {
  /** Added to the environment the engine hands to claude, before cleaning. */
  env?: Record<string, string>;
  idleTimeoutMs?: number;
  /** How long after a turn ends the engine waits for a turn that reads what it wrote. Default 400. */
  redeliverMs?: number;
  /** The longest shutdown may wait. Default 5000. */
  shutdownTimeoutMs?: number;
  /** Replaces the fake claude. */
  claude?: ClaudeCommand;
  /** The longest `pause` waits for processes to exit. */
  pauseTimeoutMs?: number;
  /** Leave the engine stopped, so a test can prepare the Board first. */
  start?: boolean;
}

interface Harness {
  board: Board;
  channel: Channel;
  engine: AgentEngine;
  folder: string;
  dataDir: string;
  /** Creates an Agent in a Thread of its own. Its brief, if given, is the Owner's start Message. */
  createAgent(name?: string, brief?: string): Agent;
  /** The Owner writes in an Agent's Thread. */
  say(agent: Agent, markdown: string): void;
  /** What each fake claude process logged, oldest first. */
  starts(): LogEntry[];
  stdin(): LogEntry[];
  replies(agent: Agent): string[];
  status(agent: Agent): AgentStatus;
}

const toClean: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const clean of toClean.splice(0).reverse()) await clean();
});

function setup(options: SetupOptions = {}): Harness {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-engine-project-'));
  // The root is inside the scratch folder and nothing makes it, so no test touches the home folder.
  const board = openBoard(':memory:', { defaultRootFolder: path.join(folder, 'root') });
  const channel = board.createChannel({ name: 'build' });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-engine-data-'));
  const logFile = path.join(dataDir, 'fake-claude.log');
  const engine = new AgentEngine({
    board,
    dataDir,
    claude: options.claude ?? { command: process.execPath, prefixArgs: [fakeClaude] },
    mcp: { command: process.execPath, args: ['mcp.cjs'], env: { SOMETHING_FOR_MCP: '1' } },
    baseEnv: { ...process.env, FAKE_CLAUDE_LOG: logFile, ...options.env },
    ...(options.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: options.idleTimeoutMs }),
    redeliverMs: options.redeliverMs ?? 400,
    ...(options.shutdownTimeoutMs === undefined ? {} : { shutdownTimeoutMs: options.shutdownTimeoutMs }),
    stopGraceMs: 2000,
    ...(options.pauseTimeoutMs === undefined ? {} : { pauseTimeoutMs: options.pauseTimeoutMs }),
  });
  if (options.start !== false) engine.start('http://127.0.0.1:4317');

  // Processes must be gone before their folders can be removed on Windows.
  toClean.push(async () => {
    await engine.shutdown();
    board.close();
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  const log = (): LogEntry[] =>
    fs.existsSync(logFile)
      ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as LogEntry)
      : [];
  const say = (agent: Agent, markdown: string) => {
    board.postMessage({ threadId: agent.threadId, author: { kind: 'owner' }, body: { kind: 'text', markdown } });
  };

  return {
    board,
    channel,
    engine,
    folder,
    dataDir,
    createAgent(name = 'ada', brief) {
      const { agent, message } = board.createAgentThread({
        channelId: channel.id,
        markdown: brief ?? `@janko ${name}`,
        folder,
        model: null,
        effort: null,
        name,
      });
      // Without a brief the start Message is already read, so the Agent stays asleep until the test says something.
      if (brief === undefined) board.markDeliveriesSent(agent.id, [message.id]);
      return agent;
    },
    say,
    starts: () => log().filter((entry) => entry.kind === 'start'),
    stdin: () => log().filter((entry) => entry.kind === 'stdin'),
    replies: (agent) =>
      board
        .listMessages(agent.threadId)
        .flatMap((m) => (m.author.kind === 'agent' && m.author.agentId === agent.id && m.body.kind === 'text' ? [m.body.markdown] : [])),
    status: (agent) => board.getAgent(agent.id)?.status ?? 'ended',
  };
}

async function until(condition: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function untilValue<T>(value: () => T | undefined | false, what: string): Promise<T> {
  await until(() => Boolean(value()), what);
  return value() as T;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The value after a flag in a process's argv. */
function flagValue(argv: string[] | undefined, flag: string): string | undefined {
  const index = argv?.indexOf(flag) ?? -1;
  return index >= 0 ? argv?.[index + 1] : undefined;
}

function textOfMessage(h: Harness, id: Message['id']): string {
  const body = h.board.getMessage(id)?.body;
  return body?.kind === 'text' ? body.markdown : '';
}

function deliveryStates(h: Harness, agent: Agent): string[] {
  // The Delivery of the start Message that `createAgent` marks read at once is not part of what these tests are about.
  const silentStart = `@janko ${agent.name}`;
  return h.board
    .listDeliveries(agent.id)
    .filter((delivery) => !(delivery.messageId === agent.startMessageId && h.board.getMessage(delivery.messageId)?.body.kind === 'text' && textOfMessage(h, delivery.messageId) === silentStart))
    .map((delivery) => delivery.state);
}

function homeMessages(h: Harness, agent: Agent): Message[] {
  return h.board.listMessages(agent.threadId);
}

function notes(h: Harness, agent: Agent): string[] {
  return homeMessages(h, agent).flatMap((m) => (m.body.kind === 'notice' ? [m.body.text] : []));
}

/** Records the Agent's status each time it changes. */
function watchStatuses(h: Harness, agent: Agent): AgentStatus[] {
  const seen: AgentStatus[] = [];
  h.board.subscribe((logged) => {
    if (logged.event.type !== 'agent' || logged.event.agent.id !== agent.id) return;
    if (seen.at(-1) !== logged.event.agent.status) seen.push(logged.event.agent.status);
  });
  return seen;
}

/** Every `agent` event of the Agent, in order, as the Owner's app and notifications would see them. */
function watchAgentEvents(h: Harness, agent: Agent): Agent[] {
  const seen: Agent[] = [];
  h.board.subscribe((logged) => {
    if (logged.event.type === 'agent' && logged.event.agent.id === agent.id) seen.push(logged.event.agent);
  });
  return seen;
}

/** What the notifier would raise for these events: one when the status steps from Working to Idle. */
function notificationsFor(events: Agent[]): { atEvent: number }[] {
  const raised: { atEvent: number }[] = [];
  events.forEach((agent, index) => {
    const event: BoardEvent = { type: 'agent', agent };
    const previousAgentStatus = events[index - 1]?.status ?? null;
    const context = { previousAgentStatus, latestAgentText: null, thread: { id: agent.threadId, title: 'A Thread' }, handle: '@owner' };
    if (notificationFor(event, context)) raised.push({ atEvent: index });
  });
  return raised;
}

/** Starts an Agent and waits until its first reply is in and it is Idle again. */
async function startAndAnswer(h: Harness, brief: string, name?: string): Promise<Agent> {
  const agent = h.createAgent(name);
  h.say(agent, brief);
  await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'the first reply and Idle');
  return agent;
}

describe('starting an Agent', () => {
  it('runs claude clean and unrestricted in the Thread folder, and shows its reply in the Thread', async () => {
    const h = setup({
      env: {
        ANTHROPIC_API_KEY: 'secret',
        CLAUDECODE: '1',
        CLAUDE_CODE_ENTRYPOINT: 'cli',
        CLAUDE_CONFIG_DIR: 'C:\\owner-claude',
      },
    });
    const agent = h.createAgent('ada');
    const statuses = watchStatuses(h, agent);
    h.say(agent, 'hello there');
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'the reply and Idle');

    const [start] = h.starts();
    expect(h.starts()).toHaveLength(1);
    expect(fs.realpathSync(start?.cwd ?? '')).toBe(fs.realpathSync(h.folder));
    expect(flagValue(start?.argv, '--permission-mode')).toBe('bypassPermissions');
    expect(start?.argv).not.toContain('--resume');
    expect(start?.argv).not.toContain('--model');
    // Only the Owner's CLAUDE_CONFIG_DIR gets through. PRESSURE_COOKER names would come from the machine running the tests.
    expect(start?.envNames?.filter((name) => !name.startsWith('PRESSURE_COOKER'))).toEqual(['CLAUDE_CONFIG_DIR']);

    const prompt = flagValue(start?.argv, '--append-system-prompt') ?? '';
    const thread = h.board.getThread(agent.threadId);
    expect(prompt).toContain(`You are @${agent.name}, the Agent of the Thread "${thread?.title}" (id ${agent.threadId}) in #build`);
    expect(prompt).toContain(`You work in ${h.folder}.`);
    expect(prompt).not.toContain('complete_task');

    const mcpConfigPath = flagValue(start?.argv, '--mcp-config') ?? '';
    const mcpConfig = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
    expect(mcpConfig.mcpServers.janko.env).toMatchObject({
      PRESSURE_COOKER_AGENT_ID: agent.id,
      PRESSURE_COOKER_URL: 'http://127.0.0.1:4317',
      SOMETHING_FOR_MCP: '1',
    });

    expect(h.replies(agent)).toEqual(['ok: hello there']);
    expect(h.board.getAgent(agent.id)?.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(statuses).toEqual(['working', 'idle']);
  });

  it("closes a helper's tool line that never got a result once the call that started the helper returns", async () => {
    const h = setup();
    const agent = await startAndAnswer(h, '[helper-open] go');

    const tools = homeMessages(h, agent).flatMap((m) => (m.body.kind === 'tool' ? [m.body] : []));
    expect(tools.map((t) => [t.name, t.parentToolUseId === null ? 'own' : 'helper', t.output, t.isError])).toEqual([
      ['Agent', 'own', 'helper stopped', true],
      ['Bash', 'helper', TOOL_STOPPED_OUTPUT, true],
    ]);
  });

  it('turns tool calls into tool Messages with their output filled in', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, '[write src/a.ts] [tool 50] go');

    const tools = homeMessages(h, agent).flatMap((m) => (m.body.kind === 'tool' ? [m.body] : []));
    expect(tools.map((t) => [t.name, t.output, t.isError])).toEqual([
      ['Write', 'updated src/a.ts', false],
      ['Bash', 'done', false],
    ]);
    expect(tools[0]?.input).toMatchObject({ file_path: 'src/a.ts' });
  });

  it('does not start when its folder is missing, and says so', async () => {
    const h = setup();
    const { agent } = h.board.createAgentThread({
      channelId: h.channel.id,
      markdown: 'hello',
      folder: path.join(h.folder, 'not-there'),
      model: null,
      effort: null,
    });
    await until(() => notes(h, agent).length === 1, 'a notice');

    expect(notes(h, agent)[0]).toContain('its folder does not exist');
    expect(h.starts()).toHaveLength(0);
    expect(h.status(agent)).toBe('idle');
  });

  it('turns an Agent left Working by a previous run Idle', () => {
    const h = setup({ start: false });
    const agent = h.createAgent();
    h.board.setAgentStatus(agent.id, 'working');

    h.engine.start('http://127.0.0.1:4317');

    expect(h.status(agent)).toBe('idle');
  });
});

describe('Messages while an Agent works', () => {
  it('answers a Message written during a tool step in the same turn', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 600] first');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    expect(h.status(agent)).toBe('working');

    h.say(agent, 'second');
    await until(() => h.status(agent) === 'idle' && h.replies(agent).length > 0, 'the reply and Idle');

    expect(h.replies(agent)).toEqual(['ok: [tool 600] first | also: second']);
    expect(h.starts()).toHaveLength(1);
  });

  it('Stop ends the step, leaves the same process alive, and the next Message is answered', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 30000] a very long step');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.stop(agent.id);
    await until(() => h.status(agent) === 'idle', 'Idle after Stop');
    expect(isAlive(pid)).toBe(true);

    h.say(agent, 'are you there');
    await until(() => h.replies(agent).length === 1, 'the answer');
    expect(h.replies(agent)).toEqual(['ok: are you there']);
    expect(h.starts()).toHaveLength(1);
  });

  it('kills the process and goes Idle when Stop is not answered in time, and the next Message resumes the session', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 30000] [deaf] a step that ignores the interrupt');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    const [{ pid }] = h.starts() as [LogEntry];
    const sessionId = h.board.getAgent(agent.id)?.sessionId;

    h.engine.stop(agent.id);
    await until(() => h.status(agent) === 'idle' && !isAlive(pid), 'the kill after the grace period');
    await pause(500);
    // The stopped Message is not run again by a process that replaces the killed one.
    expect(h.starts()).toHaveLength(1);
    expect(h.replies(agent)).toEqual([]);

    h.say(agent, 'are you there');
    await until(() => h.replies(agent).length === 1, 'the answer');
    expect(flagValue(h.starts()[1]?.argv, '--resume')).toBe(sessionId);
  });
});

describe('Deliveries are acknowledged by claude, not by the write', () => {
  it('stays pending while a Message written mid-turn is unread, and is sent once claude echoes it', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 700] first');
    await until(() => h.stdin().length === 1 && homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool step');
    expect(deliveryStates(h, agent)).toEqual(['sent']);

    h.say(agent, 'second');
    await until(() => h.stdin().length === 2, 'the second write');
    // claude has the line but has not read it: it reads it after the tool step.
    expect(deliveryStates(h, agent)).toEqual(['sent', 'pending']);

    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'the answer');
    expect(deliveryStates(h, agent)).toEqual(['sent', 'sent']);
  });

  it('keeps the brief pending when claude cannot be started, and a later start sends it', async () => {
    const missing = path.join(os.tmpdir(), 'pressure-cooker-no-such-claude');
    const claude: ClaudeCommand = { command: missing, prefixArgs: [] };
    const h = setup({ claude });
    const agent = h.createAgent();
    h.say(agent, 'the brief');
    await until(() => notes(h, agent).length === 1 && h.status(agent) === 'idle', 'the start failure note');

    expect(notes(h, agent)[0]).toContain('Pressure Cooker could not start `claude`');
    expect(notes(h, agent)[0]).toContain('PRESSURE_COOKER_CLAUDE_COMMAND');
    expect(deliveryStates(h, agent)).toEqual(['pending']);

    claude.command = process.execPath;
    claude.prefixArgs = [fakeClaude];
    h.say(agent, 'are you there');
    await until(() => h.replies(agent).length === 2 && h.status(agent) === 'idle', 'both answers');

    expect(h.replies(agent)).toEqual(['ok: the brief', 'ok: are you there']);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'sent']);
  });

  it('drops an unread Message when Stop kills the process, and does not run it on the next start', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 30000] [deaf] a step that ignores the interrupt');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    h.say(agent, 'did you see this');
    await until(() => h.stdin().length === 2, 'the second write');
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.stop(agent.id);
    await until(() => !isAlive(pid) && h.status(agent) === 'idle', 'the kill');
    await pause(500);

    expect(deliveryStates(h, agent)).toEqual(['sent', 'dropped']);
    expect(notes(h, agent)).toEqual([
      'Stopped. 1 Message it had not read yet was not delivered. Send it again if you still want it.',
    ]);
    expect(h.starts()).toHaveLength(1);
    expect(h.replies(agent)).toEqual([]);
  });

  it('does not wake an Ended Agent for a Message that was unread when it ended, but a later reply wakes it and gets both answered', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 30000] a long step');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    h.say(agent, 'unread when you ended');
    await until(() => h.stdin().length === 2, 'the second write');

    h.engine.end(agent.id);
    await until(() => !isAlive((h.starts()[0] as LogEntry).pid), 'the process to die');
    await pause(400);
    expect(h.starts()).toHaveLength(1);
    expect(h.status(agent)).toBe('ended');

    h.say(agent, 'welcome back');
    await until(() => h.replies(agent).length === 2 && h.status(agent) === 'idle', 'both answers');
    expect(h.replies(agent)).toEqual(['ok: unread when you ended', 'ok: welcome back']);
  });

  it('stays Working between two Messages that become two separate turns, even when the second turn starts late', async () => {
    const h = setup({ redeliverMs: 5000 });
    const agent = h.createAgent();
    const statuses = watchStatuses(h, agent);
    h.say(agent, '[tool 400] [solo] first');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    h.say(agent, 'second');
    await until(() => h.replies(agent).length === 2 && h.status(agent) === 'idle', 'both answers');

    expect(h.replies(agent)).toEqual(['ok: [tool 400] [solo] first', 'ok: second']);
    expect(statuses).toEqual(['working', 'idle']);
    expect(h.starts()).toHaveLength(1);
  });

  it('writes Messages again when claude never reads them, which is what an interrupt can do to them', async () => {
    const h = setup();
    const agent = h.createAgent();
    const statuses = watchStatuses(h, agent);
    h.say(agent, '[tool 300] [drop] first');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    h.say(agent, 'lost in the middle');
    await until(() => h.replies(agent).length === 2 && h.status(agent) === 'idle', 'the answer to the second write');

    expect(h.replies(agent)).toEqual(['ok: [tool 300] [drop] first', 'ok: lost in the middle']);
    expect(h.stdin().filter((entry) => entry.line?.includes('lost in the middle'))).toHaveLength(2);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'sent']);
    expect(statuses).toEqual(['working', 'idle']);
  });
});

describe('tool lines that never get a result', () => {
  /** Each tool line of the Home thread as [name, output, isError]. */
  function toolLines(h: Harness, agent: Agent) {
    return homeMessages(h, agent).flatMap((m) => (m.body.kind === 'tool' ? [[m.body.name, m.body.output, m.body.isError]] : []));
  }

  async function startLongStep(h: Harness, agent: Agent) {
    h.say(agent, '[tool 30000] a very long step');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    expect(toolLines(h, agent)).toEqual([['Bash', null, false]]);
  }

  it('are closed with an error when the Agent is Ended', async () => {
    const h = setup();
    const agent = h.createAgent();
    await startLongStep(h, agent);

    h.engine.end(agent.id);

    await until(() => toolLines(h, agent)[0]?.[1] !== null, 'the tool line to close');
    expect(toolLines(h, agent)).toEqual([['Bash', 'Stopped before it finished.', true]]);
  });

  it('are closed with an error when the process crashes', async () => {
    const h = setup();
    const agent = h.createAgent();
    await startLongStep(h, agent);
    const [{ pid }] = h.starts() as [LogEntry];

    process.kill(pid);

    await until(() => notes(h, agent).length === 1, 'the crash note');
    expect(toolLines(h, agent)).toEqual([['Bash', 'Stopped before it finished.', true]]);
  });

  it('are closed with an error when Pressure Cooker shuts down', async () => {
    const h = setup();
    const agent = h.createAgent();
    await startLongStep(h, agent);

    await h.engine.shutdown();

    expect(toolLines(h, agent)).toEqual([['Bash', 'Stopped before it finished.', true]]);
  });

  it('left open by a previous run are closed when the engine starts', () => {
    const h = setup({ start: false });
    const agent = h.createAgent();
    const open = h.board.postMessage({
      threadId: agent.threadId,
      author: { kind: 'agent', agentId: agent.id },
      body: { kind: 'tool', toolUseId: 'toolu_old', name: 'Bash', input: {}, output: null, isError: false, parentToolUseId: null },
    });
    const finished = h.board.postMessage({
      threadId: agent.threadId,
      author: { kind: 'agent', agentId: agent.id },
      body: { kind: 'tool', toolUseId: 'toolu_done', name: 'Read', input: {}, output: 'fine', isError: false, parentToolUseId: null },
    });

    h.engine.start('http://127.0.0.1:4317');

    expect(h.board.getMessage(open.id)?.body).toMatchObject({ output: 'Stopped before it finished.', isError: true });
    expect(h.board.getMessage(finished.id)?.body).toMatchObject({ output: 'fine', isError: false });
  });
});

describe('End and waking', () => {
  it('End kills the process. Guests and Agents do not wake it. The Owner does, on the same session.', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');
    const sessionId = h.board.getAgent(agent.id)?.sessionId;
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.end(agent.id);
    await until(() => !isAlive(pid), 'the process to die');
    expect(h.status(agent)).toBe('ended');

    const guest = h.board.registerGuest('visitor');
    const other = h.createAgent('bob');
    h.board.postMessage({ threadId: agent.threadId, author: { kind: 'guest', guestId: guest.id }, body: { kind: 'text', markdown: 'psst' } });
    h.board.postMessage({ threadId: agent.threadId, author: { kind: 'agent', agentId: other.id }, body: { kind: 'text', markdown: 'hey' } });
    await pause(300);
    expect(h.starts()).toHaveLength(1);
    expect(h.status(agent)).toBe('ended');

    h.say(agent, 'welcome back');
    await until(() => h.replies(agent).length === 2 && h.status(agent) === 'idle', 'the Owner wakes the Agent');
    expect(h.starts()).toHaveLength(2);
    expect(flagValue(h.starts()[1]?.argv, '--resume')).toBe(sessionId);
  });

  it('wakes on an Owner reply that lands while the process is still being stopped by End', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');

    // Killing a process takes a moment, and the reply comes before it is done.
    h.engine.end(agent.id);
    h.say(agent, 'sorry, one more thing');

    await until(() => h.replies(agent).length === 2 && h.status(agent) === 'idle', 'the answer to the reply');
    expect(h.replies(agent)).toEqual(['ok: hello', 'ok: sorry, one more thing']);
    expect(h.starts()).toHaveLength(2);
  });

  it('does not wake on a Guest or Agent Message that lands while the process is still being stopped by End', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');
    const guest = h.board.registerGuest('visitor');

    h.engine.end(agent.id);
    h.board.postMessage({ threadId: agent.threadId, author: { kind: 'guest', guestId: guest.id }, body: { kind: 'text', markdown: 'psst' } });

    await pause(500);
    expect(h.starts()).toHaveLength(1);
    expect(h.status(agent)).toBe('ended');
  });

  it('End releases the Agent\'s Claims, so another Agent can take the Task', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');
    const task = h.board.createTask({ channelId: h.channel.id, author: { kind: 'owner' }, title: 'Fix it', markdown: 'Fix it' });
    h.board.claimTask(task.id, { kind: 'agent', agentId: agent.id });

    h.engine.end(agent.id);

    expect(h.status(agent)).toBe('ended');
    expect(h.board.getThread(task.id)).toMatchObject({ task: { status: { state: 'ready' } } });
    const noteTexts = h.board.listMessages(task.id).flatMap((m) => (m.body.kind === 'notice' ? [m.body.text] : []));
    expect(noteTexts).toEqual(['ada claimed this Task.', 'ada was Ended, so this Task was released.']);
  });

  it('delivers a Message in a Task thread to the Agent that holds the Claim', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');
    const task = h.board.createTask({ channelId: h.channel.id, author: { kind: 'owner' }, title: 'Fix it', markdown: 'Fix it' });
    h.board.claimTask(task.id, { kind: 'agent', agentId: agent.id });

    h.board.postMessage({ threadId: task.id, author: { kind: 'owner' }, body: { kind: 'text', markdown: 'use the v2 API' } });

    await until(() => h.stdin().some((entry) => entry.line?.includes('use the v2 API')), 'the Task Message to reach claude');
  });

  it('tells an Agent which model and effort its subagents run on, from the settings', () => {
    const h = setup({ start: false });
    const agent = h.createAgent();
    const thread = h.board.getThread(agent.threadId)!;
    const prompt = buildSystemPrompt(agent, thread, h.channel, {
      ...h.board.getSettings(),
      defaultModel: 'opus-x',
      defaultEffort: 'high',
      codingModel: 'sonnet-y',
      codingEffort: 'low',
    });
    expect(prompt).toContain('run on sonnet-y with effort low');
    expect(prompt).toContain('run on opus-x with effort high');
    expect(prompt).toContain('poteto-mode');
  });

  it('tells an Agent to grill with its own skills and to propose Owner-only skills in a Run card', () => {
    const h = setup({ start: false });
    const agent = h.createAgent();
    const prompt = buildSystemPrompt(agent, h.board.getThread(agent.threadId)!, h.channel, h.board.getSettings());
    expect(prompt).toContain('`grilling` and `domain-modeling` skills');
    expect(prompt).toContain('`post_run_card`');
    expect(prompt).toContain('Never try to start such a skill yourself');
  });

  it('tells an Agent the Owner\'s Handle from Settings', () => {
    const h = setup({ start: false });
    const agent = h.createAgent();
    const thread = h.board.getThread(agent.threadId)!;
    const sentence = (handle: string) =>
      `When you need a decision from the Owner, or they must do something, write their Handle, ${handle}, in your Message. It puts the Thread in their Inbox.`;
    expect(buildSystemPrompt(agent, thread, h.channel, h.board.getSettings())).toContain(sentence('@owner'));
    expect(buildSystemPrompt(agent, thread, h.channel, { ...h.board.getSettings(), handle: '@boss' })).toContain(sentence('@boss'));
  });

  it('stops the process after the idle timeout and resumes the same session on the next Message', async () => {
    const h = setup({ idleTimeoutMs: 300 });
    const agent = await startAndAnswer(h, 'hello');
    const sessionId = h.board.getAgent(agent.id)?.sessionId;
    const [{ pid }] = h.starts() as [LogEntry];

    await until(() => !isAlive(pid), 'the idle timeout to stop the process');
    expect(h.status(agent)).toBe('idle');

    h.say(agent, 'again');
    await until(() => h.replies(agent).length === 2, 'the second answer');
    expect(flagValue(h.starts()[1]?.argv, '--resume')).toBe(sessionId);
  });
});

describe('pause', () => {
  it('stops an Idle process without a status change, holds a Delivery back, and resumes the same session', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');
    const sessionId = h.board.getAgent(agent.id)?.sessionId;
    const [{ pid }] = h.starts() as [LogEntry];
    const statuses = watchAgentEvents(h, agent);

    expect(await h.engine.pause()).toBe(true);
    expect(isAlive(pid)).toBe(false);
    expect(h.status(agent)).toBe('idle');

    h.say(agent, 'again');
    await pause(600);
    expect(h.starts()).toHaveLength(1);
    expect(h.board.pendingDeliveries(agent.id)).toHaveLength(1);

    h.engine.resume();
    await until(() => h.replies(agent).length === 2, 'the second answer');
    expect(flagValue(h.starts()[1]?.argv, '--resume')).toBe(sessionId);
    expect(statuses.some((event) => event.status === 'ended')).toBe(false);
  });

  it('refuses while an Agent is Working, and stops nothing', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[bg 1000] start a subagent');
    await until(() => h.status(agent) === 'working', 'the Agent to be Working');
    const [{ pid }] = (await untilValue(() => h.starts()[0] && h.starts(), 'the process to start')) as [LogEntry];

    expect(await h.engine.pause()).toBe(false);
    expect(isAlive(pid)).toBe(true);
  });

  it('does not start a process for an Agent created during the pause until resume', async () => {
    const h = setup();
    expect(await h.engine.pause()).toBe(true);
    const agent = h.createAgent('bo', '@janko hello');
    await pause(600);
    expect(h.starts()).toHaveLength(0);

    h.engine.resume();
    await until(() => h.replies(agent).length === 1, 'the answer after resume');
  });
  it('still delivers to the next Agent when one Agent fails to start on resume', async () => {
    const h = setup();
    const ada = h.createAgent('ada');
    const bo = h.createAgent('bo');
    expect(await h.engine.pause()).toBe(true);
    // The MCP config of ada is a folder, so writing it fails when ada's process starts.
    fs.mkdirSync(path.join(h.dataDir, 'mcp', `${ada.id}.json`), { recursive: true });
    h.say(ada, 'hi');
    h.say(bo, 'hi');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => h.engine.resume()).not.toThrow();

    await until(() => h.replies(bo).length === 1, 'the answer of the Agent that could start');
    expect(h.board.pendingDeliveries(bo.id)).toHaveLength(0);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('resolves false and resumes when the processes do not exit within the time limit', async () => {
    const h = setup({ pauseTimeoutMs: 100 });
    const agent = await startAndAnswer(h, 'hello');
    vi.spyOn(AgentRunner.prototype, 'pause').mockImplementation(() => new Promise(() => {}));

    expect(await h.engine.pause()).toBe(false);
    vi.restoreAllMocks();

    h.say(agent, 'again');
    await until(() => h.replies(agent).length === 2, 'the answer after the timeout resumed the engine');
  });
});

describe('background subagents', () => {
  const wakeText = 'background task finished';

  it('stays Working from the launch until the subagent ends, then goes Idle once and notifies once', async () => {
    const h = setup();
    const agent = h.createAgent();
    const events = watchAgentEvents(h, agent);
    h.say(agent, '[bg 1000] start a subagent');

    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the reply while the subagent runs');
    // The turn has ended, and the Agent is still Working long after the idle rule would have fired.
    await pause(500);
    expect(h.status(agent)).toBe('working');

    await until(() => h.replies(agent).includes(wakeText) && h.status(agent) === 'idle', 'the wake turn and Idle');
    expect(h.board.getAgent(agent.id)?.backgroundTasks).toBe(0);

    // Working from the first write to the end of the subagent, and Idle only on the last event.
    expect(events.slice(0, -1).every((e) => e.status === 'working')).toBe(true);
    expect(events.at(-1)?.status).toBe('idle');
    // The header's count goes 0, 1, 0 (the session id also arrives as an event, so repeats are skipped).
    expect(events.map((e) => e.backgroundTasks).filter((n, i, all) => n !== all[i - 1])).toEqual([0, 1, 0]);
    // The Owner hears about it once, and only after the subagent is done.
    expect(notificationsFor(events)).toEqual([{ atEvent: events.length - 1 }]);
    expect(h.starts()).toHaveLength(1);
  });

  it("posts a subagent's tool calls with their parent id and output, and leaves the status as it was", async () => {
    const h = setup();
    const agent = h.createAgent();
    const events = watchAgentEvents(h, agent);
    h.say(agent, '[bg 600] start a subagent');

    await until(() => h.replies(agent).includes(wakeText) && h.status(agent) === 'idle', 'the wake turn and Idle');
    const tools = h.board.listMessages(agent.threadId).flatMap((m) => (m.body.kind === 'tool' ? [m.body] : []));
    const launch = tools.find((t) => t.name === 'Agent');
    expect(launch).toMatchObject({ parentToolUseId: null, output: 'Async agent launched successfully.' });
    // The subagent's text is not recorded, only its tool call with the id of the call that started it.
    expect(tools).toHaveLength(2);
    expect(tools.find((t) => t.name === 'Bash')).toMatchObject({
      parentToolUseId: launch?.toolUseId,
      input: { command: 'sleep 600' },
      output: '(Bash completed with no output)',
      isError: false,
    });
    expect(h.replies(agent)).not.toContain('SUBDONE');

    // The same status sequence, background count and notification as the test above.
    expect(events.slice(0, -1).every((e) => e.status === 'working')).toBe(true);
    expect(events.at(-1)?.status).toBe('idle');
    expect(events.map((e) => e.backgroundTasks).filter((n, i, all) => n !== all[i - 1])).toEqual([0, 1, 0]);
    expect(notificationsFor(events)).toEqual([{ atEvent: events.length - 1 }]);
  });

  it('does not stop the process on the idle timeout while a subagent runs, and stops it after', async () => {
    const h = setup({ idleTimeoutMs: 200 });
    const agent = h.createAgent();
    h.say(agent, '[bg 1500] start a subagent');
    await until(() => h.replies(agent).length === 1, 'the reply');
    const [{ pid }] = h.starts() as [LogEntry];

    await pause(800);
    expect(isAlive(pid)).toBe(true);
    expect(h.status(agent)).toBe('working');

    await until(() => h.status(agent) === 'idle', 'Idle after the subagent');
    await until(() => !isAlive(pid), 'the idle timeout to stop the process once the subagent is done');
  });

  it('answers a Delivery written while only the subagent runs, and the status does not flicker', async () => {
    const h = setup();
    const agent = h.createAgent();
    const events = watchAgentEvents(h, agent);
    h.say(agent, '[bg 1500] start a subagent');
    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 1 && h.replies(agent).length === 1, 'the reply while the subagent runs');

    h.say(agent, 'are you there');
    await until(() => h.replies(agent).includes('ok: are you there'), 'the answer');
    expect(h.status(agent)).toBe('working');
    expect(deliveryStates(h, agent)).toEqual(['sent', 'sent']);

    await until(() => h.replies(agent).includes(wakeText) && h.status(agent) === 'idle', 'the wake turn and Idle');
    expect(events.filter((e) => e.status === 'idle')).toHaveLength(1);
    expect(h.starts()).toHaveLength(1);
  });

  it('resets the background count to 0 when the process is killed, and at engine start', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[bg 30000] start a long subagent');
    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to be counted');
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.end(agent.id);
    await until(() => !isAlive(pid) && h.board.getAgent(agent.id)?.backgroundTasks === 0, 'the kill to reset the count');

    const stale = setup({ start: false });
    const left = stale.createAgent();
    stale.board.setAgentBackgroundTasks(left.id, 2);
    stale.engine.start('http://127.0.0.1:4317');
    expect(stale.board.getAgent(left.id)?.backgroundTasks).toBe(0);
  });

  it('goes Idle with a crash note when the process dies while a subagent runs', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[bg 30000] start a long subagent');
    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to be counted');
    const [{ pid }] = h.starts() as [LogEntry];

    process.kill(pid);
    await until(() => notes(h, agent).length === 1 && h.status(agent) === 'idle', 'the crash note');
    expect(h.board.getAgent(agent.id)?.backgroundTasks).toBe(0);
  });
});

describe('Stop with no step to interrupt', () => {
  const stoppedNote = 'Stopped. Its background tasks were stopped too.';

  it('kills the process and its background subagents after the turn ended, goes Idle, and the next Message resumes the session', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[bg 10000] start a subagent');
    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the reply while the subagent runs');
    const [{ pid }] = h.starts() as [LogEntry];
    const sessionId = h.board.getAgent(agent.id)?.sessionId;

    h.engine.stop(agent.id);
    h.engine.stop(agent.id);
    await until(() => h.status(agent) === 'idle' && !isAlive(pid), 'Idle and the process gone');
    expect(h.board.getAgent(agent.id)?.backgroundTasks).toBe(0);
    expect(notes(h, agent)).toEqual([stoppedNote]);

    h.say(agent, 'are you there');
    await until(() => h.replies(agent).includes('ok: are you there') && h.status(agent) === 'idle', 'the answer');
    expect(h.starts()).toHaveLength(2);
    expect(flagValue(h.starts()[1]?.argv, '--resume')).toBe(sessionId);
  });

  it('kills the process while claude is about to start the turn that reads a finished subagent', async () => {
    const h = setup({ redeliverMs: 5000 });
    const agent = h.createAgent();
    h.say(agent, '[bg 300] [wake-delay 3000] start a short subagent');
    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to be counted');
    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 0, 'the subagent to finish, which opens the waking window');
    expect(h.status(agent)).toBe('working');
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.stop(agent.id);
    h.engine.stop(agent.id);
    await until(() => h.status(agent) === 'idle' && !isAlive(pid), 'Idle and the process gone');
    await pause(500);
    expect(h.status(agent)).toBe('idle');
    expect(h.replies(agent)).toEqual(['ok: [bg 300] [wake-delay 3000] start a short subagent']);
    expect(h.starts()).toHaveLength(1);
  });

  it('goes Idle without restarting, drops a Message claude had not read, and answers the next Message alone', async () => {
    const h = setup({ redeliverMs: 5000 });
    const agent = h.createAgent();
    h.say(agent, '[tool 300] [drop] first');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    h.say(agent, 'lost in the middle');
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'working', 'the first turn to end with the second Message unread');
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.stop(agent.id);
    h.engine.stop(agent.id);
    await until(() => h.status(agent) === 'idle' && !isAlive(pid), 'Idle and the process gone');
    await pause(500);
    expect(h.starts()).toHaveLength(1);
    expect(h.status(agent)).toBe('idle');
    expect(deliveryStates(h, agent)).toEqual(['sent', 'dropped']);
    expect(notes(h, agent)).toEqual(['Stopped. 1 Message it had not read yet was not delivered. Send it again if you still want it.']);

    h.say(agent, 'welcome back');
    await until(() => h.replies(agent).length === 2 && h.status(agent) === 'idle', 'the answer');
    expect(h.replies(agent).slice(1)).toEqual(['ok: welcome back']);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'dropped', 'sent']);
    expect(h.starts()).toHaveLength(2);
  });

  it('stays Idle through a second Stop in the states where nothing is running or being interrupted', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.engine.stop(agent.id);
    expect(h.status(agent)).toBe('idle');

    h.say(agent, 'hello');
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'the answer');
    h.engine.stop(agent.id);
    expect(h.status(agent)).toBe('idle');
    expect(h.starts()).toHaveLength(1);

    h.say(agent, '[tool 30000] a very long step');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    h.engine.stop(agent.id);
    h.engine.stop(agent.id);
    await until(() => h.status(agent) === 'idle', 'Idle after Stop');
    h.say(agent, 'still there');
    await until(() => h.replies(agent).includes('ok: still there'), 'the answer');
    expect(h.starts()).toHaveLength(1);
  });

  it('stays Working until both of two background subagents finish, then goes Idle once', async () => {
    const h = setup();
    const agent = h.createAgent();
    const events = watchAgentEvents(h, agent);
    h.say(agent, '[bg 700] [bg 1800] start two subagents');
    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 2, 'both subagents to be counted');

    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the first subagent to finish');
    await pause(500);
    expect(h.status(agent)).toBe('working');

    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 0 && h.status(agent) === 'idle', 'the second subagent and Idle');
    expect(events.filter((e) => e.status === 'idle')).toHaveLength(1);
    expect(events.slice(0, -1).every((e) => e.status === 'working')).toBe(true);
    expect(notificationsFor(events)).toEqual([{ atEvent: events.length - 1 }]);
    expect(h.starts()).toHaveLength(1);
  });
});

describe('the default model and effort', () => {
  it('starts an Agent created with nothing chosen on opus at xhigh effort', async () => {
    const h = setup();
    const choice = resolveAgentChoice({}, h.board.getSettings());
    const { agent } = h.board.createAgentThread({ channelId: h.channel.id, markdown: 'hello', folder: h.folder, ...choice });
    await until(() => h.replies(agent).length === 1, 'the reply');

    const [start] = h.starts();
    expect(flagValue(start?.argv, '--model')).toBe('opus');
    expect(flagValue(start?.argv, '--effort')).toBe('xhigh');
  });

  it('leaves out --effort for an Agent on the Claude Code default', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');
    expect(h.starts()[0]?.argv).not.toContain('--effort');
    expect(h.board.getAgent(agent.id)?.effort).toBeNull();
  });
});

describe('changing the effort', () => {
  it('restarts an idle process, and the next Message resumes the same session with the new --effort', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');
    const sessionId = h.board.getAgent(agent.id)?.sessionId;
    const [{ pid }] = h.starts() as [LogEntry];

    h.board.setAgentChoice(agent.id, { effort: 'max' });
    await until(() => !isAlive(pid), 'the idle process to stop');

    h.say(agent, 'again');
    await until(() => h.replies(agent).length === 2, 'the second answer');
    const second = h.starts()[1];
    expect(flagValue(second?.argv, '--effort')).toBe('max');
    expect(flagValue(second?.argv, '--resume')).toBe(sessionId);
  });
});

describe('changing the model', () => {
  it('restarts an idle process now, and the next Message resumes the session on the new model', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');
    const sessionId = h.board.getAgent(agent.id)?.sessionId;
    const [{ pid }] = h.starts() as [LogEntry];

    h.board.setAgentChoice(agent.id, { model: 'new-model' });
    await until(() => !isAlive(pid), 'the idle process to stop');

    h.say(agent, 'again');
    await until(() => h.replies(agent).length === 2, 'the second answer');
    const second = h.starts()[1];
    expect(flagValue(second?.argv, '--model')).toBe('new-model');
    expect(flagValue(second?.argv, '--resume')).toBe(sessionId);
  });

  it('lets a working Agent finish its turn first, then stops it', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 400] busy');
    await until(() => h.status(agent) === 'working' && h.starts().length === 1, 'Working');
    const [{ pid }] = h.starts() as [LogEntry];

    h.board.setAgentChoice(agent.id, { model: 'new-model' });
    await until(() => h.replies(agent).length === 1, 'the turn to finish');
    await until(() => !isAlive(pid), 'the process to stop after its turn');
    expect(h.status(agent)).toBe('idle');
  });
});

describe('failures', () => {
  it('says plainly when the Claude Code sign-in is missing', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[signed-out]');
    await until(() => notes(h, agent).length === 1 && h.status(agent) === 'idle', 'the sign-in note');

    expect(notes(h, agent)[0]).toContain('claude auth login');
  });

  it('posts a note when the process exits mid-turn, goes Idle, and resumes on the next Message', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');
    const sessionId = h.board.getAgent(agent.id)?.sessionId;

    h.say(agent, '[exit 1]');
    await until(() => notes(h, agent).length === 1 && h.status(agent) === 'idle', 'the crash note');
    expect(notes(h, agent)[0]).toContain('exit code 1');
    expect(h.starts()).toHaveLength(1);

    h.say(agent, 'are you back');
    await until(() => h.replies(agent).length === 2, 'the answer after the crash');
    expect(h.starts()).toHaveLength(2);
    expect(flagValue(h.starts()[1]?.argv, '--resume')).toBe(sessionId);
  });

  it('puts the last 20 lines of stderr in a fenced block of the crash note', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[stderr-lines 30] [stderr the real reason] [exit 1]');
    await until(() => notes(h, agent).length === 1 && h.status(agent) === 'idle', 'the crash note');

    const note = notes(h, agent)[0] ?? '';
    expect(note).toContain('exit code 1');
    const block = /```\n([\s\S]*)\n```$/.exec(note)?.[1]?.split('\n');
    // 31 lines were written, the reason first, and only the last 20 are kept.
    expect(block).toHaveLength(20);
    expect(block?.at(-1)).toBe('line 30');
    expect(block?.at(0)).toBe('line 11');
    expect(block).not.toContain('the real reason');
  });

  it('keeps a short stderr whole, and leaves the fence out when claude wrote nothing', async () => {
    const h = setup();
    const noisy = h.createAgent('noisy');
    h.say(noisy, '[stderr no such model] [exit 2]');
    await until(() => notes(h, noisy).length === 1, 'the crash note');
    expect(notes(h, noisy)[0]).toMatch(/```\nno such model\n```$/);

    const quiet = h.createAgent('quiet');
    h.say(quiet, '[exit 3]');
    await until(() => notes(h, quiet).length === 1, 'the second crash note');
    expect(notes(h, quiet)[0]).not.toContain('```');
  });

  // On Windows, Node refuses to spawn a .cmd file without a shell by throwing, not by an error event.
  it.each(['no-such-claude', 'no-such-claude.cmd'])('says so when claude cannot be started at all (%s)', async (file) => {
    const h = setup({ claude: { command: path.join(os.tmpdir(), file), prefixArgs: [] } });
    const agent = h.createAgent();
    h.say(agent, 'hello');
    await until(() => notes(h, agent).length === 1 && h.status(agent) === 'idle', 'the start failure note');

    expect(notes(h, agent)[0]).toContain('Pressure Cooker could not start `claude`');
    expect(notes(h, agent)[0]).toContain('PRESSURE_COOKER_CLAUDE_COMMAND');
  });
});

describe('a session whose first turn could not sign in', () => {
  it('is not kept, because claude never saved it and --resume of it would fail', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[signed-out]');
    await until(() => notes(h, agent).length === 1 && h.status(agent) === 'idle', 'the sign-in note');
    expect(h.board.getAgent(agent.id)?.sessionId).toBeNull();

    h.engine.end(agent.id);
    h.say(agent, 'logged in now');
    await until(() => h.replies(agent).length === 1, 'the answer');
    expect(h.starts()[1]?.argv).not.toContain('--resume');
  });

  it('is kept when the sign-in fails later, because an earlier turn saved it', async () => {
    const h = setup();
    const agent = await startAndAnswer(h, 'hello');
    const sessionId = h.board.getAgent(agent.id)?.sessionId;
    expect(sessionId).not.toBeNull();

    h.say(agent, '[signed-out]');
    await until(() => notes(h, agent).length === 1 && h.status(agent) === 'idle', 'the sign-in note');
    expect(h.board.getAgent(agent.id)?.sessionId).toBe(sessionId);
  });
});

describe('shutting down', () => {
  it('stops waiting after the timeout when a process does not end, so quitting cannot hang', async () => {
    const h = setup({ shutdownTimeoutMs: 150 });
    await startAndAnswer(h, 'hello');
    const stuck = vi.spyOn(AgentRunner.prototype, 'shutdown').mockImplementation(() => new Promise(() => {}));
    try {
      const startedAt = Date.now();
      await h.engine.shutdown();
      expect(Date.now() - startedAt).toBeLessThan(3000);
      expect(stuck).toHaveBeenCalled();
    } finally {
      stuck.mockRestore();
    }
  });
});

describe('Deliveries from elsewhere on the Board', () => {
  it("reach an Agent with a [Pressure Cooker] header that names the author and the thread", async () => {
    const h = setup();
    const ada = await startAndAnswer(h, 'hello', 'ada');
    const bob = h.createAgent('bob');

    h.board.postMessage({ threadId: ada.threadId, author: { kind: 'agent', agentId: bob.id }, body: { kind: 'text', markdown: 'can you review my PR?' } });
    await until(() => h.replies(ada).length === 2, 'the answer to bob');

    const reply = h.replies(ada)[1] ?? '';
    const bobThread = h.board.getThread(bob.threadId);
    expect(reply).toContain(`[Pressure Cooker] @bob of the thread "${bobThread?.title}" (id ${bob.threadId}) wrote in the thread`);
    expect(reply).toContain('can you review my PR?');
    expect(reply).toContain('janko `reply` tool');
    expect(reply).toContain(ada.threadId);
  });

  it("pass the Owner's own words in the Agent's Thread through untouched", async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '/grill-with-docs build me a thing');
    await until(() => h.replies(agent).length === 1, 'the answer');

    expect(h.replies(agent)).toEqual(['ok: /grill-with-docs build me a thing']);
    expect(h.stdin().some((entry) => entry.line?.includes('[Pressure Cooker]'))).toBe(false);
  });
});

describe('the status follows from the facts', () => {
  const wakeText = 'background task finished';
  const slowStart = path.join(import.meta.dirname, '..', 'slow-start-claude.mjs');

  it('does not write the brief again when a cold start outlasts the redeliver wait', async () => {
    const h = setup({
      redeliverMs: 300,
      claude: { command: process.execPath, prefixArgs: [slowStart] },
      env: { SLOW_START_MS: '1500' },
    });
    const agent = h.createAgent();
    h.say(agent, 'hello');
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'the reply after a slow start');
    await pause(500);

    expect(h.stdin()).toHaveLength(1);
    expect(h.replies(agent)).toEqual(['ok: hello']);
    expect(deliveryStates(h, agent)).toEqual(['sent']);
  });

  it('Stop with a step in flight and a background task running kills the process and goes Idle', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[bg 30000] launch a subagent');
    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to run');
    h.say(agent, '[tool 30000] a long step');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool' && m.body.name === 'Bash'), 'the step');
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.stop(agent.id);
    await until(() => h.status(agent) === 'idle' && !isAlive(pid), 'Idle and the process gone');
    await pause(500);

    expect(notes(h, agent)).toEqual(['Stopped. Its background tasks were stopped too.']);
    expect(h.board.getAgent(agent.id)?.backgroundTasks).toBe(0);
    expect(h.starts()).toHaveLength(1);
  });

  it('Stop with a step in flight and a follow-up written kills the process and drops the follow-up', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 30000] a long step');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the step');
    h.say(agent, 'follow-up');
    await until(() => h.stdin().length === 2, 'the follow-up to be written');
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.stop(agent.id);
    await until(() => h.status(agent) === 'idle' && !isAlive(pid), 'Idle and the process gone');
    await pause(500);

    // An interrupt would have let claude run the follow-up as a turn of its own.
    expect(h.replies(agent)).toEqual([]);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'dropped']);
    expect(h.starts()).toHaveLength(1);
  });

  it('Stop during start-up drops the brief, goes Idle, and does not start again', async () => {
    const h = setup({
      claude: { command: process.execPath, prefixArgs: [slowStart] },
      env: { SLOW_START_MS: '1500' },
    });
    const agent = h.createAgent();
    h.say(agent, 'do the wrong thing');
    await until(() => h.status(agent) === 'working', 'Working while the process starts');

    h.engine.stop(agent.id);
    expect(h.status(agent)).toBe('idle');
    await pause(2500);

    expect(notes(h, agent)).toEqual(['Stopped. 1 Message it had not read yet was not delivered. Send it again if you still want it.']);
    expect(deliveryStates(h, agent)).toEqual(['dropped']);
    expect(h.starts()).toHaveLength(0);
    expect(h.replies(agent)).toEqual([]);
    expect(h.status(agent)).toBe('idle');
  });

  it('marks a slash-command brief sent from its markup echo and never writes it again', async () => {
    const h = setup({ redeliverMs: 300 });
    const agent = h.createAgent();
    h.say(agent, '/grill-with-docs a tiny idea');
    await until(() => h.status(agent) === 'idle' && h.replies(agent).length === 1, 'the reply and Idle');
    // Past the redeliver window: an echo that matched nothing would have been written again by now.
    await pause(800);

    expect(deliveryStates(h, agent)).toEqual(['sent']);
    expect(h.stdin()).toHaveLength(1);
    expect(h.status(agent)).toBe('idle');
  });

  it('keeps a Message the Owner sends while Stop interrupts, and sends it once the step has stopped', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 30000] a long step');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the step');
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.stop(agent.id);
    h.say(agent, 'do this instead');
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'the new instruction answered');

    expect(h.replies(agent)).toEqual(['ok: do this instead']);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'sent']);
    expect(notes(h, agent)).toEqual([]);
    expect(isAlive(pid)).toBe(true);
  });

  it('Stop that interrupts a lone step keeps the same process, and a second Stop does nothing', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 30000] a long step');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the step');
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.stop(agent.id);
    h.engine.stop(agent.id);
    await until(() => h.status(agent) === 'idle', 'Idle');
    h.engine.stop(agent.id);
    await pause(300);

    expect(isAlive(pid)).toBe(true);
    expect(notes(h, agent)).toEqual([]);
    expect(h.starts()).toHaveLength(1);
  });

  it('writes a Delivery at once while a background task runs, and the status does not flicker', async () => {
    const h = setup();
    const agent = h.createAgent();
    const statuses = watchStatuses(h, agent);
    h.say(agent, '[bg 1500] launch a subagent');
    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to run');

    h.say(agent, 'are you there');
    await until(() => h.replies(agent).includes('ok: are you there'), 'the answer');
    await until(() => h.replies(agent).includes(wakeText) && h.status(agent) === 'idle', 'the wake turn and Idle');

    expect(statuses).toEqual(['working', 'idle']);
    expect(h.starts()).toHaveLength(1);
  });

  it('writes the next Message at once to the current process after a model change while a subagent runs, and recycles at Idle', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[bg 2500] launch a subagent');
    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to run');
    const [{ pid }] = h.starts() as [LogEntry];

    h.board.setAgentChoice(agent.id, { model: 'new-model' });
    h.say(agent, 'next');
    await until(() => h.replies(agent).includes('ok: next'), 'the answer from the current process');
    expect(h.starts()).toHaveLength(1);
    expect(isAlive(pid)).toBe(true);
    expect(h.board.getAgent(agent.id)?.backgroundTasks).toBe(1);

    // The wake turn is answered before the process is replaced.
    await until(() => !isAlive(pid), 'the recycle at the next Idle');
    expect(h.replies(agent)).toContain(wakeText);
    expect(h.status(agent)).toBe('idle');

    h.say(agent, 'again');
    await until(() => h.replies(agent).includes('ok: again'), 'the answer from the new process');
    expect(flagValue(h.starts()[1]?.argv, '--model')).toBe('new-model');
  });

  it('does not lose claude\'s own wake turn when the model changes during a later step', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[bg 800] [wake-delay 1000] launch a subagent');
    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to run');
    h.say(agent, '[tool 1500] work');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool' && m.body.name === 'Bash'), 'the step');
    const [{ pid }] = h.starts() as [LogEntry];

    h.board.setAgentChoice(agent.id, { model: 'new-model' });
    await until(() => !isAlive(pid), 'the recycle');

    expect(h.replies(agent)).toContain(wakeText);
    expect(h.starts()).toHaveLength(1);
  });

  it('stays Working through the wake when the list empties during a later step, and goes Idle once at the end', async () => {
    const h = setup();
    const agent = h.createAgent();
    const statuses = watchStatuses(h, agent);
    h.say(agent, '[bg 800] [wake-delay 250] launch a subagent');
    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to run');

    h.say(agent, '[tool 1500] work');
    await until(() => h.replies(agent).includes(wakeText) && h.status(agent) === 'idle', 'the wake turn and Idle');

    expect(statuses).toEqual(['working', 'idle']);
  });

  it('writes a Delivery that arrives while a wake is expected, and answers it and the wake before going Idle', async () => {
    const h = setup({ redeliverMs: 5000 });
    const agent = h.createAgent();
    const statuses = watchStatuses(h, agent);
    h.say(agent, '[bg 300] [wake-delay 1500] launch a subagent');
    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to run');
    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 0, 'the subagent to finish');
    expect(h.status(agent)).toBe('working');

    h.say(agent, 'during the wait');
    await until(() => h.replies(agent).includes('ok: during the wait') && h.replies(agent).includes(wakeText) && h.status(agent) === 'idle', 'both turns and Idle');

    expect(statuses).toEqual(['working', 'idle']);
    expect(h.starts()).toHaveLength(1);
  });

  it('goes Idle after redeliverMs when the wake turn never comes', async () => {
    const h = setup({ redeliverMs: 400 });
    const agent = h.createAgent();
    h.say(agent, '[bg 300] [wake-delay 60000] launch a subagent');
    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 0 && h.replies(agent).length === 1, 'the subagent to finish');
    const finished = Date.now();
    expect(h.status(agent)).toBe('working');

    await until(() => h.status(agent) === 'idle', 'Idle after the wait');
    expect(Date.now() - finished).toBeGreaterThanOrEqual(300);
    expect(h.replies(agent)).toEqual(['ok: [bg 300] [wake-delay 60000] launch a subagent']);
  });

  it('writes a Message sent right after Stop to a new process at once, without waiting for the subagent that Stop killed', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[bg 5000] launch a subagent');
    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to run');
    h.say(agent, '[tool 30000] a long step');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool' && m.body.name === 'Bash'), 'the step');

    const stoppedAt = Date.now();
    h.engine.stop(agent.id);
    h.say(agent, 'after stop');
    await until(() => h.replies(agent).includes('ok: after stop'), 'the answer');

    expect(Date.now() - stoppedAt).toBeLessThan(4000);
    expect(h.starts()).toHaveLength(2);
    expect(h.stdin().some((entry) => entry.pid === h.starts()[1]?.pid && entry.line?.includes('after stop'))).toBe(true);
  });

  it('does not run a dropped Message when Pressure Cooker quits and starts again on the same Board', async () => {
    const h = setup({ redeliverMs: 5000 });
    const agent = h.createAgent();
    h.say(agent, '[tool 300] [drop] first');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the tool call');
    h.say(agent, 'lost in the middle');
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'working', 'the second Message to be unread');
    h.engine.stop(agent.id);
    await until(() => h.status(agent) === 'idle' && !isAlive((h.starts()[0] as LogEntry).pid), 'Idle and the process gone');
    await h.engine.shutdown();

    const again = new AgentEngine({
      board: h.board,
      dataDir: h.dataDir,
      claude: { command: process.execPath, prefixArgs: [fakeClaude] },
      mcp: { command: process.execPath, args: ['mcp.cjs'] },
      baseEnv: { ...process.env, FAKE_CLAUDE_LOG: path.join(h.dataDir, 'fake-claude.log') },
      redeliverMs: 5000,
    });
    toClean.push(() => again.shutdown());
    again.start('http://127.0.0.1:4317');
    await pause(1000);

    expect(h.starts()).toHaveLength(1);
    expect(h.replies(agent)).toHaveLength(1);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'dropped']);
  });

  it('goes Idle after the last reply when claude runs its wake turn before the turn that reads a Message', async () => {
    const h = setup({ redeliverMs: 5000 });
    const agent = h.createAgent();
    h.say(agent, '[bg 600] launch a subagent');
    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to run');
    h.say(agent, '[tool 1500] [solo] work');
    await until(() => h.board.getAgent(agent.id)?.backgroundTasks === 0, 'the subagent to finish during the step');
    h.say(agent, 'next');

    await until(() => h.replies(agent).includes('ok: next'), 'the answer', 15_000);
    await until(() => h.status(agent) === 'idle', 'Idle soon after the last reply, not after redeliverMs', 1500);
    expect(h.replies(agent)).toContain(wakeText);
  });

  it('does not let the echo of a re-sent Message mark the next Delivery sent', async () => {
    // The fake starts a [solo] turn 2 s after the last one ends. A window of 1.2 s re-sends a Message once, and does
    // not give up on it (at 2.4 s) before that turn reads it.
    const h = setup({ redeliverMs: 1200 });
    const agent = h.createAgent();
    h.say(agent, '[tool 300] [solo] first');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the step');
    h.say(agent, '[tool 1500] second');
    // claude starts its next turn late, so the second Message is written again.
    await until(() => h.stdin().filter((e) => e.line?.includes('second')).length === 2, 'the second Message written twice', 5000);
    h.say(agent, 'third');
    await until(() => h.stdin().some((e) => e.line?.includes('"third"')), 'the third Message written');

    // Both copies of "second" have been read by now, the third has not.
    await until(() => h.replies(agent).filter((r) => r.includes('second')).length === 1, 'the first copy answered', 15_000);
    await pause(300);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'sent', 'pending']);

    await until(() => h.replies(agent).includes('ok: third') && h.status(agent) === 'idle', 'the third answered', 15_000);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'sent', 'sent']);
  });

  it('writes a Message whose echo it cannot recognise at most twice, then counts it sent and goes Idle', async () => {
    const h = setup({ redeliverMs: 300 });
    const agent = h.createAgent();
    h.say(agent, '[odd-echo] hello');
    await until(() => deliveryStates(h, agent)[0] === 'sent', 'the Delivery given up on', 5000);
    await until(() => h.status(agent) === 'idle', 'Idle');

    // Long enough for several more redeliveries if there were any.
    await pause(1200);
    expect(h.stdin()).toHaveLength(2);
    expect(deliveryStates(h, agent)).toEqual(['sent']);
    expect(h.status(agent)).toBe('idle');
  });

  it('writes a Message claude never starts a turn for once more, then gives up and goes Idle', async () => {
    const h = setup({ redeliverMs: 300 });
    // The process has already run a turn: a brand-new one is waited on instead, because a cold start looks the same.
    const agent = await startAndAnswer(h, 'hello');
    h.say(agent, '[swallow] are you there');
    await until(() => h.status(agent) === 'idle' && deliveryStates(h, agent)[1] === 'sent', 'Idle after the re-send', 5000);

    expect(h.stdin()).toHaveLength(3);
    expect(h.replies(agent)).toEqual(['ok: hello']);
  });

  it('answers the Owner\'s second identical Message instead of marking it sent from the echo of a duplicate', async () => {
    const h = setup({ redeliverMs: 1200 }); // see the test above for why not shorter
    const agent = h.createAgent();
    const yes = '[solo] yes';
    h.say(agent, '[tool 300] [solo] first');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the step');
    h.say(agent, yes);
    // claude starts the turn for "yes" late, so it is written again and both copies are read, one turn each.
    await until(() => h.stdin().filter((e) => e.line?.includes('yes')).length === 2, 'yes written twice', 5000);
    await until(() => h.replies(agent).filter((r) => r.includes('yes')).length === 1, 'the first copy answered', 15_000);
    h.say(agent, yes);

    // The echo of the second copy of the first "yes" is read now. The Owner's second "yes" is not.
    await until(() => h.replies(agent).filter((r) => r.includes('yes')).length === 2, 'the second copy answered', 15_000);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'sent', 'pending']);

    await until(() => h.replies(agent).filter((r) => r.includes('yes')).length === 3, "the Owner's second yes answered", 15_000);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'sent', 'sent']);
  });

  it('goes Idle once when a queued Message\'s turn outlasts the wait for the wake', async () => {
    const h = setup({ redeliverMs: 2500 });
    const agent = h.createAgent();
    const statuses = watchStatuses(h, agent);
    h.say(agent, '[bg 600] launch a subagent');
    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to run');
    h.say(agent, '[tool 1200] [solo] work');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool' && m.body.name === 'Bash'), 'the step');
    h.say(agent, '[tool 1500] next');

    // The wake turn comes after "next", which runs for longer than the wait for the wake.
    await until(() => h.replies(agent).includes('background task finished') && h.replies(agent).some((r) => r.includes('next')) && h.status(agent) === 'idle', 'both turns and Idle', 20_000);

    expect(statuses).toEqual(['working', 'idle']);
  });

  it('does not lose the wake turn to a model change made during a queued Message\'s long turn', async () => {
    const h = setup({ redeliverMs: 2500 });
    const agent = h.createAgent();
    h.say(agent, '[bg 600] launch a subagent');
    await until(() => h.replies(agent).length === 1 && h.board.getAgent(agent.id)?.backgroundTasks === 1, 'the subagent to run');
    h.say(agent, '[tool 1200] [solo] work');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool' && m.body.name === 'Bash'), 'the step');
    h.say(agent, '[tool 3500] next');
    await until(() => homeMessages(h, agent).filter((m) => m.body.kind === 'tool' && m.body.name === 'Bash').length === 2, 'the next step', 10_000);
    const [{ pid }] = h.starts() as [LogEntry];

    h.board.setAgentChoice(agent.id, { model: 'new-model' });
    await until(() => !isAlive(pid), 'the recycle', 20_000);

    expect(h.replies(agent)).toContain('background task finished');
  });

  it('treats a crash during Stop\'s interrupt as Stop finishing, and sends the Message written after Stop', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[deaf] [tool 30000] a long step');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the step');
    const [{ pid }] = h.starts() as [LogEntry];

    h.engine.stop(agent.id);
    h.say(agent, 'after stop');
    await pause(200);
    process.kill(pid);
    await until(() => h.replies(agent).includes('ok: after stop') && h.status(agent) === 'idle', 'the Message after Stop answered');

    expect(notes(h, agent)).toEqual(['Stopped.']);
    expect(deliveryStates(h, agent)).toEqual(['sent', 'sent']);
    expect(h.starts()).toHaveLength(2);
  });

  it('does not restart for a model change that was changed back before the Idle moment', async () => {
    const h = setup();
    const agent = h.createAgent();
    h.say(agent, '[tool 800] work');
    await until(() => homeMessages(h, agent).some((m) => m.body.kind === 'tool'), 'the step');
    const [{ pid }] = h.starts() as [LogEntry];

    h.board.setAgentChoice(agent.id, { model: 'new-model' });
    await pause(100); // long enough for the runner to see the change
    h.board.setAgentChoice(agent.id, { model: null });
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'the turn to end');
    // A recycle would have asked for the process to be killed by now, and the next Message would start a second one.
    await pause(500);
    h.say(agent, 'again');
    await until(() => h.replies(agent).includes('ok: again') && h.status(agent) === 'idle', 'the next Message answered');

    expect(isAlive(pid)).toBe(true);
    expect(h.starts()).toHaveLength(1);
  });
});

describe('cleanClaudeEnv', () => {
  it('drops Claude Code, Anthropic and Electron-as-Node variables in any letter case and keeps the rest', () => {
    const cleaned = cleanClaudeEnv({
      PATH: '/bin',
      HOME: '/home/o',
      CLAUDE_CONFIG_DIR: '/owner',
      CLAUDECODE: '1',
      Claude_Code_Entrypoint: 'cli',
      ANTHROPIC_API_KEY: 'k',
      anthropic_base_url: 'u',
      ELECTRON_RUN_AS_NODE: '1',
    });
    expect(cleaned).toEqual({ PATH: '/bin', HOME: '/home/o', CLAUDE_CONFIG_DIR: '/owner' });
  });
});

describe('an Agent started in a Note', () => {
  it("reads the Note's earlier Messages as a transcript before the Owner's start Message", async () => {
    const h = setup();
    const guest = h.board.registerGuest('visitor');
    const note = h.board.createThread({ channelId: h.channel.id, author: { kind: 'owner' }, markdown: 'The login page is slow' });
    h.board.postMessage({ threadId: note.id, author: { kind: 'guest', guestId: guest.id }, body: { kind: 'text', markdown: 'I see it too' } });
    h.board.postMessage({ threadId: note.id, author: { kind: 'app' }, body: { kind: 'notice', text: 'A notice is not a Message' } });

    const { agent } = h.board.startAgentInNote({ threadId: note.id, markdown: '@janko look into it', folder: h.folder, model: null, effort: null });
    await until(() => h.replies(agent).length === 1, 'the answer to the start Message');

    expect(h.replies(agent)).toEqual([
      'ok: Earlier in this Thread:\nthe Owner: The login page is slow\nvisitor (a Guest): I see it too\n\n@janko look into it',
    ]);
    expect(deliveryStates(h, agent)).toEqual(['sent']);
  });

  it('gives a later Owner reply as written, with no transcript', async () => {
    const h = setup();
    const note = h.board.createThread({ channelId: h.channel.id, author: { kind: 'owner' }, markdown: 'An idea' });
    const { agent } = h.board.startAgentInNote({ threadId: note.id, markdown: '@janko go', folder: h.folder, model: null, effort: null });
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'the first answer');

    h.say(agent, 'and then?');
    await until(() => h.replies(agent).length === 2, 'the second answer');
    expect(h.replies(agent)[1]).toBe('ok: and then?');
  });
});

describe('a Fresh session', () => {
  it("drops the old process's output and sends the next Owner reply to the new Agent", async () => {
    const h = setup();
    const old = h.createAgent('ada');
    h.say(old, '[tool 1200] a long step');
    await until(() => homeMessages(h, old).some((m) => m.body.kind === 'tool'), 'the old Agent to be mid-turn');
    const [{ pid: oldPid }] = h.starts() as [LogEntry];

    // What POST /api/threads/:id/fresh-session does: stop the process through the engine, then replace the Agent.
    h.engine.end(old.id);
    const { agent } = h.board.startFreshSession(old.threadId);
    await until(() => !isAlive(oldPid), 'the old process to be gone');
    const messagesAtSwitch = h.board.listMessages(old.threadId).length;

    // The old step would have finished and replied by now.
    await pause(1500);
    const late = h.board.listMessages(old.threadId).slice(messagesAtSwitch);
    expect(late).toEqual([]);
    expect(h.replies(old)).toEqual([]);

    h.say(agent, 'are you there?');
    await until(() => h.replies(agent).length === 1, 'the new Agent to answer');
    expect(h.replies(agent)).toEqual(['ok: are you there?']);
    expect(h.starts()).toHaveLength(2);
    expect(h.starts()[1]?.pid).not.toBe(oldPid);
    expect(h.starts()[1]?.argv).not.toContain('--resume');
    expect(h.status(old)).toBe('ended');
    expect(h.board.getThread(old.threadId)).toMatchObject({ kind: 'agent', agentId: agent.id });
  });

  it('works after the Owner pressed End first, as the route ends an Agent that is already Ended', async () => {
    const h = setup();
    const old = await startAndAnswer(h, 'hello');

    h.engine.end(old.id);
    h.engine.end(old.id);
    const { agent } = h.board.startFreshSession(old.threadId);

    h.say(agent, 'back again');
    await until(() => h.replies(agent).length === 1, 'the new Agent to answer');
    expect(h.replies(agent)).toEqual(['ok: back again']);
    expect(h.status(old)).toBe('ended');
  });
});

describe('Your turn', () => {
  const yourTurnAt = (h: Harness, agent: Agent) => h.board.getThread(agent.threadId)?.yourTurnAt ?? null;

  it('is set when the Agent finishes a turn, and by nothing the Owner did to it', async () => {
    const h = setup({ idleTimeoutMs: 300 });
    const agent = h.createAgent();
    expect(yourTurnAt(h, agent)).toBeNull();
    h.say(agent, 'hello');
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'the first reply and Idle');
    expect(yourTurnAt(h, agent)).not.toBeNull();
  });

  it('is not set by the idle timeout, pause or End, which leave an Idle Agent as it was', async () => {
    const h = setup({ idleTimeoutMs: 300 });
    const agent = h.createAgent();
    h.say(agent, 'hello');
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'Idle');
    // The Owner opens the Thread, so anything that sets Your turn again would show.
    await pause(5);
    h.board.markSeen(agent.threadId);
    const seen = h.board.getThread(agent.threadId)?.ownerSeenAt;
    const [{ pid }] = h.starts() as [LogEntry];

    await until(() => !isAlive(pid), 'the idle timeout to stop the process');
    expect(await h.engine.pause()).toBe(true);
    h.engine.resume();
    h.engine.end(agent.id);
    await pause(300);
    expect(h.status(agent)).toBe('ended');
    expect(inboxItems([h.board.getThread(agent.threadId)!]).map((item) => item.kind)).toEqual([]);
    expect(h.board.getThread(agent.threadId)?.ownerSeenAt).toBe(seen);
  });

  it('is not set by End of a Working Agent, nor by a Fresh session\'s new Agent starting', async () => {
    const h = setup();
    const old = h.createAgent();
    h.say(old, '[tool 1200] a long step');
    await until(() => h.status(old) === 'working', 'the Agent to work');
    h.engine.end(old.id);
    const { agent } = h.board.startFreshSession(old.threadId);
    await until(() => h.status(old) === 'ended', 'End');
    expect(yourTurnAt(h, old)).toBeNull();

    h.say(agent, 'fresh start');
    await until(() => h.replies(agent).length === 1 && h.status(agent) === 'idle', 'the new Agent to answer');
    expect(yourTurnAt(h, old)).not.toBeNull();
  });
});

describe('running a Run card', () => {
  const brief = 'Build it from the grilling.\n\nDocs:\n- docs/a.md\n- docs/b.md';
  const command = `/pstack:poteto-mode ${brief}`;

  /** The text of each stdin message a process was given, by process id. */
  function written(h: Harness, pid: number): string[] {
    return h
      .stdin()
      .filter((entry) => entry.pid === pid)
      .map((entry) => (JSON.parse(entry.line ?? '{}') as { message?: { content?: string } }).message?.content ?? '');
  }

  it('with the Fresh session switch on, ends the old process and gives the new Agent the command and brief as its first line, once', async () => {
    const h = setup({ redeliverMs: 300 });
    const old = await startAndAnswer(h, 'let us grill');
    const [{ pid: oldPid }] = h.starts() as [LogEntry];
    const card = h.board.postRunCard({ agentId: old.id, command: '/pstack:poteto-mode', brief, freshSession: true });

    // What the route does: end the process through the engine, then write the Board in one step.
    h.engine.end(old.id);
    const { message } = h.board.runRunCard(card.id);
    const next = (h.board.getThread(old.threadId) as { agentId: Agent['id'] }).agentId;
    await until(() => h.board.getAgent(next)?.status === 'idle' && h.starts().length === 2, 'the new Agent to answer');
    await until(() => h.board.listDeliveries(next).every((d) => d.state === 'sent'), 'the Delivery to be marked sent');
    // Past the redeliver window: a multi-line echo that matched nothing would have been written again by now.
    await pause(900);

    expect(isAlive(oldPid)).toBe(false);
    const newPid = h.starts()[1]!.pid;
    expect(newPid).not.toBe(oldPid);
    expect(written(h, newPid)).toEqual([command]);
    expect(h.board.listDeliveries(next).map((d) => [d.messageId, d.state])).toEqual([[message.id, 'sent']]);
    expect(h.board.getAgent(old.id)?.status).toBe('ended');
    expect(written(h, oldPid)).toEqual(['let us grill']);
  });

  it('with the switch off, writes the command and brief to the process that is already going, once', async () => {
    const h = setup({ redeliverMs: 300 });
    const agent = await startAndAnswer(h, 'let us grill');
    const [{ pid }] = h.starts() as [LogEntry];
    const card = h.board.postRunCard({ agentId: agent.id, command: '/pstack:poteto-mode', brief, freshSession: false });

    const { message } = h.board.runRunCard(card.id);
    await until(() => h.replies(agent).length === 2 && h.status(agent) === 'idle', 'the second answer');
    await pause(900);

    expect(h.starts()).toHaveLength(1);
    expect(written(h, pid)).toEqual(['let us grill', command]);
    expect(h.replies(agent)[1]).toBe(`ok: ${command}`);
    expect(h.board.listDeliveries(agent.id).find((d) => d.messageId === message.id)?.state).toBe('sent');
    expect(isAlive(pid)).toBe(true);
  });

  it('marks a slash command whose arguments span several lines sent from its echo, with no re-send', async () => {
    const h = setup({ redeliverMs: 300 });
    const agent = h.createAgent();
    h.say(agent, '/pstack:poteto-mode first line\n\nsecond line\r\nthird <b> & "line"');
    await until(() => h.status(agent) === 'idle' && h.replies(agent).length === 1, 'the reply and Idle');
    await pause(900);

    expect(deliveryStates(h, agent)).toEqual(['sent']);
    expect(h.stdin()).toHaveLength(1);
  });
});
