// POST /api/settings/root against temp folders, with the Agent engine replaced by a recorder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
/** Runs inside `pause`, for a test that changes things during it. */
let duringPause: (() => void | Promise<void>) | null;
let resumeThrows: boolean;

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
        await duringPause?.();
        return pauseResult;
      },
      resume: () => {
        calls.push('resume');
        if (resumeThrows) throw new Error('could not start');
      },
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
  duringPause = null;
  resumeThrows = false;
  await startWith(scratch.folders);
});

afterEach(async () => {
  vi.restoreAllMocks();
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

  it('answers 409 when the engine refuses to pause, and resumes', async () => {
    pauseResult = false;
    expect((await moveTo(newRoot)).status).toBe(409);
    expect(calls).toEqual(['pause', 'resume']);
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
  it('leaves a Thread folder outside every Channel folder where it is, and reachable', async () => {
    const loose = path.join(scratch.root, 'loose', 'proj');
    fs.mkdirSync(loose, { recursive: true });
    fs.writeFileSync(path.join(loose, 'v1.txt'), 'old project');
    const agent = newAgent(scratch.board, channel.id, 'ada');
    (scratch.board as unknown as { db: import('node:sqlite').DatabaseSync }).db
      .prepare('update threads set folder = ? where id = ?')
      .run(loose, agent.threadId);

    const { status } = await moveTo(newRoot);

    expect(status).toBe(200);
    expect(threadFolder(agent.threadId)).toBe(loose);
    expect(fs.readFileSync(path.join(threadFolder(agent.threadId)!, 'v1.txt'), 'utf8')).toBe('old project');
  });

  it.each([
    ['inside a file', () => path.join(newRoot, '..', 'afile', 'root'), (dir: string) => fs.writeFileSync(path.join(dir, 'afile'), 'x')],
    ['an existing file', () => path.join(newRoot, '..', 'afile'), (dir: string) => fs.writeFileSync(path.join(dir, 'afile'), 'x')],
  ])('answers 500 with the reason when the new root is %s', async (_name, target, prepare) => {
    prepare(path.dirname(newRoot));
    const to = target();

    const { status, json } = await moveTo(to);

    expect(status).toBe(500);
    expect(json.error).toContain(`Could not make the new root folder ${to}: `);
    expect(fs.existsSync(path.join(scratch.root, 'build'))).toBe(true);
    expect(calls).toEqual(['pause', 'resume']);
  });

  it('answers 200 even when resuming an Agent throws', async () => {
    resumeThrows = true;
    const { status } = await moveTo(newRoot);
    expect(status).toBe(200);
    expect(scratch.board.getSettings().rootFolder).toBe(newRoot);
  });

  describe('when the Board does not take the move', () => {
    beforeEach(() => {
      vi.spyOn(scratch.board, 'applyRootMove').mockImplementation(() => {
        throw new Error('disk full');
      });
    });

    it('puts the folders back, removes what it made and says why', async () => {
      const deeper = path.join(newRoot, 'deeper');
      const { status, json } = await moveTo(deeper);

      expect(status).toBe(500);
      expect(json.error).toBe('Internal error');
      expect(fs.existsSync(path.join(scratch.root, 'build'))).toBe(true);
      expect(fs.existsSync(path.dirname(newRoot))).toBe(true);
      expect(fs.existsSync(newRoot)).toBe(false);
      expect(calls).toEqual(['pause', 'resume']);
    });

    it('names the folders that could not be put back, and moves nothing forward again', async () => {
      await server.close();
      const renames: string[] = [];
      let forward = true;
      const stuck = new FolderStore(
        () => scratch.board.getSettings().rootFolder,
        (from, to) => {
          renames.push(`${path.basename(from)}:${path.basename(path.dirname(from))}`);
          if (!forward) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
          fs.renameSync(from, to);
        },
      );
      await startWith(stuck);
      vi.spyOn(scratch.board, 'applyRootMove').mockImplementation(() => {
        forward = false;
        throw new Error('disk full');
      });

      const { status, json } = await moveTo(newRoot);

      expect(status).toBe(500);
      expect(json.error).toBe(`disk full These folders are still in ${newRoot}: build.`);
      expect(renames).toEqual([`build:${path.basename(scratch.root)}`, `build:${path.basename(newRoot)}`]);
      expect(fs.existsSync(path.join(newRoot, 'build'))).toBe(true);
    });
  });

  it('refuses to change the root in Settings during a move, and still saves other Settings', async () => {
    let patchRoot = 0;
    let patchOther = 0;
    duringPause = async () => {
      const patch = (body: object) =>
        fetch(`${server.url}/api/settings`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const rejected = await patch({ rootFolder: path.join(path.dirname(newRoot), 'other') });
      patchRoot = rejected.status;
      expect(((await rejected.json()) as any).error).toBe('The root folder is being moved.');
      patchOther = (await patch({ idleTimeoutMinutes: 7 })).status;
    };

    expect((await moveTo(newRoot)).status).toBe(200);

    expect(patchRoot).toBe(409);
    expect(patchOther).toBe(200);
    expect(scratch.board.getSettings().rootFolder).toBe(newRoot);
  });

  it('moves a Channel that was made while the processes were stopping', async () => {
    duringPause = () => {
      const made = scratch.board.createChannel({ name: 'late' });
      scratch.folders.ensureChannelFolder(made);
    };

    expect((await moveTo(newRoot)).status).toBe(200);

    expect(fs.existsSync(path.join(newRoot, 'late'))).toBe(true);
    expect(fs.existsSync(path.join(scratch.root, 'late'))).toBe(false);
  });

  it('resumes when pause rejects', async () => {
    await server.close();
    server = await startServer({
      board: scratch.board,
      folders: scratch.folders,
      port: 0,
      agents: {
        stop: () => {},
        end: () => {},
        pause: async () => {
          throw new Error('boom');
        },
        resume: () => calls.push('resume'),
      },
    });
    expect((await moveTo(newRoot)).status).toBe(500);
    expect(calls).toEqual(['resume']);
    expect(scratch.board.getSettings().rootFolder).toBe(scratch.root);
    // The lock is released too: a second try gets as far as the engine.
    expect((await moveTo(newRoot)).status).toBe(500);
  });

  it('answers 409 with the timeout text when the processes did not stop and no Agent is Working', async () => {
    pauseResult = false;
    const { status, json } = await moveTo(newRoot);
    expect(status).toBe(409);
    expect(json.error).toBe("Could not stop the Agents' processes in time. Try again.");
  });
});
