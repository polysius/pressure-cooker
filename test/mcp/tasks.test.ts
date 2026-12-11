// The Task tools of the `janko` MCP server, over the SDK's in-memory transport against a real API server.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Board } from '../../src/core/board';
import type { Agent, Channel } from '../../src/core/model';
import { BoardApi } from '../../src/mcp/api-client';
import { createJankoMcpServer, type Identity } from '../../src/mcp/server';
import { startServer, type RunningServer } from '../../src/server/server';
import { newAgent as newThreadAgent } from '../core/helpers';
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

const newAgent = (name: string): Agent => newThreadAgent(board, channel.id, name);

async function connect(who: Identity, api: BoardApi): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  // The Task tools are off by default since 1.2.0. These tests keep that code working for the later PR automation.
  await createJankoMcpServer(api, who, { taskTools: true }).connect(serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
  clients.push(client);
  return client;
}

const asAgent = (agent: Agent) => connect({ kind: 'agent', id: agent.id }, new BoardApi(server.url, agent.id));

async function use(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { text: content.map((part) => part.text).join('\n'), isError: result.isError === true };
}

const ownerTask = (title: string, extra: Record<string, unknown> = {}) =>
  board.createTask({ channelId: channel.id, author: { kind: 'owner' }, title, markdown: `Please ${title}`, ...extra });

const taskTools = ['create_tasks', 'list_tasks', 'claim_task', 'complete_task', 'fail_task', 'block_task', 'release_task'];

describe('who gets the Task tools', () => {
  it('offers every one to an Agent, each with a description', async () => {
    const client = await asAgent(newAgent('ada'));
    const { tools } = await client.listTools();
    for (const name of taskTools) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool?.description?.length ?? 0, name).toBeGreaterThan(20);
    }
  });

  it('offers none to a Guest', async () => {
    const guest = await BoardApi.registerGuest(server.url, 'visitor');
    const client = await connect({ kind: 'guest' }, new BoardApi(server.url, guest.id));
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const name of taskTools) expect(names).not.toContain(name);
  });
});

describe('create_tasks', () => {
  it('creates a batch with keys and Dependencies, and shows each Task with its state', async () => {
    const ada = newAgent('ada');
    const client = await asAgent(ada);
    const { text, isError } = await use(client, 'create_tasks', {
      channel: 'build',
      tasks: [
        { key: 'ship', title: 'Ship', depends_on: ['test'], assignee: 'ada' },
        { key: 'test', title: 'Test', markdown: 'Run the suite', labels: { kind: 'qa' } },
      ],
    });

    expect(isError).toBe(false);
    // A batch is created Dependencies first.
    const [test, ship] = board.listTasks();
    expect(ship?.task).toMatchObject({ status: { state: 'waiting' }, assignee: ada.id });
    expect(test?.task.status).toEqual({ state: 'ready' });
    expect(text).toContain('Created 2 Tasks in #build:');
    expect(text).toContain(`ship: ${ship?.id}  [Waiting for its Dependencies]  "Ship"`);
    expect(text).toContain(`depends on: ${test?.id} (Ready)`);
    expect(text).toContain('assignee: ada');
    expect(text).toContain('kind=qa');
    expect(board.listMessages(test?.id as never).map((m) => m.author)).toEqual([{ kind: 'agent', agentId: ada.id }]);
  });

  it('says why it refused a cycle', async () => {
    const client = await asAgent(newAgent('ada'));
    const { text, isError } = await use(client, 'create_tasks', {
      channel: 'build',
      tasks: [{ key: 'a', title: 'A', depends_on: ['b'] }, { key: 'b', title: 'B', depends_on: ['a'] }],
    });
    expect(isError).toBe(true);
    expect(text).toContain('Dependencies form a cycle: a -> b -> a');
  });
});

describe('list_tasks', () => {
  it('lists Tasks and filters by state and Label', async () => {
    const client = await asAgent(newAgent('ada'));
    const a = ownerTask('A', { labels: { kind: 'bug' } });
    ownerTask('B');
    board.completeTask(a.id, { kind: 'owner' });

    const all = await use(client, 'list_tasks', { channel: 'build' });
    expect(all.text).toContain('2 Tasks, oldest first:');
    expect(all.text).toContain(`${a.id}  [Completed]  "A"  labels: kind=bug`);

    expect((await use(client, 'list_tasks', { state: 'ready' })).text).toContain('"B"');
    expect((await use(client, 'list_tasks', { state: 'ready' })).text).not.toContain('"A"');
    expect((await use(client, 'list_tasks', { label: 'kind=bug' })).text).not.toContain('"B"');
    expect((await use(client, 'list_tasks', { state: 'failed' })).text).toBe('No matching Tasks.');
  });
});

describe('claim_task and settling', () => {
  it('claims by id and returns the Task thread so the Agent can read what it asks', async () => {
    const ada = newAgent('ada');
    const a = ownerTask('write the parser');
    const client = await asAgent(ada);

    const { text } = await use(client, 'claim_task', { task_id: a.id });

    expect(text).toContain(`You claimed ${a.id}  [Claimed by ada]  "write the parser"`);
    expect(text).toContain('Please write the parser');
    expect(board.getThread(a.id)).toMatchObject({ task: { status: { state: 'claimed', claimedBy: ada.id } } });
  });

  it("refuses a Task someone else holds, in the Board's words", async () => {
    const [ada, bob] = [newAgent('ada'), newAgent('bob')];
    const a = ownerTask('A');
    board.claimTask(a.id, { kind: 'agent', agentId: bob.id });
    const { text, isError } = await use(await asAgent(ada), 'claim_task', { task_id: a.id });
    expect(isError).toBe(true);
    expect(text).toBe('This Task is Claimed by bob.');
  });

  it('takes the next Ready Task with matching Labels, or says none matched', async () => {
    const client = await asAgent(newAgent('ada'));
    ownerTask('plain');
    const bug = ownerTask('bug', { labels: { kind: 'bug' } });

    expect((await use(client, 'claim_task', { labels: { kind: 'chore' } })).text).toBe('No Ready Task matched.');
    expect((await use(client, 'claim_task', { labels: { kind: 'bug' } })).text).toContain(`You claimed ${bug.id}`);
  });

  it('waits for a Task to become Ready when given wait_seconds', async () => {
    const client = await asAgent(newAgent('ada'));
    const waiting = use(client, 'claim_task', { wait_seconds: 20 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    ownerTask('arrives later');
    const { text } = await waiting;
    expect(text).toContain('You claimed');
    expect(text).toContain('"arrives later"');
  });

  it('completes, fails, blocks and releases a Task the Agent holds', async () => {
    const ada = newAgent('ada');
    const client = await asAgent(ada);
    const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((title) => ownerTask(title));
    for (const task of [a, b, c, d]) board.claimTask(task!.id, { kind: 'agent', agentId: ada.id });

    expect((await use(client, 'complete_task', { task_id: a!.id })).text).toBe(`Completed: ${a!.id}  [Completed]  "A"`);
    expect((await use(client, 'fail_task', { task_id: b!.id, reason: 'tests will not pass' })).text).toBe(
      `Failed: ${b!.id}  [Failed: tests will not pass]  "B"`,
    );
    expect((await use(client, 'block_task', { task_id: c!.id, reason: 'need the API key' })).text).toBe(
      `Blocked: ${c!.id}  [Blocked by ada: need the API key]  "C"`,
    );
    expect((await use(client, 'release_task', { task_id: d!.id })).text).toBe(`Released: ${d!.id}  [Ready]  "D"`);
  });

  it("refuses another Agent's Task with the Board's reason", async () => {
    const [ada, bob] = [newAgent('ada'), newAgent('bob')];
    const a = ownerTask('A');
    board.claimTask(a.id, { kind: 'agent', agentId: ada.id });
    const { text, isError } = await use(await asAgent(bob), 'complete_task', { task_id: a.id });
    expect(isError).toBe(true);
    expect(text).toBe('Only ada, who holds the Claim, can complete this Task.');
  });
});
