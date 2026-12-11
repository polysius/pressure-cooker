// The Task routes against a real server on port 0.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openBoard, type Board } from '../../src/core/board';
import type { Agent, Channel } from '../../src/core/model';
import { startServer, type RunningServer } from '../../src/server/server';

let board: Board;
let server: RunningServer;
let channel: Channel;
let folder: string;

beforeEach(async () => {
  board = openBoard(':memory:');
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-tasks-api-'));
  channel = board.createChannel({ name: 'build', projectFolder: folder });
  server = await startServer({ board, port: 0, agents: { stop: () => {}, end: () => {} } });
});

afterEach(async () => {
  await server.close();
  board.close();
  fs.rmSync(folder, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, as?: string) {
  const response = await fetch(server.url + route, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(as ? { 'x-janko-as': as } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as any };
}

const newAgent = (name: string): Agent => board.createAgent({ name, channelId: channel.id, projectFolder: folder, model: null, effort: null });

async function createTask(title: string, extra: Record<string, unknown> = {}) {
  const { status, json } = await call('POST', '/api/tasks', { channelId: channel.id, title, ...extra });
  expect(status).toBe(201);
  return json.thread as { id: string; task: { status: { state: string } } };
}

describe('creating and converting', () => {
  it('creates a Task whose first Message is the body, or the title when there is no body', async () => {
    const withBody = await createTask('Fix login', { markdown: 'Users cannot sign in.', labels: { kind: 'bug' } });
    const titleOnly = await createTask('Tidy');
    expect(withBody.task.status.state).toBe('ready');
    expect(board.listMessages(withBody.id as never).map((m) => m.body)).toEqual([{ kind: 'text', markdown: 'Users cannot sign in.' }]);
    expect(board.listMessages(titleOnly.id as never).map((m) => m.body)).toEqual([{ kind: 'text', markdown: 'Tidy' }]);
  });

  it('puts a Task with an unfinished Dependency in Waiting', async () => {
    const a = await createTask('A');
    const b = await createTask('B', { dependsOn: [a.id] });
    expect(b.task.status.state).toBe('waiting');
  });

  it('creates a batch with keys, and refuses a cycle with a 400', async () => {
    const batch = await call('POST', '/api/tasks/batch', {
      channelId: channel.id,
      tasks: [
        { key: 'b', title: 'B', dependsOn: ['a'] },
        { key: 'a', title: 'A' },
      ],
    });
    expect(batch.status).toBe(201);
    expect(batch.json.tasks.map((t: any) => [t.title, t.task.status.state])).toEqual([['B', 'waiting'], ['A', 'ready']]);

    const cycle = await call('POST', '/api/tasks/batch', {
      channelId: channel.id,
      tasks: [{ key: 'x', title: 'X', dependsOn: ['y'] }, { key: 'y', title: 'Y', dependsOn: ['x'] }],
    });
    expect(cycle.status).toBe(400);
    expect(cycle.json.error).toContain('cycle');
  });

  it('turns a Thread into a Task, and refuses a Home thread', async () => {
    const thread = board.createThread({ channelId: channel.id, author: { kind: 'owner' }, markdown: 'Plan the release' });
    const converted = await call('POST', `/api/threads/${thread.id}/task`, {});
    expect(converted.status).toBe(200);
    expect(converted.json.thread).toMatchObject({ id: thread.id, kind: 'task', task: { status: { state: 'ready' } } });

    const home = await call('POST', `/api/threads/${newAgent('ada').homeThreadId}/task`, {});
    expect(home.status).toBe(400);
    expect(home.json.error).toContain('Home thread');
  });

  it('lets a Guest read but answers 403 to a Guest that creates a Task', async () => {
    const guest = board.registerGuest('visitor');
    const { status } = await call('POST', '/api/tasks', { channelId: channel.id, title: 'x' }, guest.id);
    expect(status).toBe(403);
  });
});

describe('listing', () => {
  it('filters by channel, state and label', async () => {
    const other = board.createChannel({ name: 'other' });
    const bug = await createTask('Bug', { labels: { kind: 'bug', area: 'ui' } });
    await createTask('Chore', { labels: { kind: 'chore' } });
    await call('POST', '/api/tasks', { channelId: other.id, title: 'Elsewhere' });
    await call('POST', `/api/tasks/${bug.id}/complete`);

    const titles = async (query: string) => (await call('GET', `/api/tasks${query}`)).json.tasks.map((t: any) => t.title);
    expect(await titles('')).toEqual(['Bug', 'Chore', 'Elsewhere']);
    expect(await titles(`?channel=${channel.id}`)).toEqual(['Bug', 'Chore']);
    expect(await titles('?state=completed')).toEqual(['Bug']);
    expect(await titles('?label=kind=bug&label=area=ui')).toEqual(['Bug']);
    expect(await titles('?label=kind=bug&label=area=api')).toEqual([]);
    expect((await call('GET', '/api/tasks?state=nonsense')).status).toBe(400);
    expect((await call('GET', '/api/tasks?label=nokey')).status).toBe(400);
  });
});

describe('claiming and settling', () => {
  it('claims for an Agent, and answers 409 with the holder to the next Agent', async () => {
    const [ada, bob] = [newAgent('ada'), newAgent('bob')];
    const a = await createTask('A');

    const first = await call('POST', `/api/tasks/${a.id}/claim`, undefined, ada.id);
    expect(first).toMatchObject({ status: 200, json: { task: { status: { state: 'claimed', claimedBy: ada.id } } } });

    const second = await call('POST', `/api/tasks/${a.id}/claim`, undefined, bob.id);
    expect(second).toMatchObject({ status: 409, json: { error: 'This Task is Claimed by ada.' } });
  });

  it('answers 403 to the Owner and to a Guest that claim, and 404 for an unknown Task', async () => {
    const a = await createTask('A');
    const guest = board.registerGuest('visitor');
    expect((await call('POST', `/api/tasks/${a.id}/claim`)).status).toBe(403);
    expect((await call('POST', `/api/tasks/${a.id}/claim`, undefined, guest.id)).status).toBe(403);
    expect((await call('POST', '/api/tasks/th_nope/claim', undefined, newAgent('ada').id)).status).toBe(404);
  });

  it('runs block, unblock and complete with the right actors', async () => {
    const ada = newAgent('ada');
    const a = await createTask('A');
    await call('POST', `/api/tasks/${a.id}/claim`, undefined, ada.id);

    const blocked = await call('POST', `/api/tasks/${a.id}/block`, { reason: 'need the key' }, ada.id);
    expect(blocked.json.task.status).toEqual({ state: 'blocked', claimedBy: ada.id, reason: 'need the key' });
    expect((await call('POST', `/api/tasks/${a.id}/unblock`, undefined, ada.id)).status).toBe(403);
    expect((await call('POST', `/api/tasks/${a.id}/block`, { reason: 'again' }, ada.id)).status).toBe(409);

    expect((await call('POST', `/api/tasks/${a.id}/unblock`)).json.task.status).toEqual({ state: 'claimed', claimedBy: ada.id });
    expect((await call('POST', `/api/tasks/${a.id}/complete`, undefined, ada.id)).json.task.status).toEqual({ state: 'completed' });
  });

  it('needs a reason to block, but not to fail, release, cancel or reopen', async () => {
    const ada = newAgent('ada');
    const a = await createTask('A');
    await call('POST', `/api/tasks/${a.id}/claim`, undefined, ada.id);
    expect((await call('POST', `/api/tasks/${a.id}/block`, undefined, ada.id)).status).toBe(400);
    expect((await call('POST', `/api/tasks/${a.id}/fail`, undefined, ada.id)).json.task.status).toEqual({ state: 'failed', reason: null });
    expect((await call('POST', `/api/tasks/${a.id}/reopen`)).json.task.status).toEqual({ state: 'ready' });
    expect((await call('POST', `/api/tasks/${a.id}/cancel`)).json.task.status).toEqual({ state: 'canceled' });
  });

  it('sets the Assignee, which only the Owner may do', async () => {
    const ada = newAgent('ada');
    const a = await createTask('A');
    expect((await call('PATCH', `/api/tasks/${a.id}`, { assignee: ada.id }, ada.id)).status).toBe(403);
    const assigned = await call('PATCH', `/api/tasks/${a.id}`, { assignee: ada.id });
    expect(assigned.json.task.assignee).toBe(ada.id);
    expect((await call('PATCH', `/api/tasks/${a.id}`, { assignee: 'ag_nobody' })).status).toBe(404);
  });
});

describe('claim-next', () => {
  it('returns the oldest matching Ready Task at once, or null without waiting', async () => {
    const ada = newAgent('ada');
    await createTask('plain');
    const bug = await createTask('bug', { labels: { kind: 'bug' } });

    const none = await call('POST', '/api/tasks/claim-next', { labels: { kind: 'chore' } }, ada.id);
    expect(none).toMatchObject({ status: 200, json: { task: null } });
    const found = await call('POST', '/api/tasks/claim-next', { labels: { kind: 'bug' } }, ada.id);
    expect(found.json.task).toMatchObject({ id: bug.id, task: { status: { claimedBy: ada.id } } });
  });

  it('refuses the Owner, a Guest and an Ended Agent', async () => {
    const ended = newAgent('ghost');
    board.endAgent(ended.id);
    await createTask('A');
    const guest = board.registerGuest('visitor');
    expect((await call('POST', '/api/tasks/claim-next', {})).status).toBe(403);
    expect((await call('POST', '/api/tasks/claim-next', {}, guest.id)).status).toBe(403);
    expect((await call('POST', '/api/tasks/claim-next', {}, ended.id)).status).toBe(403);
  });

  it('waits, and wakes when a Dependency completes and its dependent turns Ready', async () => {
    const [ada, bob] = [newAgent('ada'), newAgent('bob')];
    const a = await createTask('A');
    const b = await createTask('B', { dependsOn: [a.id] });
    await call('POST', `/api/tasks/${a.id}/claim`, undefined, bob.id);

    const startedAt = Date.now();
    const waiting = call('POST', '/api/tasks/claim-next', { waitSeconds: 30 }, ada.id);
    await new Promise((resolve) => setTimeout(resolve, 150)); // let the poll start waiting
    await call('POST', `/api/tasks/${a.id}/complete`, undefined, bob.id);

    const { json } = await waiting;
    expect(json.task).toMatchObject({ id: b.id, task: { status: { state: 'claimed', claimedBy: ada.id } } });
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  it('lets only one of two waiting Agents win a Task, and the other keeps waiting', async () => {
    const [ada, bob] = [newAgent('ada'), newAgent('bob')];
    const first = call('POST', '/api/tasks/claim-next', { waitSeconds: 1 }, ada.id);
    const second = call('POST', '/api/tasks/claim-next', { waitSeconds: 1 }, bob.id);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await createTask('only one');

    const results = [(await first).json.task, (await second).json.task];
    expect(results.filter((task) => task !== null)).toHaveLength(1);
  });

  it('stops waiting when the client goes away', async () => {
    const ada = newAgent('ada');
    const controller = new AbortController();
    const request = fetch(server.url + '/api/tasks/claim-next', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-janko-as': ada.id },
      body: JSON.stringify({ waitSeconds: 30 }),
      signal: controller.signal,
    }).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 150));
    controller.abort();
    await request;

    // The abandoned poll must not take a Task created afterwards.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const created = await createTask('later');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(board.getThread(created.id as never)).toMatchObject({ task: { status: { state: 'ready' } } });
  });

  it('gives up at the end of the wait with null', async () => {
    const ada = newAgent('ada');
    const startedAt = Date.now();
    const { json } = await call('POST', '/api/tasks/claim-next', { waitSeconds: 0.3 }, ada.id);
    expect(json).toEqual({ task: null });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(250);
  });
});

describe('POST /api/agents with startedOnTask', () => {
  it('creates the Agent, claims the Task for it, then posts the brief', async () => {
    const a = await createTask('A');
    const { status, json } = await call('POST', '/api/agents', { name: 'ada', channelId: channel.id, brief: 'Do A', startedOnTask: a.id });

    expect(status).toBe(201);
    expect(json.startedOnTask).toBe(a.id);
    expect(board.getThread(a.id as never)).toMatchObject({ task: { status: { state: 'claimed', claimedBy: json.id } } });
    expect(board.pendingDeliveries(json.id)).toHaveLength(1);
  });

  it('refuses a Task that is not Ready or is assigned elsewhere, and creates no Agent', async () => {
    const waiting = await createTask('B', { dependsOn: [(await createTask('A')).id] });
    const other = newAgent('other');
    const assigned = await createTask('C', { assignee: other.id });
    const agentsBefore = board.listAgents().length;

    const notReady = await call('POST', '/api/agents', { name: 'ada', channelId: channel.id, brief: 'x', startedOnTask: waiting.id });
    expect(notReady).toMatchObject({ status: 409, json: { error: 'This Task is Waiting for its Dependencies.' } });
    const wrongAssignee = await call('POST', '/api/agents', { name: 'ada', channelId: channel.id, brief: 'x', startedOnTask: assigned.id });
    expect(wrongAssignee.status).toBe(403);
    expect(board.listAgents()).toHaveLength(agentsBefore);
  });
});
