// The Agent routes, with the Agent engine replaced by a recorder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openBoard, type Board } from '../../src/core/board';
import type { AgentId, Channel } from '../../src/core/model';
import { startServer, type RunningServer } from '../../src/server/server';

let board: Board;
let server: RunningServer;
let channel: Channel;
let folder: string;
let calls: string[];

beforeEach(async () => {
  board = openBoard(':memory:');
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-agents-api-'));
  channel = board.createChannel({ name: 'build', projectFolder: folder });
  calls = [];
  server = await startServer({
    board,
    port: 0,
    agents: {
      stop: (id: AgentId) => calls.push(`stop ${id}`),
      end: (id: AgentId) => calls.push(`end ${id}`),
    },
  });
});

afterEach(async () => {
  await server.close();
  board.close();
  fs.rmSync(folder, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(server.url + route, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as any };
}

describe('POST /api/agents', () => {
  it("creates the Agent in the Channel's Project folder and sends the brief as the Owner's first Message", async () => {
    const { status, json } = await call('POST', '/api/agents', { name: 'ada', channelId: channel.id, brief: 'Build the thing', model: 'opus' });

    expect(status).toBe(201);
    expect(json).toMatchObject({ name: 'ada', projectFolder: folder, model: 'opus', status: 'idle', channelId: channel.id });
    const messages = board.listMessages(json.homeThreadId);
    expect(messages.map((m) => [m.author, m.body])).toEqual([[{ kind: 'owner' }, { kind: 'text', markdown: 'Build the thing' }]]);
    expect(board.pendingDeliveries(json.id)).toHaveLength(1);
  });

  it("lets the request name another folder, and the model and effort default to the Board's settings", async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-agents-other-'));
    try {
      const { status, json } = await call('POST', '/api/agents', { name: 'bob', channelId: channel.id, brief: 'x', projectFolder: other });
      expect(status).toBe(201);
      expect(json).toMatchObject({ projectFolder: other, model: 'opus', effort: 'xhigh' });
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it("takes the model and effort from the Channel's Starter, then from what the request sends", async () => {
    const starred = board.createChannel({ name: 'star', projectFolder: folder, starter: { command: '/x', model: 'sonnet', effort: 'low' } });
    const fromStarter = await call('POST', '/api/agents', { name: 'a', channelId: starred.id, brief: 'x' });
    expect(fromStarter.json).toMatchObject({ model: 'sonnet', effort: 'low' });
    const sent = await call('POST', '/api/agents', { name: 'b', channelId: starred.id, brief: 'x', model: null, effort: 'max' });
    expect(sent.json).toMatchObject({ model: null, effort: 'max' });
    expect((await call('POST', '/api/agents', { name: 'c', channelId: starred.id, brief: 'x', effort: 'huge' })).status).toBe(400);
  });

  it('follows the default settings the Owner changed', async () => {
    board.updateSettings({ defaultModel: 'sonnet', defaultEffort: 'high' });
    const { json } = await call('POST', '/api/agents', { name: 'ada', channelId: channel.id, brief: 'x' });
    expect(json).toMatchObject({ model: 'sonnet', effort: 'high' });
  });

  it('answers 400 when there is no folder or the folder does not exist', async () => {
    const bare = board.createChannel({ name: 'bare' });
    const noFolder = await call('POST', '/api/agents', { name: 'a', channelId: bare.id, brief: 'x' });
    expect(noFolder.status).toBe(400);
    expect(noFolder.json.error).toContain('project folder');

    const missing = await call('POST', '/api/agents', { name: 'a', channelId: channel.id, brief: 'x', projectFolder: path.join(folder, 'nope') });
    expect(missing.status).toBe(400);
    expect(missing.json.error).toContain('does not exist');
    expect(board.listAgents()).toEqual([]);
  });

  it('answers 404 for an unknown Channel and 400 for a bad body', async () => {
    expect((await call('POST', '/api/agents', { name: 'a', channelId: 'ch_nope', brief: 'x' })).status).toBe(404);
    expect((await call('POST', '/api/agents', { name: 'a', channelId: channel.id })).status).toBe(400);
    expect((await call('POST', '/api/agents', { name: '', channelId: channel.id, brief: 'x' })).status).toBe(400);
  });
});

describe('Hand off', () => {
  const tool = (name: string, input: unknown) => ({ kind: 'tool' as const, toolUseId: name, name, input, output: 'ok', isError: false });

  it('lists the files the Agent wrote, and its folder', async () => {
    const first = (await call('POST', '/api/agents', { name: 'ada', channelId: channel.id, brief: 'x' })).json;
    const author = { kind: 'agent' as const, agentId: first.id as AgentId };
    board.postMessage({ threadId: first.homeThreadId, author, body: tool('Write', { file_path: 'docs/a.md' }) });
    board.postMessage({ threadId: first.homeThreadId, author, body: tool('Read', { file_path: 'docs/not-written.md' }) });
    board.postMessage({ threadId: first.homeThreadId, author, body: tool('Edit', { file_path: 'docs/b.md' }) });

    const { status, json } = await call('GET', `/api/agents/${first.id}/handoff`);
    expect(status).toBe(200);
    expect(json).toEqual({ projectFolder: folder, files: ['docs/a.md', 'docs/b.md'] });
    expect((await call('GET', '/api/agents/ag_nope/handoff')).status).toBe(404);
  });

  it('notes the hand-off in the new Home thread ahead of the brief', async () => {
    const first = (await call('POST', '/api/agents', { name: 'ada', channelId: channel.id, brief: 'x' })).json;
    const second = await call('POST', '/api/agents', { name: 'bob', channelId: channel.id, brief: 'Carry on', handedOffFrom: first.id });

    expect(second.status).toBe(201);
    expect(second.json.handedOffFrom).toBe(first.id);
    expect(board.listMessages(second.json.homeThreadId).map((m) => m.body)).toEqual([
      { kind: 'note', text: 'Handed off from ada in #build.' },
      { kind: 'text', markdown: 'Carry on' },
    ]);
  });

  it('answers 404 for a source Agent that does not exist, and starts nothing', async () => {
    const { status } = await call('POST', '/api/agents', { name: 'bob', channelId: channel.id, brief: 'x', handedOffFrom: 'ag_nope' });
    expect(status).toBe(404);
    expect(board.listAgents()).toEqual([]);
  });
});

describe('stop, end and model', () => {
  async function newAgent() {
    return (await call('POST', '/api/agents', { name: 'ada', channelId: channel.id, brief: 'x' })).json;
  }

  it('hands Stop and End to the engine', async () => {
    const agent = await newAgent();
    expect((await call('POST', `/api/agents/${agent.id}/stop`)).status).toBe(200);
    expect((await call('POST', `/api/agents/${agent.id}/end`)).status).toBe(200);
    expect(calls).toEqual([`stop ${agent.id}`, `end ${agent.id}`]);
  });

  it('answers 404 for an unknown Agent', async () => {
    expect((await call('POST', '/api/agents/ag_nope/stop')).status).toBe(404);
    expect((await call('POST', '/api/agents/ag_nope/end')).status).toBe(404);
    expect((await call('PATCH', '/api/agents/ag_nope', { model: 'x' })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('changes the model, and null goes back to the default', async () => {
    const agent = await newAgent();
    expect((await call('PATCH', `/api/agents/${agent.id}`, { model: 'sonnet' })).json).toMatchObject({ model: 'sonnet' });
    expect(board.getAgent(agent.id)?.model).toBe('sonnet');
    expect((await call('PATCH', `/api/agents/${agent.id}`, { model: null })).json).toMatchObject({ model: null });
    expect((await call('PATCH', `/api/agents/${agent.id}`, { model: 5 })).status).toBe(400);
    expect((await call('PATCH', `/api/agents/${agent.id}`, { name: 'x' })).status).toBe(400);
  });

  it('changes the effort alone or with the model, and null goes back to the default', async () => {
    const agent = await newAgent();
    expect((await call('PATCH', `/api/agents/${agent.id}`, { effort: 'low' })).json).toMatchObject({ model: 'opus', effort: 'low' });
    expect((await call('PATCH', `/api/agents/${agent.id}`, { model: 'sonnet', effort: 'max' })).json).toMatchObject({ model: 'sonnet', effort: 'max' });
    expect((await call('PATCH', `/api/agents/${agent.id}`, { effort: null })).json).toMatchObject({ model: 'sonnet', effort: null });
    expect(board.getAgent(agent.id)?.effort).toBeNull();
    expect((await call('PATCH', `/api/agents/${agent.id}`, { effort: 'huge' })).status).toBe(400);
    expect((await call('PATCH', `/api/agents/${agent.id}`, {})).status).toBe(400);
  });
});

describe('without an engine', () => {
  it('has no Agent routes', async () => {
    const bare = await startServer({ board, port: 0 });
    try {
      const response = await fetch(`${bare.url}/api/agents`, { method: 'POST' });
      expect(response.status).toBe(404);
    } finally {
      await bare.close();
    }
  });
});
