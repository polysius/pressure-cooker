// The Agent routes and who may start an Agent, with the Agent engine replaced by a recorder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Board } from '../../src/core/board';
import type { AgentId, Channel } from '../../src/core/model';
import { startServer, type RunningServer } from '../../src/server/server';
import { newAgent } from '../core/helpers';
import { scratchBoard, type ScratchBoard } from './helpers';

let scratch: ScratchBoard;
let server: RunningServer;
let channel: Channel;
let calls: string[];

let board: Board;

beforeEach(async () => {
  scratch = scratchBoard();
  board = scratch.board;
  channel = scratch.board.createChannel({ name: 'build' });
  scratch.folders.ensureChannelFolder(channel);
  calls = [];
  server = await startServer({
    board: scratch.board,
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

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(server.url + route, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as any };
}

const channelFolder = () => scratch.folders.channelFolder(channel);

describe('POST /api/threads: who starts an Agent', () => {
  it("makes an Agent's Thread and its folder for an Owner Message with @janko", async () => {
    const { status, json } = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko Fix the login bug' });

    expect(status).toBe(201);
    const folder = path.join(channelFolder(), 'fix-the-login-bug');
    expect(json.thread).toMatchObject({ kind: 'agent', folder, channelId: channel.id });
    expect(fs.statSync(folder).isDirectory()).toBe(true);
    expect(json.messages).toHaveLength(1);
    expect(json.messages[0]).toMatchObject({ author: { kind: 'owner' }, body: { kind: 'text', markdown: '@janko Fix the login bug' } });

    const agent = board.getAgent(json.thread.agentId);
    expect(agent).toMatchObject({ name: 'janko', threadId: json.thread.id, startMessageId: json.messages[0].id });
    expect(board.pendingDeliveries(json.thread.agentId)).toHaveLength(1);
  });

  it('gives a second Thread of the same first line its own folder', async () => {
    const first = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko Fix the login bug' });
    const second = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko Fix the login bug' });
    expect(path.basename(first.json.thread.folder)).toBe('fix-the-login-bug');
    expect(path.basename(second.json.thread.folder)).toBe('fix-the-login-bug-2');
  });

  it('makes a Note without @janko, and no folder', async () => {
    const { status, json } = await call('POST', '/api/threads', { channelId: channel.id, markdown: 'Remember to fix the login bug' });
    expect(status).toBe(201);
    expect(json.thread.kind).toBe('note');
    expect(scratch.folders.listFolders(channel)).toEqual([]);
    expect(board.listAgents()).toEqual([]);
  });

  it('makes a Note when an Agent or a Guest writes @janko', async () => {
    const agent = newAgent(board, channel.id);
    const guest = (await call('POST', '/api/guests', { name: 'g' })).json;

    const fromAgent = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko help' }, { 'X-Janko-As': agent.id });
    const fromGuest = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko help' }, { 'X-Janko-As': guest.id });

    expect(fromAgent.json.thread.kind).toBe('note');
    expect(fromGuest.json.thread.kind).toBe('note');
    expect(board.listAgents()).toHaveLength(1);
    expect(scratch.folders.listFolders(channel)).toEqual([]);
  });

  it('adopts an existing folder named with @, and two Threads can share it', async () => {
    fs.mkdirSync(path.join(channelFolder(), 'doom'));
    const first = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko @doom add a new level' });
    const second = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko @DOOM fix the lighting' });

    const doom = path.join(channelFolder(), 'doom');
    expect(first.json.thread.folder).toBe(doom);
    expect(second.json.thread.folder).toBe(doom);
    expect(scratch.folders.listFolders(channel)).toEqual(['doom']);
  });

  it("takes the model and effort from Settings when the request leaves them out", async () => {
    board.updateSettings({ defaultModel: 'sonnet', defaultEffort: 'high' });
    const { json } = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko go' });
    expect(board.getAgent(json.thread.agentId)).toMatchObject({ model: 'sonnet', effort: 'high' });
  });

  it("reads a null model or effort as Claude Code's default, and a named one as sent", async () => {
    const nulls = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko one', model: null, effort: null });
    expect(board.getAgent(nulls.json.thread.agentId)).toMatchObject({ model: null, effort: null });

    const named = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko two', model: 'haiku', effort: 'max' });
    expect(board.getAgent(named.json.thread.agentId)).toMatchObject({ model: 'haiku', effort: 'max' });

    expect((await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko', effort: 'huge' })).status).toBe(400);
  });

  it('answers 404 for an unknown Channel and starts nothing', async () => {
    expect((await call('POST', '/api/threads', { channelId: 'ch_nope', markdown: '@janko go' })).status).toBe(404);
    expect(board.listAgents()).toEqual([]);
  });
});

describe('POST /api/threads/:id/messages: replies', () => {
  async function newNote(markdown = 'Fix the login flow') {
    return (await call('POST', '/api/threads', { channelId: channel.id, markdown })).json.thread;
  }

  it("starts an Agent when the Owner replies in a Note with @janko, naming the folder from the Note's first line", async () => {
    const note = await newNote();
    const { status, json } = await call('POST', `/api/threads/${note.id}/messages`, { markdown: '@janko take a look at this, please' });

    expect(status).toBe(201);
    const started = board.getThread(note.id);
    expect(started).toMatchObject({ kind: 'agent', folder: path.join(channelFolder(), 'fix-the-login-flow') });
    expect(fs.statSync(path.join(channelFolder(), 'fix-the-login-flow')).isDirectory()).toBe(true);
    const agent = board.getAgent((started as { agentId: AgentId }).agentId);
    expect(agent).toMatchObject({ threadId: note.id, startMessageId: json.id });
    expect(board.pendingDeliveries(agent!.id).map((p) => p.message.id)).toEqual([json.id]);
  });

  it('adopts a folder the reply names with @', async () => {
    fs.mkdirSync(path.join(channelFolder(), 'doom'));
    const note = await newNote();
    await call('POST', `/api/threads/${note.id}/messages`, { markdown: '@janko work in @doom' });
    expect(board.getThread(note.id)).toMatchObject({ kind: 'agent', folder: path.join(channelFolder(), 'doom') });
  });

  it("starts with Settings' model and effort", async () => {
    board.updateSettings({ defaultModel: 'haiku', defaultEffort: 'low' });
    const note = await newNote();
    await call('POST', `/api/threads/${note.id}/messages`, { markdown: '@janko go' });
    const thread = board.getThread(note.id) as { agentId: AgentId };
    expect(board.getAgent(thread.agentId)).toMatchObject({ model: 'haiku', effort: 'low' });
  });

  it('only posts when there is no @janko, when an Agent or a Guest writes it, or when the Thread has an Agent', async () => {
    const note = await newNote();
    const guest = (await call('POST', '/api/guests', { name: 'g' })).json;
    const agent = newAgent(board, channel.id);

    await call('POST', `/api/threads/${note.id}/messages`, { markdown: 'just a thought' });
    await call('POST', `/api/threads/${note.id}/messages`, { markdown: '@janko hi' }, { 'X-Janko-As': guest.id });
    await call('POST', `/api/threads/${note.id}/messages`, { markdown: '@janko hi' }, { 'X-Janko-As': agent.id });
    expect(board.getThread(note.id)?.kind).toBe('note');
    expect(board.listMessages(note.id)).toHaveLength(4);
  });

  it("delivers a reply in an Agent's Thread to its Agent, with or without @janko", async () => {
    const started = (await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko go' })).json;
    const agentId = started.thread.agentId as AgentId;
    board.markDeliveriesSent(agentId, [started.messages[0].id]);

    await call('POST', `/api/threads/${started.thread.id}/messages`, { markdown: 'and then?' });
    await call('POST', `/api/threads/${started.thread.id}/messages`, { markdown: '@janko and then?' });

    expect(board.pendingDeliveries(agentId)).toHaveLength(2);
    expect(board.listAgents()).toHaveLength(1);
  });

  it('answers 404 for an unknown Thread', async () => {
    expect((await call('POST', '/api/threads/th_nope/messages', { markdown: '@janko hi' })).status).toBe(404);
  });
});

describe('POST /api/threads/:id/fresh-session', () => {
  async function newAgentThread() {
    return (await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko go', model: 'sonnet', effort: 'low' })).json.thread;
  }

  it('stops the old Agent through the engine, then gives the Thread a new Agent that keeps the folder', async () => {
    const thread = await newAgentThread();
    const { status, json } = await call('POST', `/api/threads/${thread.id}/fresh-session`);

    expect(status).toBe(200);
    expect(calls).toEqual([`end ${thread.agentId}`]);
    expect(json).toMatchObject({ id: thread.id, kind: 'agent', folder: thread.folder });
    expect(json.agentId).not.toBe(thread.agentId);
    expect(board.getAgent(thread.agentId)?.status).toBe('ended');
    expect(board.getAgent(json.agentId)).toMatchObject({ model: 'sonnet', effort: 'low', startMessageId: null, status: 'idle' });
    expect(board.listMessages(thread.id).at(-1)?.body).toEqual({ kind: 'notice', text: 'Started a fresh session.' });
  });

  it('is for the Owner only', async () => {
    const thread = await newAgentThread();
    const guest = (await call('POST', '/api/guests', { name: 'g' })).json;
    expect((await call('POST', `/api/threads/${thread.id}/fresh-session`, undefined, { 'X-Janko-As': guest.id })).status).toBe(403);
    expect((await call('POST', `/api/threads/${thread.id}/fresh-session`, undefined, { 'X-Janko-As': thread.agentId })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('answers 409 for a Note or a Task, and 404 for an unknown Thread', async () => {
    const note = (await call('POST', '/api/threads', { channelId: channel.id, markdown: 'idea' })).json.thread;
    const task = board.createTask({ channelId: channel.id, author: { kind: 'owner' }, title: 'Deploy', markdown: 'x' });

    const forNote = await call('POST', `/api/threads/${note.id}/fresh-session`);
    expect(forNote).toMatchObject({ status: 409, json: { error: 'This Thread has no Agent.' } });
    expect((await call('POST', `/api/threads/${task.id}/fresh-session`)).status).toBe(409);
    expect((await call('POST', '/api/threads/th_nope/fresh-session')).status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe('GET /api/channels/:id/folders', () => {
  it("lists the Channel folder's folders, sorted", async () => {
    fs.mkdirSync(path.join(channelFolder(), 'zeta'));
    fs.mkdirSync(path.join(channelFolder(), 'alpha'));
    fs.writeFileSync(path.join(channelFolder(), 'not-a-folder.txt'), '');
    expect(await call('GET', `/api/channels/${channel.id}/folders`)).toEqual({ status: 200, json: { folders: ['alpha', 'zeta'] } });
  });

  it('lists nothing for a Channel whose folder is missing, and answers 404 for an unknown Channel', async () => {
    fs.rmSync(channelFolder(), { recursive: true });
    expect((await call('GET', `/api/channels/${channel.id}/folders`)).json).toEqual({ folders: [] });
    expect((await call('GET', '/api/channels/ch_nope/folders')).status).toBe(404);
  });
});

describe('Channels and their folders', () => {
  it('makes the Channel folder when the Channel is created', async () => {
    const { status, json } = await call('POST', '/api/channels', { name: 'Grill Me' });
    expect(status).toBe(201);
    expect(json.folderName).toBe('grill-me');
    expect(fs.statSync(path.join(scratch.root, 'grill-me')).isDirectory()).toBe(true);
  });

  it('creates the Channel even when its folder cannot be made, and logs it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A file where the root folder should be, so no folder can be made under it.
    const blocker = path.join(os.tmpdir(), `pressure-cooker-blocker-${process.pid}`);
    fs.writeFileSync(blocker, '');
    try {
      board.updateSettings({ rootFolder: blocker });
      const { status, json } = await call('POST', '/api/channels', { name: 'later' });
      expect(status).toBe(201);
      expect(board.getChannel(json.id)).not.toBeNull();
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
      fs.rmSync(blocker, { force: true });
    }
  });

  it('renames the label only, and refuses anything but a name', async () => {
    const renamed = await call('PATCH', `/api/channels/${channel.id}`, { name: 'ship' });
    expect(renamed).toMatchObject({ status: 200, json: { name: 'ship', folderName: 'build' } });
    expect((await call('PATCH', `/api/channels/${channel.id}`, { projectFolder: 'C:\\code' })).status).toBe(400);
    expect((await call('POST', '/api/channels', { name: 'x', starter: { command: '/x', model: null } })).status).toBe(400);
  });
});

describe('PATCH /api/settings: rootFolder', () => {
  it("makes the new root's Channel folders and leaves Threads where they are", async () => {
    const started = (await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko go' })).json.thread;
    const newRoot = path.join(scratch.root, 'elsewhere');

    const { status, json } = await call('PATCH', '/api/settings', { rootFolder: newRoot });

    expect(status).toBe(200);
    expect(json.rootFolder).toBe(newRoot);
    expect(fs.statSync(path.join(newRoot, 'build')).isDirectory()).toBe(true);
    expect(board.getThread(started.id)).toMatchObject({ folder: started.folder });
    expect(fs.existsSync(started.folder)).toBe(true);
  });

  it('puts new Threads under the new root', async () => {
    const newRoot = path.join(scratch.root, 'elsewhere');
    await call('PATCH', '/api/settings', { rootFolder: newRoot });
    const { json } = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko go' });
    expect(path.dirname(json.thread.folder)).toBe(path.join(newRoot, 'build'));
  });
});

describe('PATCH /api/settings: who and where', () => {
  it('refuses a caller that is not the Owner', async () => {
    const agent = newAgent(board, channel.id);
    const { status, json } = await call('PATCH', '/api/settings', { loopLimit: 3 }, { 'X-Janko-As': agent.id });
    expect(status).toBe(403);
    expect(json.error).toBe('Only the Owner can change Settings.');
    expect(board.getSettings().loopLimit).not.toBe(3);
  });
});

describe('a Thread folder that cannot be made', () => {
  it('answers 500 with the reason and saves no Message, for a new Thread', async () => {
    fs.rmSync(channelFolder(), { recursive: true, force: true });
    fs.writeFileSync(channelFolder(), 'a file where the Channel folder should be');

    const { status, json } = await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko go' });

    expect(status).toBe(500);
    expect(json.error).toMatch(/^Could not make the folder for this Thread: /);
    expect(board.listThreads()).toEqual([]);
  });

  it('answers the same for a reply that starts an Agent in a Note', async () => {
    const note = (await call('POST', '/api/threads', { channelId: channel.id, markdown: 'just a note' })).json.thread;
    fs.rmSync(channelFolder(), { recursive: true, force: true });
    fs.writeFileSync(channelFolder(), 'a file');

    const { status, json } = await call('POST', `/api/threads/${note.id}/messages`, { markdown: '@janko go' });

    expect(status).toBe(500);
    expect(json.error).toMatch(/^Could not make the folder for this Thread: /);
    expect(board.listMessages(note.id)).toHaveLength(1);
  });
});

describe('stop, end and model', () => {
  async function newThreadAgent() {
    return board.getAgent((await call('POST', '/api/threads', { channelId: channel.id, markdown: '@janko go' })).json.thread.agentId)!;
  }

  it('hands Stop and End to the engine', async () => {
    const agent = await newThreadAgent();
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

  it('has no route to create an Agent or to hand one off', async () => {
    const agent = await newThreadAgent();
    expect((await call('POST', '/api/agents', { name: 'a', channelId: channel.id, brief: 'x' })).status).toBe(404);
    expect((await call('GET', `/api/agents/${agent.id}/handoff`)).status).toBe(404);
  });

  it('changes the model, and null goes back to the default', async () => {
    const agent = await newThreadAgent();
    expect((await call('PATCH', `/api/agents/${agent.id}`, { model: 'sonnet' })).json).toMatchObject({ model: 'sonnet' });
    expect(board.getAgent(agent.id)?.model).toBe('sonnet');
    expect((await call('PATCH', `/api/agents/${agent.id}`, { model: null })).json).toMatchObject({ model: null });
    expect((await call('PATCH', `/api/agents/${agent.id}`, { model: 5 })).status).toBe(400);
    expect((await call('PATCH', `/api/agents/${agent.id}`, { name: 'x' })).status).toBe(400);
  });

  it('changes the effort alone or with the model, and null goes back to the default', async () => {
    const agent = await newThreadAgent();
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
    const bare = await startServer({ board: scratch.board, folders: scratch.folders, port: 0 });
    try {
      const response = await fetch(`${bare.url}/api/agents/ag_1/stop`, { method: 'POST' });
      expect(response.status).toBe(404);
    } finally {
      await bare.close();
    }
  });
});
