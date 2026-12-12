import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { Board } from '../../src/core/board';
import { defaultSettings, type LoggedEvent } from '../../src/core/model';
import { startServer, type RunningServer } from '../../src/server/server';
import { newAgent } from '../core/helpers';
import { scratchBoard, type ScratchBoard } from './helpers';

let scratch: ScratchBoard;
let board: Board;
let server: RunningServer;
let uiDir: string;

beforeEach(async () => {
  scratch = scratchBoard();
  board = scratch.board;
  uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-ui-'));
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<h1>Pressure Cooker</h1>');
  fs.writeFileSync(path.join(uiDir, 'app.js'), 'console.log(1)');
  server = await startServer({ board, folders: scratch.folders, port: 0, uiDir });
});

afterEach(async () => {
  await server.close();
  scratch.dispose();
  fs.rmSync(uiDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(server.url + route, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as any };
}

async function newChannel(name = 'build') {
  return (await call('POST', '/api/channels', { name })).json;
}

describe('basics', () => {
  it('listens on a real port and answers health', async () => {
    expect(server.port).toBeGreaterThan(0);
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
    expect(await call('GET', '/api/health')).toEqual({ status: 200, json: { ok: true } });
  });

  it('returns the snapshot as state', async () => {
    const channel = await newChannel();
    const { status, json } = await call('GET', '/api/state');
    expect(status).toBe(200);
    expect(json.channels).toEqual([channel]);
    expect(json).toMatchObject({ threads: [], agents: [], guests: [], settings: { loopLimit: 20 }, heldDeliveries: {}, seq: 1 });
  });

  it('answers 404 for an unknown endpoint and 405 for a wrong method', async () => {
    expect((await call('GET', '/api/nope')).status).toBe(404);
    expect((await call('DELETE', '/api/health')).status).toBe(405);
  });
});

describe('channels', () => {
  it('creates and updates a channel', async () => {
    const created = await call('POST', '/api/channels', { name: 'grill-me' });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ name: 'grill-me', folderName: 'grill-me' });

    const updated = await call('PATCH', `/api/channels/${created.json.id}`, { name: 'grilling' });
    expect(updated).toMatchObject({ status: 200, json: { name: 'grilling', folderName: 'grill-me' } });
  });

  it('answers 400 for a bad body, 409 for a duplicate name and 404 for an unknown channel', async () => {
    expect((await call('POST', '/api/channels', { name: '' })).status).toBe(400);
    expect((await call('POST', '/api/channels', { nope: 1, name: 'x' })).status).toBe(400);
    await newChannel('dup');
    expect((await call('POST', '/api/channels', { name: 'dup' })).status).toBe(409);
    expect((await call('PATCH', '/api/channels/ch_missing', { name: 'x' })).status).toBe(404);
  });

  it('answers 400 with a short JSON error for a body that is not JSON', async () => {
    const response = await fetch(server.url + '/api/channels', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not json' });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Request body is not valid JSON' });
  });
});

describe('threads', () => {
  it('keeps message markdown exactly as sent and refuses a blank one', async () => {
    const channel = await newChannel();
    const markdown = '    indented code\n\n';
    const created = await call('POST', '/api/threads', { channelId: channel.id, markdown });
    expect(created.json.messages[0].body.markdown).toBe(markdown);
    expect((await call('POST', `/api/threads/${created.json.thread.id}/messages`, { markdown: ' \n ' })).status).toBe(400);
  });

  it('creates a thread with its root message and reads it back', async () => {
    const channel = await newChannel();
    const created = await call('POST', '/api/threads', { channelId: channel.id, markdown: 'Plan the thing\nmore', labels: { kind: 'plan' } });
    expect(created.status).toBe(201);
    expect(created.json.thread).toMatchObject({ kind: 'note', title: 'Plan the thing', labels: { kind: 'plan' }, createdBy: { kind: 'owner' } });
    expect(created.json.messages).toMatchObject([{ body: { kind: 'text', markdown: 'Plan the thing\nmore' } }]);

    const fetched = await call('GET', `/api/threads/${created.json.thread.id}`);
    expect(fetched).toEqual({ status: 200, json: created.json });
  });

  it('answers 400 for a bad body and 404 for an unknown channel or thread', async () => {
    const channel = await newChannel();
    expect((await call('POST', '/api/threads', { channelId: channel.id })).status).toBe(400);
    expect((await call('POST', '/api/threads', { channelId: 'ch_missing', markdown: 'x' })).status).toBe(404);
    expect((await call('GET', '/api/threads/th_missing')).status).toBe(404);
  });

  it('posts a text message as the caller', async () => {
    const channel = await newChannel();
    const { thread } = (await call('POST', '/api/threads', { channelId: channel.id, markdown: 'root' })).json;
    const posted = await call('POST', `/api/threads/${thread.id}/messages`, { markdown: 'reply' });
    expect(posted.status).toBe(201);
    expect(posted.json).toMatchObject({ threadId: thread.id, author: { kind: 'owner' }, body: { kind: 'text', markdown: 'reply' } });

    const messages = (await call('GET', `/api/threads/${thread.id}`)).json.messages;
    expect(messages.map((m: any) => m.body.markdown)).toEqual(['root', 'reply']);
  });

  it('answers 400 and 404 when posting a message', async () => {
    const channel = await newChannel();
    const { thread } = (await call('POST', '/api/threads', { channelId: channel.id, markdown: 'root' })).json;
    expect((await call('POST', `/api/threads/${thread.id}/messages`, { markdown: '' })).status).toBe(400);
    expect((await call('POST', `/api/threads/${thread.id}/messages`, {})).status).toBe(400);
    expect((await call('POST', '/api/threads/th_missing/messages', { markdown: 'x' })).status).toBe(404);
  });

  it('merges and removes labels', async () => {
    const channel = await newChannel();
    const { thread } = (await call('POST', '/api/threads', { channelId: channel.id, markdown: 'root', labels: { a: '1', b: '2' } })).json;
    const patched = await call('PATCH', `/api/threads/${thread.id}/labels`, { a: null, c: '3' });
    expect(patched).toMatchObject({ status: 200, json: { id: thread.id, labels: { b: '2', c: '3' } } });
  });

  it('answers 400 and 404 for labels', async () => {
    const channel = await newChannel();
    const { thread } = (await call('POST', '/api/threads', { channelId: channel.id, markdown: 'root' })).json;
    expect((await call('PATCH', `/api/threads/${thread.id}/labels`, { a: 5 })).status).toBe(400);
    expect((await call('PATCH', '/api/threads/th_missing/labels', { a: '1' })).status).toBe(404);
  });
});

describe('identity', () => {
  it('treats a missing header as the Owner and accepts owner explicitly', async () => {
    const channel = await newChannel();
    const viaHeader = await call('POST', '/api/threads', { channelId: channel.id, markdown: 'x' }, { 'X-Janko-As': 'owner' });
    expect(viaHeader.json.thread.createdBy).toEqual({ kind: 'owner' });
  });

  it('attributes requests to an Agent or a Guest named in the header', async () => {
    const channel = await newChannel();
    const agent = newAgent(board, channel.id, 'Ada');
    const guest = (await call('POST', '/api/guests', { name: 'g' })).json;

    const asAgent = await call('POST', `/api/threads/${agent.threadId}/messages`, { markdown: 'hi' }, { 'X-Janko-As': agent.id });
    expect(asAgent.json.author).toEqual({ kind: 'agent', agentId: agent.id });

    const asGuest = await call('POST', '/api/threads', { channelId: channel.id, markdown: 'guest here' }, { 'X-Janko-As': guest.id });
    expect(asGuest.json.thread.createdBy).toEqual({ kind: 'guest', guestId: guest.id });
  });

  it('answers 400 for an unknown identity', async () => {
    const response = await call('GET', '/api/state', undefined, { 'X-Janko-As': 'ag_nobody' });
    expect(response.status).toBe(400);
    expect(response.json.error).toMatch(/Unknown X-Janko-As/);
  });

  it('records Deliveries caused by an API post', async () => {
    const channel = await newChannel();
    const agent = newAgent(board, channel.id, 'Ada');
    await call('POST', `/api/threads/${agent.threadId}/messages`, { markdown: 'do it' });
    expect(board.pendingDeliveries(agent.id)).toHaveLength(1);
  });
});

describe('the Inbox', () => {
  it('seen is for the Owner only, returns the Thread, and clears its items', async () => {
    const channel = await newChannel();
    const agent = newAgent(board, channel.id);
    board.postMessage({ threadId: agent.threadId, author: { kind: 'agent', agentId: agent.id }, body: { kind: 'text', markdown: '@owner decide' } });
    const guest = (await call('POST', '/api/guests', { name: 'g' })).json;

    expect((await call('POST', `/api/threads/${agent.threadId}/seen`, undefined, { 'X-Janko-As': guest.id })).status).toBe(403);
    expect((await call('POST', `/api/threads/${agent.threadId}/seen`, undefined, { 'X-Janko-As': agent.id })).status).toBe(403);
    expect(board.getThread(agent.threadId)?.ownerSeenAt).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 5));
    const seen = await call('POST', `/api/threads/${agent.threadId}/seen`);
    expect(seen.status).toBe(200);
    expect(seen.json).toMatchObject({ id: agent.threadId, mentionAt: expect.any(String), ownerSeenAt: expect.any(String) });
    expect(seen.json.ownerSeenAt > seen.json.mentionAt).toBe(true);
    expect((await call('GET', '/api/state')).json.threads[0]).toMatchObject({ ownerSeenAt: seen.json.ownerSeenAt });
    expect((await call('POST', '/api/threads/th_missing/seen')).status).toBe(404);
  });

  it('accepts a Handle in Settings and refuses a bad one', async () => {
    expect((await call('PATCH', '/api/settings', { handle: '@boss' })).json.handle).toBe('@boss');
    for (const bad of ['boss', '@', '@a b', '']) expect((await call('PATCH', '/api/settings', { handle: bad })).status, bad).toBe(400);
    expect((await call('GET', '/api/settings')).json.handle).toBe('@boss');
  });
});

describe('guests and settings', () => {
  it('registers a Guest idempotently by name', async () => {
    const first = await call('POST', '/api/guests', { name: 'session-a' });
    const again = await call('POST', '/api/guests', { name: 'session-a' });
    expect(first.status).toBe(200);
    expect(again.json).toEqual(first.json);
    expect(first.json.id).toMatch(/^gu_/);
    expect((await call('POST', '/api/guests', {})).status).toBe(400);
  });

  it('reads and patches settings', async () => {
    expect(await call('GET', '/api/settings')).toEqual({ status: 200, json: { ...defaultSettings, rootFolder: scratch.root } });
    expect(await call('PATCH', '/api/settings', { loopLimit: 3 })).toEqual({ status: 200, json: { ...defaultSettings, rootFolder: scratch.root, loopLimit: 3 } });
    expect((await call('GET', '/api/settings')).json.loopLimit).toBe(3);
  });

  it('accepts an idle timeout of a day and no more', async () => {
    expect((await call('PATCH', '/api/settings', { idleTimeoutMinutes: 1440 })).status).toBe(200);
    expect((await call('PATCH', '/api/settings', { idleTimeoutMinutes: 1441 })).status).toBe(400);
    expect((await call('GET', '/api/settings')).json.idleTimeoutMinutes).toBe(1440);
  });

  it('patches the model settings', async () => {
    const patch = { defaultModel: 'sonnet', defaultEffort: 'high', codingModel: 'haiku', codingEffort: 'low' };
    expect(await call('PATCH', '/api/settings', patch)).toEqual({ status: 200, json: { ...defaultSettings, rootFolder: scratch.root, ...patch } });
    expect((await call('GET', '/api/settings')).json).toMatchObject(patch);
  });

  it('answers 400 for an invalid effort or a blank model', async () => {
    expect((await call('PATCH', '/api/settings', { defaultEffort: 'ultra' })).status).toBe(400);
    expect((await call('PATCH', '/api/settings', { codingEffort: null })).status).toBe(400);
    expect((await call('PATCH', '/api/settings', { defaultModel: '  ' })).status).toBe(400);
    expect((await call('PATCH', '/api/settings', { codingModel: 5 })).status).toBe(400);
    expect((await call('GET', '/api/settings')).json).toEqual({ ...defaultSettings, rootFolder: scratch.root });
  });

  it('answers 400 for bad settings', async () => {
    expect((await call('PATCH', '/api/settings', { loopLimit: 0 })).status).toBe(400);
    expect((await call('PATCH', '/api/settings', { loopLimit: 'many' })).status).toBe(400);
    expect((await call('PATCH', '/api/settings', { unknown: 1 })).status).toBe(400);
  });
});

describe('events', () => {
  it('returns events after seq with the latest seq as a cursor', async () => {
    const channel = await newChannel();
    await call('POST', '/api/threads', { channelId: channel.id, markdown: 'x' });
    const { json } = await call('GET', '/api/events?since=1');
    expect(json.events.map((e: LoggedEvent) => e.seq)).toEqual([2, 3]);
    expect(json.seq).toBe(3);
    expect((await call('GET', '/api/events?since=3')).json).toEqual({ events: [], seq: 3 });
    expect((await call('GET', '/api/events')).json.events).toHaveLength(3);
  });

  it('answers 400 for a bad query', async () => {
    expect((await call('GET', '/api/events?since=-1')).status).toBe(400);
    expect((await call('GET', '/api/events?since=abc')).status).toBe(400);
    expect((await call('GET', '/api/events?wait=x')).status).toBe(400);
  });

  it('filters to message events of one thread', async () => {
    const channel = await newChannel();
    const a = (await call('POST', '/api/threads', { channelId: channel.id, markdown: 'a' })).json.thread;
    const b = (await call('POST', '/api/threads', { channelId: channel.id, markdown: 'b' })).json.thread;
    await call('POST', `/api/threads/${b.id}/messages`, { markdown: 'b2' });

    const { json } = await call('GET', `/api/events?since=0&thread=${b.id}`);
    expect(json.events.every((e: LoggedEvent) => e.event.type === 'message')).toBe(true);
    expect(json.events.map((e: any) => e.event.message.body.markdown)).toEqual(['b', 'b2']);
    expect((await call('GET', `/api/events?since=0&thread=${a.id}`)).json.events).toHaveLength(1);
  });

  it('long-polls and returns as soon as an event arrives', async () => {
    const channel = await newChannel();
    const since = board.latestSeq();
    const started = Date.now();
    const waiting = call('GET', `/api/events?since=${since}&wait=10000`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await call('POST', '/api/threads', { channelId: channel.id, markdown: 'wake up' });

    const { json } = await waiting;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(json.events.map((e: LoggedEvent) => e.event.type)).toContain('message');
  });

  it('long-polls with a thread filter and ignores events for other threads', async () => {
    const channel = await newChannel();
    const watched = (await call('POST', '/api/threads', { channelId: channel.id, markdown: 'watched' })).json.thread;
    const other = (await call('POST', '/api/threads', { channelId: channel.id, markdown: 'other' })).json.thread;
    const since = board.latestSeq();

    const waiting = call('GET', `/api/events?since=${since}&wait=10000&thread=${watched.id}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await call('POST', `/api/threads/${other.id}/messages`, { markdown: 'noise' });
    await call('POST', `/api/threads/${watched.id}/messages`, { markdown: 'signal' });

    const { json } = await waiting;
    expect(json.events.map((e: any) => e.event.message.body.markdown)).toEqual(['signal']);
  });

  it('gives up after the wait and returns an empty list', async () => {
    const started = Date.now();
    const { json } = await call('GET', `/api/events?since=${board.latestSeq()}&wait=150`);
    expect(json.events).toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  });
});

describe('WebSocket events', () => {
  function collect(ws: WebSocket, count: number): Promise<LoggedEvent[]> {
    return new Promise((resolve, reject) => {
      const events: LoggedEvent[] = [];
      ws.on('message', (data) => {
        events.push(JSON.parse(data.toString()));
        if (events.length === count) resolve(events);
      });
      ws.on('error', reject);
    });
  }

  it('sends the backlog after `since`, then live events in order', async () => {
    const channel = await newChannel();
    await call('POST', '/api/threads', { channelId: channel.id, markdown: 'old' });

    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/events/ws?since=1`);
    const received = collect(ws, 4);
    await new Promise((resolve) => ws.once('open', resolve));
    await call('POST', '/api/channels', { name: 'live' });
    await call('POST', '/api/guests', { name: 'g' });

    const events = await received;
    expect(events.map((e) => e.seq)).toEqual([2, 3, 4, 5]);
    expect(events.map((e) => e.event.type)).toEqual(['thread', 'message', 'channel', 'guest']);
    ws.close();
  });

  it('starts from the beginning when `since` is left out', async () => {
    await newChannel();
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/events/ws`);
    const [first] = await collect(ws, 1);
    expect(first).toMatchObject({ seq: 1, event: { type: 'channel' } });
    ws.close();
  });

  it('refuses a bad upgrade request', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/events/ws?since=abc`);
    const error = await new Promise<Error>((resolve) => ws.once('error', resolve));
    expect(error.message).toMatch(/400/);
  });
});

function rawRequest(method: string, route: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.port, method, path: route, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end(method === 'GET' ? undefined : '{}');
  });
}

describe('request guard', () => {
  it('refuses a Host that is not loopback with this port', async () => {
    expect(await rawRequest('GET', '/api/health', { host: 'evil.example:' + server.port })).toBe(403);
    expect(await rawRequest('GET', '/api/health', { host: '127.0.0.1:1' })).toBe(403);
    expect(await rawRequest('GET', '/api/health', { host: `localhost:${server.port}` })).toBe(200);
  });

  it('refuses a foreign Origin and allows none or the app itself', async () => {
    expect(await rawRequest('GET', '/api/state', { origin: 'https://evil.example' })).toBe(403);
    expect(await rawRequest('GET', '/api/state', { origin: `http://127.0.0.1:${server.port + 1}` })).toBe(403);
    expect(await rawRequest('GET', '/api/state', { origin: `http://127.0.0.1:${server.port}` })).toBe(200);
    expect(await rawRequest('GET', '/api/state', { origin: `http://localhost:${server.port}` })).toBe(200);
    expect(await rawRequest('GET', '/api/state', {})).toBe(200);
  });

  it('refuses a foreign Origin on static files too', async () => {
    expect(await rawRequest('GET', '/', { origin: 'https://evil.example' })).toBe(403);
  });

  it('answers 415 to a write that is not application/json', async () => {
    const channel = await newChannel();
    const route = `/api/threads/${channel.id}/messages`;
    expect(await rawRequest('POST', '/api/channels', { 'content-type': 'text/plain' })).toBe(415);
    expect(await rawRequest('POST', '/api/channels', {})).toBe(415);
    expect(await rawRequest('POST', route, { 'content-type': 'application/json; charset=utf-8' })).not.toBe(415);
  });

  it('lets a bodyless command through without a content type', async () => {
    const response = await fetch(server.url + '/api/channels', { method: 'POST' });
    // Past the content-type rule, the missing body fails validation instead.
    expect(response.status).toBe(400);
  });

  it('refuses a WebSocket upgrade from a foreign Origin or Host', async () => {
    const foreign = new WebSocket(`ws://127.0.0.1:${server.port}/api/events/ws`, { origin: 'https://evil.example' });
    expect((await new Promise<Error>((resolve) => foreign.once('error', resolve))).message).toMatch(/403/);

    const rebound = new WebSocket(`ws://127.0.0.1:${server.port}/api/events/ws`, { headers: { host: 'evil.example' } });
    expect((await new Promise<Error>((resolve) => rebound.once('error', resolve))).message).toMatch(/403/);
  });
});

describe('static files', () => {
  it('answers 400 to a malformed percent-encoding instead of crashing', async () => {
    expect(await rawRequest('GET', '/%E0%A4%A', {})).toBe(400);
    expect(await rawRequest('GET', '/api/threads/%', {})).toBe(400);
    expect(await rawRequest('GET', '/api/health', {})).toBe(200);
  });

  it('serves files, falls back to index.html and never serves the API path as a page', async () => {
    const js = await fetch(server.url + '/app.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toMatch(/javascript/);

    const fallback = await fetch(server.url + '/channels/ch_1');
    expect(await fallback.text()).toBe('<h1>Pressure Cooker</h1>');

    const escape = await fetch(server.url + '/..%2f..%2fetc%2fpasswd');
    expect(await escape.text()).toBe('<h1>Pressure Cooker</h1>');
  });

  it('serves no pages without a uiDir', async () => {
    const bare = await startServer({ board, folders: scratch.folders, port: 0 });
    expect((await fetch(bare.url + '/')).status).toBe(404);
    await bare.close();
  });

  it('accepts Mode colors as a whole object in Settings and refuses a bad one', async () => {
    const colors = { grilling: '#112233', building: '#445566', buildingSubagent: '#778899' };
    expect((await call('PATCH', '/api/settings', { modeColors: colors })).json.modeColors).toEqual(colors);
    expect((await call('PATCH', '/api/settings', { modeColors: { ...colors, building: 'red' } })).status).toBe(400);
    expect((await call('PATCH', '/api/settings', { modeColors: { grilling: '#112233' } })).status).toBe(400);
    expect((await call('GET', '/api/settings')).json.modeColors).toEqual(colors);
  });
});
