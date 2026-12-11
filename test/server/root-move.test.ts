// POST /api/settings/root against temp folders, with the Agent engine replaced by a recorder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FolderStore } from '../../src/core/folders';
import type { Channel } from '../../src/core/model';
import { startServer, type RunningServer } from '../../src/server/server';
import { newAgent } from '../core/helpers';
import { scratchBoard, type ScratchBoard } from './helpers';

let scratch: ScratchBoard;
let server: RunningServer;
let channel: Channel;
let newRoot: string;
let calls: string[];
let pauseResult: boolean;

async function startWith(folders: FolderStore) {
  server = await startServer({
    board: scratch.board,
    folders,
    port: 0,
    agents: {
      stop: () => {},
      end: () => {},
      pause: async () => {
        calls.push('pause');
        return pauseResult;
      },
      resume: () => calls.push('resume'),
    },
  });
}

beforeEach(async () => {
  scratch = scratchBoard();
  channel = scratch.board.createChannel({ name: 'build' });
  scratch.folders.ensureChannelFolder(channel);
  newRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-newroot-')), 'root');
  calls = [];
  pauseResult = true;
  await startWith(scratch.folders);
});

afterEach(async () => {
  await server.close();
  scratch.dispose();
  fs.rmSync(path.dirname(newRoot), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

async function moveTo(rootFolder: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${server.url}/api/settings/root`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ rootFolder }),
  });
  return { status: response.status, json: (await response.json()) as any };
}

/** An Agent whose Thread folder is inside the Channel folder, made on disk with a file in it. */
function agentWithFolder() {
  const agent = newAgent(scratch.board, channel.id, 'ada');
  const folder = scratch.folders.folderForNewThread(channel, '@janko work', []);
  (scratch.board as unknown as { db: import('node:sqlite').DatabaseSync }).db
    .prepare('update threads set folder = ? where id = ?')
    .run(folder, agent.threadId);
  fs.writeFileSync(path.join(folder, 'keep.txt'), 'mine');
  return { agent, folder };
}

const threadFolder = (threadId: string) => {
  const thread = scratch.board.listThreads().find((t) => t.id === threadId);
  return thread?.kind === 'agent' ? thread.folder : null;
};

describe('POST /api/settings/root', () => {
  it('moves the Channel folders, points the Threads at them and resumes the engine', async () => {
    const oldRoot = scratch.root;
    const { agent, folder } = agentWithFolder();

    const { status, json } = await moveTo(newRoot);

    expect(status).toBe(200);
    expect(json.rootFolder).toBe(newRoot);
    expect(scratch.board.getSettings().rootFolder).toBe(newRoot);
    expect(threadFolder(agent.threadId)).toBe(path.join(newRoot, path.relative(oldRoot, folder)));
    expect(fs.readFileSync(path.join(threadFolder(agent.threadId)!, 'keep.txt'), 'utf8')).toBe('mine');
    expect(fs.existsSync(path.join(oldRoot, 'build'))).toBe(false);
    expect(calls).toEqual(['pause', 'resume']);
  });

  it('answers 403 to anyone but the Owner', async () => {
    const guest = scratch.board.registerGuest('guest');
    const { status } = await moveTo(newRoot, { 'x-janko-as': guest.id });
    expect(status).toBe(403);
    expect(scratch.board.getSettings().rootFolder).toBe(scratch.root);
  });

  it('answers 409 while an Agent is Working, and moves nothing', async () => {
    const { agent } = agentWithFolder();
    scratch.board.setAgentStatus(agent.id, 'working');

    const { status, json } = await moveTo(newRoot);

    expect(status).toBe(409);
    expect(json.error).toBe('An Agent is Working. Wait until every Agent is Idle.');
    expect(fs.existsSync(path.join(scratch.root, 'build'))).toBe(true);
    expect(calls).toEqual([]);
  });

  it('answers 409 and resumes nothing when the engine refuses to pause', async () => {
    pauseResult = false;
    expect((await moveTo(newRoot)).status).toBe(409);
    expect(calls).toEqual(['pause']);
    expect(fs.existsSync(path.join(scratch.root, 'build'))).toBe(true);
  });

  it.each([
    ['the same root', () => scratch.root, /current one/],
    ['a root inside the old one', () => path.join(scratch.root, 'inner'), /inside the other/],
    ['a relative path', () => 'relative', /full path/],
  ])('answers 400 with the reason for %s', async (_name, target, reason) => {
    const { status, json } = await moveTo(target());
    expect(status).toBe(400);
    expect(json.error).toMatch(reason);
    expect(calls).toEqual([]);
  });

  it('answers 400 when the new root already has a folder named like a Channel folder', async () => {
    fs.mkdirSync(path.join(newRoot, 'build'), { recursive: true });
    const { status, json } = await moveTo(newRoot);
    expect(status).toBe(400);
    expect(json.error).toMatch(/named build/);
    expect(fs.existsSync(path.join(scratch.root, 'build'))).toBe(true);
  });

  it('answers 500 with the reason, puts the folders back, changes nothing and still resumes', async () => {
    await server.close();
    const busy = new FolderStore(
      () => scratch.board.getSettings().rootFolder,
      () => {
        throw Object.assign(new Error('locked'), { code: 'EBUSY' });
      },
    );
    await startWith(busy);
    const { agent, folder } = agentWithFolder();

    const { status, json } = await moveTo(newRoot);

    expect(status).toBe(500);
    expect(json.error).toBe('build is in use. Close what is using it and try again.');
    expect(scratch.board.getSettings().rootFolder).toBe(scratch.root);
    expect(threadFolder(agent.threadId)).toBe(folder);
    expect(fs.existsSync(path.join(folder, 'keep.txt'))).toBe(true);
    expect(calls).toEqual(['pause', 'resume']);
  });
});
