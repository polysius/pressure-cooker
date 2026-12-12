// post_run_card: offered to Agents only, posts in the Agent's own Thread, and read_messages shows the card.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Board } from '../../src/core/board';
import type { Agent, Channel } from '../../src/core/model';
import { BoardApi } from '../../src/mcp/api-client';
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

function newAgent(title: string): Agent {
  const { agent, message } = board.createAgentThread({ channelId: channel.id, markdown: `@janko ${title}`, title, folder: 'C:\\code\\app', model: null, effort: null });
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

async function use(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { text: content.map((part) => part.text).join('\n'), isError: result.isError === true };
}

describe('post_run_card', () => {
  it('is offered to Agents and not to Guests', async () => {
    const agentTools = (await (await asAgent(newAgent('ada'))).listTools()).tools.map((tool) => tool.name);
    const guest = await BoardApi.registerGuest(server.url, 'visitor');
    const guestTools = (await (await connect({ kind: 'guest' }, new BoardApi(server.url, guest.id))).listTools()).tools.map((tool) => tool.name);

    expect(agentTools).toContain('post_run_card');
    expect(guestTools).not.toContain('post_run_card');
  });

  it("posts a waiting card in the Agent's own Thread, with a Fresh session unless told otherwise", async () => {
    const ada = newAgent('ada');
    const client = await asAgent(ada);

    const first = await use(client, 'post_run_card', { command: '/pstack:poteto-mode', brief: 'Build it. See docs/a.md' });
    const second = await use(client, 'post_run_card', { command: '/pstack:poteto-mode', brief: 'Build it. See docs/b.md', fresh_session: false });

    expect(first.isError).toBe(false);
    expect(second.isError).toBe(false);
    const cards = board.listMessages(ada.threadId).flatMap((m) => (m.body.kind === 'run-card' ? [m.body] : []));
    expect(cards).toMatchObject([
      { state: 'replaced', brief: 'Build it. See docs/a.md', freshSession: true },
      { state: 'waiting', brief: 'Build it. See docs/b.md', freshSession: false },
    ]);
  });

  it('answers with the reason when the card is refused', async () => {
    const client = await asAgent(newAgent('ada'));
    const refused = await use(client, 'post_run_card', { command: '/pstack:poteto-mode extra', brief: 'go' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('command');
  });

  it('read_messages shows a card as one line with its state, then the brief', async () => {
    const ada = newAgent('ada');
    const client = await asAgent(ada);
    await use(client, 'post_run_card', { command: '/pstack:poteto-mode', brief: 'Build it.\nSee docs/a.md' });

    const { text } = await use(client, 'read_messages', { thread_id: ada.threadId });

    expect(text).toContain('Run card (waiting): /pstack:poteto-mode, fresh session\nBuild it.\nSee docs/a.md');
  });
});
