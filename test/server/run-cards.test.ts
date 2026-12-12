// The Run card routes (ADR 0007), with the Agent engine replaced by a recorder.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Board } from '../../src/core/board';
import type { AgentId, Channel, Message } from '../../src/core/model';
import { startServer, type RunningServer } from '../../src/server/server';
import { scratchBoard, type ScratchBoard } from './helpers';

let scratch: ScratchBoard;
let server: RunningServer;
let channel: Channel;
let board: Board;
let calls: string[];

beforeEach(async () => {
  scratch = scratchBoard();
  board = scratch.board;
  channel = board.createChannel({ name: 'build' });
  scratch.folders.ensureChannelFolder(channel);
  calls = [];
  server = await startServer({
    board,
    folders: scratch.folders,
    port: 0,
    agents: {
      stop: (id: AgentId) => calls.push(`stop ${id}`),
      end: (id: AgentId) => calls.push(`end ${id}`),
      pause: async () => true,
      resume: () => {},
    },
  });
});

afterEach(async () => {
  await server.close();
  scratch.dispose();
});

async function call(method: string, route: string, body?: unknown, as?: string) {
  const response = await fetch(server.url + route, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(as ? { 'X-Janko-As': as } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as any };
}

async function agentThread() {
  return (await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko grill me' })).json.thread;
}

/** A waiting card posted by the Thread's Agent, as the MCP tool posts it. */
async function waitingCard(thread: { id: string; agentId: string }, extra: Record<string, unknown> = {}): Promise<Message> {
  const { status, json } = await call(
    'POST',
    `/api/threads/${thread.id}/run-cards`,
    { command: '/pstack:poteto-mode', brief: 'Build it.\nSee docs/a.md', ...extra },
    thread.agentId,
  );
  expect(status).toBe(201);
  return json;
}

const cardState = (id: string) => (board.getMessage(id as Message['id'])?.body as { state: string }).state;
const texts = (threadId: string) =>
  board.listMessages(threadId as never).flatMap((m) => (m.body.kind === 'text' ? [`${m.author.kind}: ${m.body.markdown}`] : []));

describe('POST /api/threads/:id/run-cards', () => {
  it("posts a waiting card, with the Fresh session switch on by default, as the Thread's Agent", async () => {
    const thread = await agentThread();
    const card = await waitingCard(thread);
    expect(card.author).toEqual({ kind: 'agent', agentId: thread.agentId });
    expect(card.body).toEqual({
      kind: 'run-card',
      command: '/pstack:poteto-mode',
      brief: 'Build it.\nSee docs/a.md',
      freshSession: true,
      state: 'waiting',
      ranMessageId: null,
    });
  });

  it('refuses the Owner, a Guest and another Thread’s Agent', async () => {
    const thread = await agentThread();
    const other = await agentThread();
    const guest = (await call('POST', '/api/guests', { name: 'g' })).json;
    const body = { command: '/pstack:poteto-mode', brief: 'go' };
    const route = `/api/threads/${thread.id}/run-cards`;

    expect((await call('POST', route, body)).status).toBe(403);
    expect((await call('POST', route, body, guest.id)).status).toBe(403);
    expect((await call('POST', route, body, other.agentId)).status).toBe(403);
    expect(board.waitingRunCard(thread.id)).toBeNull();
  });

  it('refuses an Agent that a Fresh session has replaced', async () => {
    const thread = await agentThread();
    await call('POST', `/api/threads/${thread.id}/fresh-session`);
    const refused = await call('POST', `/api/threads/${thread.id}/run-cards`, { command: '/x', brief: 'go' }, thread.agentId);
    expect(refused.status).toBe(403);
  });

  it('answers 400 for a command with arguments or a blank brief', async () => {
    const thread = await agentThread();
    const route = `/api/threads/${thread.id}/run-cards`;
    expect((await call('POST', route, { command: '/x go', brief: 'go' }, thread.agentId)).status).toBe(400);
    expect((await call('POST', route, { command: 'x', brief: 'go' }, thread.agentId)).status).toBe(400);
    expect((await call('POST', route, { command: '/x', brief: '  ' }, thread.agentId)).status).toBe(400);
  });

  it.each(['/a\u200Bb', '/\u200Bab', '/a\u202Eb', '/a\u200Eb', '//a', '/a b', '/pstack:poteto-mode extra', '/a/b', '/-a', '/'])(
    'answers 400 for the command %j',
    async (command) => {
      const thread = await agentThread();
      expect((await call('POST', `/api/threads/${thread.id}/run-cards`, { command, brief: 'go' }, thread.agentId)).status).toBe(400);
    },
  );

  it.each(['/pstack:poteto-mode', '/grill-with-docs', '/a_b.c'])('accepts the command %j', async (command) => {
    const thread = await agentThread();
    expect((await call('POST', `/api/threads/${thread.id}/run-cards`, { command, brief: 'go' }, thread.agentId)).status).toBe(201);
  });

  it('replaces the card that is still waiting', async () => {
    const thread = await agentThread();
    const first = await waitingCard(thread);
    const second = await waitingCard(thread);
    expect(cardState(first.id)).toBe('replaced');
    expect(cardState(second.id)).toBe('waiting');
  });
});

describe('running a card', () => {
  it('ends the current Agent, starts a Fresh session and posts the command with the brief, answering with that Message', async () => {
    const thread = await agentThread();
    const card = await waitingCard(thread);

    const { status, json } = await call('POST', `/api/messages/${card.id}/run-card/run`, { brief: 'Edited brief', freshSession: true });

    expect(status).toBe(200);
    expect(json).toMatchObject({ author: { kind: 'owner' }, body: { kind: 'text', markdown: '/pstack:poteto-mode Edited brief' } });
    expect(calls).toEqual([`end ${thread.agentId}`]);
    const newAgentId = board.getThread(thread.id)!.kind === 'agent' ? (board.getThread(thread.id) as { agentId: string }).agentId : '';
    expect(newAgentId).not.toBe(thread.agentId);
    expect(board.pendingDeliveries(newAgentId as AgentId).map((d) => d.message.id)).toEqual([json.id]);
    expect(board.getMessage(card.id)?.body).toMatchObject({ state: 'ran', brief: 'Edited brief', ranMessageId: json.id });
  });

  it('sends the same card to the current Agent when the switch is off, and does not end it', async () => {
    const thread = await agentThread();
    board.setAgentStatus(thread.agentId, 'idle');
    const card = await waitingCard(thread, { freshSession: false });

    const { status, json } = await call('POST', `/api/messages/${card.id}/run-card/run`);

    expect(status).toBe(200);
    expect(calls).toEqual([]);
    expect((board.getThread(thread.id) as { agentId: string }).agentId).toBe(thread.agentId);
    expect(board.pendingDeliveries(thread.agentId as AgentId).map((d) => d.message.id)).toContain(json.id);
  });

  it('runs the same card twice with the switch on: the second answers 409 and the new Agent is not ended', async () => {
    const thread = await agentThread();
    const card = await waitingCard(thread);

    expect((await call('POST', `/api/messages/${card.id}/run-card/run`, { brief: 'x', freshSession: true })).status).toBe(200);
    const second = await call('POST', `/api/messages/${card.id}/run-card/run`, { brief: 'x', freshSession: true });

    expect(second.status).toBe(409);
    expect(calls).toEqual([`end ${thread.agentId}`]);
    const current = (board.getThread(thread.id) as { agentId: string }).agentId;
    expect(board.getAgent(current as AgentId)?.status).not.toBe('ended');
  });

  it('answers 409 with the switch off while the Agent is Working, for the button and for yes', async () => {
    const thread = await agentThread();
    board.setAgentStatus(thread.agentId, 'working');
    const card = await waitingCard(thread, { freshSession: false });
    const wait = { error: 'Wait until @janko is Idle, then run the card.' };

    expect(await call('POST', `/api/messages/${card.id}/run-card/run`)).toMatchObject({ status: 409, json: wait });
    expect(await call('POST', `/api/threads/${thread.id}/messages`, { markdown: 'yes', runCardId: card.id })).toMatchObject({ status: 409, json: wait });
    expect(cardState(card.id)).toBe('waiting');
    expect(texts(thread.id)).toEqual(['owner: @janko grill me']);

    board.setAgentStatus(thread.agentId, 'idle');
    expect((await call('POST', `/api/messages/${card.id}/run-card/run`)).status).toBe(200);
  });

  it('lets a Fresh session run while the Agent is Working', async () => {
    const thread = await agentThread();
    board.setAgentStatus(thread.agentId, 'working');
    const card = await waitingCard(thread);
    expect((await call('POST', `/api/messages/${card.id}/run-card/run`)).status).toBe(200);
  });

  it('refuses a blank edited brief without ending the Agent', async () => {
    const thread = await agentThread();
    const card = await waitingCard(thread);
    expect((await call('POST', `/api/messages/${card.id}/run-card/run`, { brief: ' ' })).status).toBe(400);
    expect(calls).toEqual([]);
    expect(cardState(card.id)).toBe('waiting');
  });

  it('is for the Owner only', async () => {
    const thread = await agentThread();
    const card = await waitingCard(thread);
    const guest = (await call('POST', '/api/guests', { name: 'g' })).json;
    for (const as of [guest.id, thread.agentId]) {
      expect((await call('POST', `/api/messages/${card.id}/run-card/run`, undefined, as)).status).toBe(403);
      expect((await call('PATCH', `/api/messages/${card.id}/run-card`, { brief: 'x' }, as)).status).toBe(403);
      expect((await call('POST', `/api/messages/${card.id}/run-card/dismiss`, undefined, as)).status).toBe(403);
    }
    expect(cardState(card.id)).toBe('waiting');
    expect(calls).toEqual([]);
  });

  it('answers 404 for an unknown Message and 400 for one that is not a card', async () => {
    const thread = await agentThread();
    const text = board.listMessages(thread.id)[0]!;
    expect((await call('POST', '/api/messages/msg_nope/run-card/run')).status).toBe(404);
    expect((await call('POST', `/api/messages/${text.id}/run-card/run`)).status).toBe(400);
  });
});

describe('editing and dismissing a card', () => {
  it('edits while waiting and refuses once it is not', async () => {
    const thread = await agentThread();
    const card = await waitingCard(thread);
    const edited = await call('PATCH', `/api/messages/${card.id}/run-card`, { brief: 'New brief', freshSession: false });
    expect(edited).toMatchObject({ status: 200, json: { body: { brief: 'New brief', freshSession: false, state: 'waiting' } } });

    expect((await call('POST', `/api/messages/${card.id}/run-card/dismiss`)).status).toBe(200);
    expect(cardState(card.id)).toBe('dismissed');
    expect((await call('PATCH', `/api/messages/${card.id}/run-card`, { brief: 'x' })).status).toBe(409);
    expect((await call('POST', `/api/messages/${card.id}/run-card/dismiss`)).status).toBe(409);
    expect((await call('POST', `/api/messages/${card.id}/run-card/run`)).status).toBe(409);
  });

  it('refuses a blank brief', async () => {
    const thread = await agentThread();
    const card = await waitingCard(thread);
    expect((await call('PATCH', `/api/messages/${card.id}/run-card`, { brief: '' })).status).toBe(400);
  });
});

describe('the reply yes', () => {
  it.each(['yes', 'Run', ' YES. ', 'run!'])('runs the waiting card with its stored values for %j, and posts only the card’s Message', async (reply) => {
    const thread = await agentThread();
    const card = await waitingCard(thread);
    await call('PATCH', `/api/messages/${card.id}/run-card`, { brief: 'Saved edit' });

    const { status, json } = await call('POST', `/api/threads/${thread.id}/messages`, { markdown: reply, runCardId: card.id });

    expect(status).toBe(201);
    expect(json.body).toEqual({ kind: 'text', markdown: '/pstack:poteto-mode Saved edit' });
    expect(texts(thread.id)).toEqual(['owner: @janko grill me', 'owner: /pstack:poteto-mode Saved edit']);
    expect(cardState(card.id)).toBe('ran');
    expect(calls).toEqual([`end ${thread.agentId}`]);
  });

  it('delivers "yes, but use sonnet" to the Agent and leaves the card waiting', async () => {
    const thread = await agentThread();
    const card = await waitingCard(thread);

    const { status, json } = await call('POST', `/api/threads/${thread.id}/messages`, { markdown: 'yes, but use sonnet' });

    expect(status).toBe(201);
    expect(json.body).toEqual({ kind: 'text', markdown: 'yes, but use sonnet' });
    expect(board.pendingDeliveries(thread.agentId as AgentId).map((d) => d.message.id)).toContain(json.id);
    expect(cardState(card.id)).toBe('waiting');
    expect(calls).toEqual([]);
  });

  it('is an ordinary reply when no card is waiting, or when the writer is not the Owner', async () => {
    const thread = await agentThread();
    const plain = await call('POST', `/api/threads/${thread.id}/messages`, { markdown: 'yes' });
    expect(plain.json.body).toEqual({ kind: 'text', markdown: 'yes' });

    const card = await waitingCard(thread);
    const guest = (await call('POST', '/api/guests', { name: 'g' })).json;
    const fromGuest = await call('POST', `/api/threads/${thread.id}/messages`, { markdown: 'yes' }, guest.id);
    expect(fromGuest.json.body).toEqual({ kind: 'text', markdown: 'yes' });
    expect(cardState(card.id)).toBe('waiting');
  });

  it('runs only the card the Owner saw: card A waits, card B replaces it', async () => {
    const thread = await agentThread();
    const a = await waitingCard(thread, { brief: 'A' });
    const b = await waitingCard(thread, { brief: 'B' });
    const changed = { error: 'The Run card changed. Read the new card, then reply yes or click Run.' };
    const before = texts(thread.id);

    expect(await call('POST', `/api/threads/${thread.id}/messages`, { markdown: 'yes', runCardId: a.id })).toMatchObject({ status: 409, json: changed });
    expect(await call('POST', `/api/threads/${thread.id}/messages`, { markdown: 'yes' })).toMatchObject({ status: 409, json: changed });
    expect(texts(thread.id)).toEqual(before);
    expect(cardState(b.id)).toBe('waiting');
    expect(calls).toEqual([]);

    const ran = await call('POST', `/api/threads/${thread.id}/messages`, { markdown: 'yes', runCardId: b.id });
    expect(ran.status).toBe(201);
    expect(ran.json.body).toEqual({ kind: 'text', markdown: '/pstack:poteto-mode B' });
    expect(cardState(b.id)).toBe('ran');
  });

  it('is an ordinary reply after a Fresh session, which retires the waiting card', async () => {
    const thread = await agentThread();
    const card = await waitingCard(thread);
    await call('POST', `/api/threads/${thread.id}/fresh-session`);
    expect(cardState(card.id)).toBe('expired');

    const reply = await call('POST', `/api/threads/${thread.id}/messages`, { markdown: 'yes', runCardId: card.id });
    expect(reply.status).toBe(201);
    expect(reply.json.body).toEqual({ kind: 'text', markdown: 'yes' });
    expect(texts(thread.id).at(-1)).toBe('owner: yes');
  });

  it('does not run a card that was replaced or dismissed', async () => {
    const thread = await agentThread();
    const first = await waitingCard(thread);
    await call('POST', `/api/messages/${first.id}/run-card/dismiss`);
    const reply = await call('POST', `/api/threads/${thread.id}/messages`, { markdown: 'yes' });
    expect(reply.json.body).toEqual({ kind: 'text', markdown: 'yes' });
    expect(cardState(first.id)).toBe('dismissed');
  });
});
