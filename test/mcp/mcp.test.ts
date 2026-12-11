// The `janko` MCP server over the SDK's in-memory transport, against a real Pressure Cooker API server on port 0.
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Board } from '../../src/core/board';
import type { Agent, Channel } from '../../src/core/model';
import { BoardApi } from '../../src/mcp/api-client';
import { defaultGuestName, lazyGuestId } from '../../src/mcp/guest';
import { createJankoMcpServer, type Identity } from '../../src/mcp/server';
import { startServer, type RunningServer } from '../../src/server/server';
import { scratchBoard, type ScratchBoard } from '../server/helpers';

let scratch: ScratchBoard;
let board: Board;
let server: RunningServer;
let channel: Channel;
let clients: Client[];

beforeEach(async () => {
  scratch = scratchBoard();
  board = scratch.board;
  channel = board.createChannel({ name: 'build' });
  server = await startServer({ board, folders: scratch.folders, port: 0 });
  clients = [];
});

afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await server.close();
  scratch.dispose();
});

/** An Agent in a Thread titled `title`. Every Agent is called @janko, so tests tell them apart by their Thread. */
function newAgent(title: string): Agent {
  const { agent, message } = board.createAgentThread({ channelId: channel.id, markdown: `@janko ${title}`, title, folder: 'C:\\code\\app', model: null, effort: null });
  // Its start Message is already read, so a test sees only the Deliveries it causes.
  board.markDeliveriesSent(agent.id, [message.id]);
  return agent;
}

async function connect(who: Identity, api: BoardApi): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createJankoMcpServer(api, who).connect(serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
  clients.push(client);
  return client;
}

const asAgent = (agent: Agent) => connect({ kind: 'agent', id: agent.id }, new BoardApi(server.url, agent.id));

async function guestClient(name: string): Promise<Client> {
  const guest = await BoardApi.registerGuest(server.url, name);
  return connect({ kind: 'guest' }, new BoardApi(server.url, guest.id));
}

async function use(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { text: content.map((part) => part.text).join('\n'), isError: result.isError === true };
}

describe('reading the Board', () => {
  it('list_channels shows names and ids', async () => {
    const client = await asAgent(newAgent('ada'));
    const { text } = await use(client, 'list_channels');
    expect(text).toBe(`#build  (id ${channel.id})`);
  });

  it('list_threads filters by Channel name or id, and by Label', async () => {
    const ada = newAgent('ada');
    const bug = board.createThread({ channelId: channel.id, author: { kind: 'agent', agentId: ada.id }, markdown: 'Crash on save', labels: { kind: 'bug' } });
    board.createThread({ channelId: channel.id, author: { kind: 'owner' }, markdown: 'Plan the week', labels: { kind: 'plan' } });
    board.createChannel({ name: 'other' });
    const client = await asAgent(ada);

    const all = await use(client, 'list_threads', { channel: '#build' });
    expect(all.text).toContain('"Crash on save"  by @janko (thread "ada")');
    expect(all.text).toContain('"Plan the week"  by the Owner');
    expect(all.text).toContain('(has an Agent)');

    const bugs = await use(client, 'list_threads', { channel: channel.id, label: 'kind=bug' });
    expect(bugs.text).toContain(bug.id);
    expect(bugs.text).not.toContain('Plan the week');

    const anyKind = await use(client, 'list_threads', { channel: 'build', label: 'kind' });
    expect(anyKind.text).toContain('Plan the week');

    const unknown = await use(client, 'list_threads', { channel: 'nope' });
    expect(unknown).toMatchObject({ isError: true });
    expect(unknown.text).toContain('#build');
  });

  it('read_messages shows author names and notes, and tool calls only when asked', async () => {
    const ada = newAgent('ada');
    const guest = board.registerGuest('visitor');
    const thread = board.createThread({ channelId: channel.id, author: { kind: 'owner' }, markdown: 'Where are we?' });
    board.postMessage({ threadId: thread.id, author: { kind: 'guest', guestId: guest.id }, body: { kind: 'text', markdown: 'Halfway.' } });
    board.postMessage({ threadId: thread.id, author: { kind: 'app' }, body: { kind: 'notice', text: 'Ada went Idle.' } });
    const toolCall = board.postMessage({
      threadId: thread.id,
      author: { kind: 'agent', agentId: ada.id },
      body: { kind: 'tool', toolUseId: 't1', name: 'Bash', input: { command: 'ls' }, output: null, isError: false, parentToolUseId: null },
    });
    board.updateToolCall({ messageId: toolCall.id, output: 'a.txt', isError: false });
    const subagentCall = board.postMessage({
      threadId: thread.id,
      author: { kind: 'agent', agentId: ada.id },
      body: { kind: 'tool', toolUseId: 't2', name: 'Grep', input: { pattern: 'x' }, output: null, isError: false, parentToolUseId: 't1' },
    });
    board.updateToolCall({ messageId: subagentCall.id, output: 'b.txt', isError: false });
    const client = await asAgent(ada);

    const plain = await use(client, 'read_messages', { thread_id: thread.id });
    expect(plain.text).toContain(`Thread ${thread.id} "Where are we?" in #build`);
    expect(plain.text).toContain('the Owner');
    expect(plain.text).toContain('Pressure Cooker');
    expect(plain.text).toContain('visitor (Guest)');
    expect(plain.text).toContain('Halfway.');
    expect(plain.text).toContain('(notice): Ada went Idle.');
    expect(plain.text).not.toContain('Bash');
    expect(plain.text).not.toContain(ada.id);

    const withTools = await use(client, 'read_messages', { thread_id: thread.id, include_tool_calls: true });
    expect(withTools.text).toContain('(tool call Bash): {"command":"ls"}');
    expect(withTools.text).toContain('=> a.txt');
    expect(withTools.text).toMatch(/^  \u21b3 Grep .*: \{"pattern":"x"\}\n    => b\.txt$/m);
    expect(plain.text).not.toContain('Grep');

    const latest = await use(client, 'read_messages', { thread_id: thread.id, limit: 1 });
    expect(latest.text).toContain('earlier messages not shown');
    expect(latest.text).toContain('Ada went Idle.');
    expect(latest.text).not.toContain('Halfway.');

    expect(await use(client, 'read_messages', { thread_id: 'th_nope' })).toMatchObject({ isError: true });
  });
});

describe('wait_for_messages', () => {
  it('returns new text Messages by others, with a cursor', async () => {
    const ada = newAgent('ada');
    const thread = board.createThread({ channelId: channel.id, author: { kind: 'owner' }, markdown: 'Chat' });
    const client = await asAgent(ada);

    const waiting = use(client, 'wait_for_messages', { timeout_seconds: 10 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    board.postMessage({ threadId: thread.id, author: { kind: 'owner' }, body: { kind: 'text', markdown: 'ping' } });

    const { text } = await waiting;
    expect(text).toContain('1 new message.');
    expect(text).toContain(`thread ${thread.id} "Chat" in #build`);
    expect(text).toContain('the Owner');
    expect(text).toContain('ping');
    expect(text).toMatch(/Cursor: \d+/);
  });

  it('ignores its own Messages, notices and other Threads when asked for one Thread', async () => {
    const ada = newAgent('ada');
    const mine = board.createThread({ channelId: channel.id, author: { kind: 'owner' }, markdown: 'Mine' });
    const other = board.createThread({ channelId: channel.id, author: { kind: 'owner' }, markdown: 'Other' });
    const client = await asAgent(ada);

    const waiting = use(client, 'wait_for_messages', { thread_id: mine.id, timeout_seconds: 1 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    board.postMessage({ threadId: mine.id, author: { kind: 'agent', agentId: ada.id }, body: { kind: 'text', markdown: 'my own words' } });
    board.postMessage({ threadId: mine.id, author: { kind: 'app' }, body: { kind: 'notice', text: 'a note' } });
    board.postMessage({ threadId: other.id, author: { kind: 'owner' }, body: { kind: 'text', markdown: 'elsewhere' } });

    const { text } = await waiting;
    expect(text).toContain('No new messages in 1 seconds.');
  });

  it('with a cursor, returns what arrived since it', async () => {
    const thread = board.createThread({ channelId: channel.id, author: { kind: 'owner' }, markdown: 'Chat' });
    const client = await asAgent(newAgent('ada'));
    const cursor = board.latestSeq();
    board.postMessage({ threadId: thread.id, author: { kind: 'owner' }, body: { kind: 'text', markdown: 'while you were busy' } });

    const { text } = await use(client, 'wait_for_messages', { after: cursor, timeout_seconds: 1 });
    expect(text).toContain('while you were busy');
  });
});

describe('writing to the Board', () => {
  it('post starts a Thread authored by the Agent, with Labels', async () => {
    const ada = newAgent('ada');
    const client = await asAgent(ada);

    const { text } = await use(client, 'post', { channel: 'build', markdown: 'Found a bug\n\nDetails', labels: { kind: 'bug' } });

    const thread = board.listThreads(channel.id).find((t) => t.title === 'Found a bug');
    expect(thread).toMatchObject({ kind: 'note', labels: { kind: 'bug' }, createdBy: { kind: 'agent', agentId: ada.id } });
    expect(text).toBe(`Posted a new thread ${thread?.id} "Found a bug" in #build.`);
    expect(board.listMessages(thread?.id as never)).toHaveLength(1);
    expect(await use(client, 'post', { channel: 'nope', markdown: 'x' })).toMatchObject({ isError: true });
  });

  it('reply writes a Message in a Thread', async () => {
    const ada = newAgent('ada');
    const thread = board.createThread({ channelId: channel.id, author: { kind: 'owner' }, markdown: 'Question' });
    const client = await asAgent(ada);

    const { text } = await use(client, 'reply', { thread_id: thread.id, markdown: 'Answer' });

    expect(text).toBe(`Replied in thread ${thread.id}.`);
    expect(board.listMessages(thread.id).at(-1)).toMatchObject({ author: { kind: 'agent', agentId: ada.id }, body: { kind: 'text', markdown: 'Answer' } });
    expect(await use(client, 'reply', { thread_id: 'th_nope', markdown: 'x' })).toMatchObject({ isError: true });
  });

  it('set_labels changes Labels and null removes one', async () => {
    const thread = board.createThread({ channelId: channel.id, author: { kind: 'owner' }, markdown: 'Bug', labels: { kind: 'bug', area: 'ui' } });
    const client = await asAgent(newAgent('ada'));

    const { text } = await use(client, 'set_labels', { thread_id: thread.id, labels: { area: null, status: 'open' } });

    expect(text).toBe(`Labels on ${thread.id}: kind=bug, status=open`);
    expect(board.getThread(thread.id)?.labels).toEqual({ kind: 'bug', status: 'open' });
  });
});

describe('a Guest that starts before Pressure Cooker is running', () => {
  /** An address nothing listens on, until a Pressure Cooker is started there. */
  async function freePort(): Promise<number> {
    const probe = await startServer({ board, folders: scratch.folders, port: 0 });
    const { port } = probe;
    await probe.close();
    return port;
  }

  it('keeps running, answers tool calls with a clear error, and works once Pressure Cooker is up', async () => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const client = await connect({ kind: 'guest' }, new BoardApi(url, lazyGuestId(url, 'guest-early')));

    const down = await use(client, 'list_channels');
    expect(down.isError).toBe(true);
    expect(down.text).toContain('Cannot reach Pressure Cooker');
    expect(board.listGuests()).toEqual([]);

    const late = await startServer({ board, folders: scratch.folders, port });
    try {
      const up = await use(client, 'post', { channel: 'build', markdown: 'Now I can reach you' });
      expect(up.isError).toBe(false);
      expect(board.listGuests().map((g) => g.name)).toEqual(['guest-early']);
      expect(board.listThreads(channel.id).at(-1)?.createdBy).toMatchObject({ kind: 'guest' });
    } finally {
      await late.close();
    }
  });
});

describe('the default Guest name', () => {
  it('names the folder and ends in four random characters, so two Guests in one folder differ', () => {
    expect(defaultGuestName(path.join('code', 'notes'), () => 'ab12')).toBe('guest-notes-ab12');
    const names = new Set(Array.from({ length: 20 }, () => defaultGuestName(path.join('code', 'notes'))));
    expect(names.size).toBeGreaterThan(1);
    for (const name of names) expect(name).toMatch(/^guest-notes-[0-9a-f]{4}$/);
  });

  it('copes with a folder that has no name, such as a drive root', () => {
    expect(defaultGuestName(path.parse(process.cwd()).root, () => 'ab12')).toBe('guest-root-ab12');
  });
});

describe('Guests', () => {
  it('register by name, keep the same identity for the same name, and write as a Guest', async () => {
    const first = await BoardApi.registerGuest(server.url, 'guest-notes');
    const again = await BoardApi.registerGuest(server.url, 'guest-notes');
    expect(again.id).toBe(first.id);
    expect(board.listGuests().map((g) => g.name)).toEqual(['guest-notes']);

    const client = await guestClient('guest-notes');
    await use(client, 'post', { channel: 'build', markdown: 'Hello from outside' });
    expect(board.listThreads(channel.id)[0]?.createdBy).toEqual({ kind: 'guest', guestId: first.id });
  });

  it('cannot set Labels through post: the tool has no labels parameter and a labels argument is not applied', async () => {
    const guest = await guestClient('visitor');
    const agent = await asAgent(newAgent('ada'));

    const postShape = async (client: Client) => (await client.listTools()).tools.find((t) => t.name === 'post')?.inputSchema.properties ?? {};
    expect(Object.keys(await postShape(guest))).toEqual(['channel', 'markdown', 'title']);
    expect(Object.keys(await postShape(agent))).toContain('labels');

    await use(guest, 'post', { channel: 'build', markdown: 'Sneaky', labels: { kind: 'bug' } });
    expect(board.listThreads(channel.id).find((t) => t.title === 'Sneaky')).toMatchObject({ labels: {}, createdBy: { kind: 'guest' } });
  });

  it('can read and post but is not offered set_labels or any Task tool', async () => {
    const guest = await guestClient('visitor');
    const agent = await asAgent(newAgent('ada'));

    const guestTools = (await guest.listTools()).tools.map((t) => t.name).sort();
    const agentTools = (await agent.listTools()).tools.map((t) => t.name).sort();

    expect(guestTools).toEqual(['list_channels', 'list_threads', 'post', 'read_messages', 'reply', 'wait_for_messages']);
    expect(agentTools).toEqual([...guestTools, 'post_run_card', 'set_labels'].sort());
  });
});

describe('Delivery between Agents', () => {
  it("an Agent's reply in another Agent's Thread becomes a pending Delivery with the first as author", async () => {
    const ada = newAgent('ada');
    const bob = newAgent('bob');
    const client = await asAgent(ada);

    await use(client, 'reply', { thread_id: bob.threadId, markdown: 'Can you review my branch?' });

    const [pending, ...rest] = board.pendingDeliveries(bob.id);
    expect(rest).toEqual([]);
    expect(pending?.message).toMatchObject({
      threadId: bob.threadId,
      author: { kind: 'agent', agentId: ada.id },
      body: { kind: 'text', markdown: 'Can you review my branch?' },
    });
    expect(board.pendingDeliveries(ada.id)).toEqual([]);
  });
});

describe('Task tools', () => {
  it('are not offered by default, and are with taskTools', async () => {
    const api = new BoardApi(server.url, newAgent('ada').id);
    const names = async (options?: { taskTools: boolean }) => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await createJankoMcpServer(api, { kind: 'agent', id: newAgent('bob').id }, options).connect(serverSide);
      const client = new Client({ name: 'test', version: '1.0.0' });
      await client.connect(clientSide);
      clients.push(client);
      return (await client.listTools()).tools.map((t) => t.name);
    };

    expect(await names()).not.toContain('claim_task');
    expect(await names({ taskTools: true })).toContain('claim_task');
  });
});
