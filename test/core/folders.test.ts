import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FolderStore,
  folderNameFrom,
  isFullPath,
  mentionedFolder,
  planRootMove,
  relocate,
  RootMoveError,
  uniqueFolderName,
} from '../../src/core/folders';
import { newBoard, owner, testRootFolder } from './helpers';

describe('isFullPath', () => {
  it('takes a drive path or a network share', () => {
    for (const root of ['C:\\Pressure Cooker', 'D:/work', '\\\\server\\share', '\\\\server\\share\\pc']) expect(isFullPath(root)).toBe(true);
  });

  it('refuses a folder name ending with a dot or a space, which no process can work in', () => {
    for (const root of ['C:\\Root.', 'C:\\pre.\\new', 'C:\\Root ', 'C:\\a \\b', '\\\\server\\share.\\x']) expect(isFullPath(root)).toBe(false);
  });
});

describe('folderNameFrom', () => {
  it.each([
    ['Plain Name', 'plain-name'],
    ['  spaced   out \t name  ', 'spaced-out-name'],
    ['@janko Fix the login bug', 'fix-the-login-bug'],
    ['@janko look at @doom and fix it', 'look-at-and-fix-it'],
    ['@JANKO,', 'thread'],
    ['What is 5 > 3?', 'what-is-5-3'],
    ['a<b>c:d"e/f\\g|h?i*j', 'abcdefghij'],
    ['tab\there\nnew\u0001x', 'tab-here-newx'],
    ['name...', 'name'],
    ['name. . ', 'name'],
    ['-dashes-', 'dashes'],
    ['', 'thread'],
    ['   ', 'thread'],
    ['???', 'thread'],
    ['...', 'thread'],
    ['con', 'con-folder'],
    ['CON', 'con-folder'],
    ['con.txt', 'con.txt-folder'],
    ['nul', 'nul-folder'],
    ['prn', 'prn-folder'],
    ['aux', 'aux-folder'],
    ['com1', 'com1-folder'],
    ['LPT9', 'lpt9-folder'],
    ['com0', 'com0'],
    ['console', 'console'],
    ['connect.four', 'connect.four'],
    ['a.con', 'a.con'],
    ['Ünïcode Näme', 'ünïcode-näme'],
  ])('%j becomes %j', (text, expected) => {
    expect(folderNameFrom(text)).toBe(expected);
  });

  it('cuts to 40 characters, then trims what the cut left at the end', () => {
    expect(folderNameFrom('x'.repeat(100))).toBe('x'.repeat(40));
    expect(folderNameFrom(`${'x'.repeat(39)} tail`)).toBe('x'.repeat(39));
    expect(folderNameFrom(`${'x'.repeat(38)}.. tail`)).toBe('x'.repeat(38));
    expect(folderNameFrom(`${'ab '.repeat(30)}`).length).toBeLessThanOrEqual(40);
  });

  it('cuts on characters, so an emoji at the limit is not split', () => {
    const name = folderNameFrom(`${'x'.repeat(39)}🍳🍳`);
    expect(name).toBe(`${'x'.repeat(39)}🍳`);
    expect(name.isWellFormed()).toBe(true);
  });

  it('adds -folder after the cut, so the name stays reserved however long the rest is', () => {
    expect(folderNameFrom(`con.${'a'.repeat(60)}`)).toBe(`con.${'a'.repeat(36)}-folder`);
  });
});

describe('folderNameFrom with a quoted mention', () => {
  it('drops the quoted mention whole', () => {
    expect(folderNameFrom('@janko @"My Project" fix it')).toBe('fix-it');
  });
});

describe('uniqueFolderName', () => {
  it('keeps a free name and counts up from -2 otherwise', () => {
    expect(uniqueFolderName('doom', [])).toBe('doom');
    expect(uniqueFolderName('doom', ['other'])).toBe('doom');
    expect(uniqueFolderName('doom', ['doom'])).toBe('doom-2');
    expect(uniqueFolderName('doom', ['doom', 'doom-2'])).toBe('doom-3');
    expect(uniqueFolderName('doom', ['doom', 'doom-3'])).toBe('doom-2');
  });

  it('compares without regard to case', () => {
    expect(uniqueFolderName('doom', ['DOOM'])).toBe('doom-2');
    expect(uniqueFolderName('doom', ['Doom', 'DOOM-2'])).toBe('doom-3');
  });

  it('accepts any iterable', () => {
    expect(uniqueFolderName('doom', new Set(['doom']))).toBe('doom-2');
  });
});

describe('mentionedFolder', () => {
  const existing = ['doom', 'Personal Site', 'my.project'];

  it.each([
    ['@doom fix the menu', 'doom'],
    ['@janko work in @doom', 'doom'],
    ['@DOOM please', 'doom'],
    ['look at @doom, then stop', 'doom'],
    ['look at @doom.', 'doom'],
    ['(see @doom)', 'doom'],
    ['@my.project is the one', 'my.project'],
    ['@nope and then @doom', 'doom'],
    ['@janko', null],
    ['@Janko @JANKO', null],
    ['no mention of doom', null],
    ['@doomed', null],
    ['@Personal Site', null],
    ['email me@doom', null],
    ['', null],
  ])('%j finds %j', (markdown, expected) => {
    expect(mentionedFolder(markdown, existing)).toBe(expected);
  });

  it('takes the first mention that names a folder, in the folder\'s own spelling', () => {
    expect(mentionedFolder('@a @DOOM @my.project', ['my.project', 'Doom'])).toBe('Doom');
  });

  it('matches a quoted name with spaces, ignoring case', () => {
    expect(mentionedFolder('@janko @"personal site" fix it', existing)).toBe('Personal Site');
    expect(mentionedFolder('@"nope" @doom', existing)).toBe('doom');
    expect(mentionedFolder('@"Personal Site".', existing)).toBe('Personal Site');
  });

  it('never adopts a folder named janko', () => {
    expect(mentionedFolder('@janko', ['janko'])).toBeNull();
  });

  it('reads a name with an @ in it whole, quoted or not', () => {
    expect(mentionedFolder('@janko @me@work fix it', ['me', 'me@work'])).toBe('me@work');
    expect(mentionedFolder('@janko @"me@work" fix it', ['me', 'me@work'])).toBe('me@work');
    expect(mentionedFolder('@janko @@scope', ['scope', '@scope'])).toBe('@scope');
  });

  it('lets a quote that never closes on its line hide no later mention', () => {
    expect(mentionedFolder('@janko see @"x and @doom with "y"', ['doom'])).toBe('doom');
    expect(mentionedFolder('@janko @"open\n@doom', ['doom'])).toBe('doom');
  });
});

describe('FolderStore', () => {
  let root: string;
  let store: FolderStore;
  const channel = { folderName: 'personal' };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-folders-'));
    store = new FolderStore(() => root);
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const names = (folder: string) => fs.readdirSync(folder).sort();

  it('puts a Channel folder inside whatever root it is asked for now', () => {
    expect(store.channelFolder(channel)).toBe(path.join(root, 'personal'));
    const other = path.join(root, 'moved');
    store = new FolderStore(() => other);
    expect(store.channelFolder(channel)).toBe(path.join(other, 'personal'));
  });

  it('lists nothing for a Channel folder that does not exist yet', () => {
    expect(store.listFolders(channel)).toEqual([]);
  });

  it('lists the folders in a Channel folder, sorted, and leaves out files', () => {
    const folder = store.ensureChannelFolder(channel);
    fs.mkdirSync(path.join(folder, 'zeta'));
    fs.mkdirSync(path.join(folder, 'Alpha'));
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'x');
    expect(store.listFolders(channel)).toEqual(['Alpha', 'zeta']);
  });

  it('makes the Channel folder, and adopts one that is already there with its contents', () => {
    const folder = store.ensureChannelFolder(channel);
    expect(folder).toBe(path.join(root, 'personal'));
    expect(fs.statSync(folder).isDirectory()).toBe(true);

    fs.writeFileSync(path.join(folder, 'keep.txt'), 'mine');
    expect(store.ensureChannelFolder(channel)).toBe(folder);
    expect(fs.readFileSync(path.join(folder, 'keep.txt'), 'utf8')).toBe('mine');
  });

  describe('folderForNewThread', () => {
    it('makes a folder named from the first line and returns its path', () => {
      const folder = store.folderForNewThread(channel, '@janko Fix the login bug\nand then more', []);
      expect(folder).toBe(path.join(root, 'personal', 'fix-the-login-bug'));
      expect(fs.statSync(folder).isDirectory()).toBe(true);
    });

    it('skips blank lines to find the first line', () => {
      const folder = store.folderForNewThread(channel, '\n  \n@janko Second Line', []);
      expect(path.basename(folder)).toBe('second-line');
    });

    it('counts up past folders on disk and past the names other Threads use, ignoring case', () => {
      fs.mkdirSync(path.join(root, 'personal', 'Fix-It'), { recursive: true });
      const first = store.folderForNewThread(channel, '@janko fix it', ['fix-it-2']);
      expect(path.basename(first)).toBe('fix-it-3');
      const second = store.folderForNewThread(channel, '@janko fix it', ['fix-it-2', 'fix-it-3']);
      expect(path.basename(second)).toBe('fix-it-4');
    });

    it('gives a Thread whose text has no words the name thread', () => {
      expect(path.basename(store.folderForNewThread(channel, '@janko', []))).toBe('thread');
      expect(path.basename(store.folderForNewThread(channel, '@janko', ['thread']))).toBe('thread-2');
    });

    it('adopts a folder with spaces from a quoted mention', () => {
      const mine = path.join(root, 'personal', 'My Project');
      fs.mkdirSync(mine, { recursive: true });
      expect(store.folderForNewThread(channel, '@janko @"my project" fix it', [])).toBe(mine);
    });

    it('counts a file of the same name as taken', () => {
      const folder = store.ensureChannelFolder(channel);
      fs.writeFileSync(path.join(folder, 'fix-it'), 'a file');
      expect(path.basename(store.folderForNewThread(channel, '@janko fix it', []))).toBe('fix-it-2');
    });

    it('adopts an @-mentioned folder as it is, without making another or touching its contents', () => {
      const doom = path.join(root, 'personal', 'Doom');
      fs.mkdirSync(doom, { recursive: true });
      fs.writeFileSync(path.join(doom, 'main.c'), 'int main;');

      const folder = store.folderForNewThread(channel, '@janko @doom fix the menu', ['doom']);

      expect(folder).toBe(doom);
      expect(names(path.join(root, 'personal'))).toEqual(['Doom']);
      expect(names(doom)).toEqual(['main.c']);
    });

    it('adopts what a Note\'s start reply mentions, and names a new folder from the Note\'s root', () => {
      fs.mkdirSync(path.join(root, 'personal', 'doom'), { recursive: true });
      const reply = '@janko use @doom';
      const root1 = 'menu ideas';

      expect(store.folderForNewThread(channel, reply, [], root1)).toBe(path.join(root, 'personal', 'doom'));

      const fresh = store.folderForNewThread(channel, '@janko go on', [], root1);
      expect(path.basename(fresh)).toBe('menu-ideas');
      expect(names(path.join(root, 'personal'))).toEqual(['doom', 'menu-ideas']);
    });

    it('does not adopt a mention of a folder that does not exist, and makes a folder from the line', () => {
      const folder = store.folderForNewThread(channel, '@janko @ghost hello', []);
      expect(path.basename(folder)).toBe('hello');
      expect(names(path.join(root, 'personal'))).toEqual(['hello']);
    });
  });

  describe('repair', () => {
    function boardWithAgentThread(folder: string) {
      const board = newBoard();
      const general = board.createChannel({ name: 'general' });
      const personal = board.createChannel({ name: 'personal' });
      const { thread } = board.createAgentThread({ channelId: personal.id, markdown: '@janko hi', folder, model: null, effort: null });
      board.createThread({ channelId: general.id, author: owner, markdown: 'a note, which has no folder' });
      return { board, thread };
    }

    it('makes the root, every Channel folder and every Agent Thread folder that is missing', () => {
      const threadFolder = path.join(root, 'personal', 'hi');
      const { board } = boardWithAgentThread(threadFolder);
      fs.rmSync(root, { recursive: true });

      store.repair(board);

      expect(names(root)).toEqual(['general', 'personal']);
      expect(names(path.join(root, 'personal'))).toEqual(['hi']);
    });

    it('never deletes or renames what is there', () => {
      const threadFolder = path.join(root, 'personal', 'hi');
      const { board } = boardWithAgentThread(threadFolder);
      fs.mkdirSync(path.join(root, 'stranger', 'inside'), { recursive: true });
      fs.mkdirSync(threadFolder, { recursive: true });
      fs.writeFileSync(path.join(threadFolder, 'work.md'), 'mine');

      store.repair(board);
      store.repair(board);

      expect(names(root)).toEqual(['general', 'personal', 'stranger']);
      expect(fs.readFileSync(path.join(threadFolder, 'work.md'), 'utf8')).toBe('mine');
      expect(names(path.join(root, 'stranger'))).toEqual(['inside']);
    });

    it('logs a folder it cannot make and goes on with the rest', () => {
      // A folder named by a file cannot be made, the same way a missing drive cannot be.
      const blocker = path.join(root, 'blocked');
      fs.writeFileSync(blocker, 'a file');
      const { board } = boardWithAgentThread(path.join(blocker, 'inside'));
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(() => store.repair(board)).not.toThrow();

      expect(logged).toHaveBeenCalledTimes(1);
      expect(String(logged.mock.calls[0]?.[0])).toContain(path.join(blocker, 'inside'));
      expect(names(root)).toEqual(['blocked', 'general', 'personal']);
    });

    it('does not touch the default root a test Board names', () => {
      // The Board's own default is only a string until something makes the folder.
      expect(newBoard().getSettings().rootFolder).toBe(testRootFolder);
      expect(fs.existsSync(testRootFolder)).toBe(false);
    });
  });
});

describe('planRootMove', () => {
  const channels = [{ folderName: 'general' }, { folderName: 'build' }, { folderName: 'idle' }];
  const existing = (...folders: string[]) => (folder: string) => folders.includes(folder);
  const refusal = (plan: ReturnType<typeof planRootMove>) => ('refused' in plan ? plan.refused : null);

  it('plans one move per Channel folder that exists under the old root', () => {
    const plan = planRootMove('C:\\old', 'C:\\new', channels, existing('C:\\old\\general', 'C:\\old\\build'));
    expect(plan).toEqual({
      move: {
        from: 'C:\\old',
        to: 'C:\\new',
        folders: [
          { from: 'C:\\old\\general', to: 'C:\\new\\general' },
          { from: 'C:\\old\\build', to: 'C:\\new\\build' },
        ],
      },
    });
  });

  it('refuses the same root, with or without case or a trailing separator', () => {
    expect(refusal(planRootMove('C:\\Old', 'c:\\old\\', channels, existing()))).toMatch(/current one/);
  });

  it('refuses a root inside the other, either way round', () => {
    expect(refusal(planRootMove('C:\\old', 'C:\\OLD\\inner', channels, existing()))).toMatch(/inside the other/);
    expect(refusal(planRootMove('C:\\old\\inner', 'C:\\old', channels, existing()))).toMatch(/inside the other/);
    expect(planRootMove('C:\\old', 'C:\\older', channels, existing())).toHaveProperty('move');
  });

  it('refuses a root that is not a full drive path or share', () => {
    expect(refusal(planRootMove('C:\\old', 'relative\\place', channels, existing()))).toMatch(/full path/);
    expect(refusal(planRootMove('C:\\old', '\\\\.\\pipe\\x', channels, existing()))).toMatch(/full path/);
    expect(planRootMove('C:\\old', '\\\\server\\share\\root', channels, existing())).toHaveProperty('move');
  });

  it('refuses a new root that already holds a folder or file with a Channel folder name', () => {
    expect(refusal(planRootMove('C:\\old', 'C:\\new', channels, existing('C:\\new\\build')))).toMatch(/named build/);
  });
});

describe('relocate', () => {
  it('moves a folder from under the old root to the same place under the new one, ignoring case', () => {
    expect(relocate('C:\\OLD\\general\\fix', 'c:\\old', 'D:\\new')).toBe('D:\\new\\general\\fix');
  });

  it('leaves a folder that is outside the old root, even one that shares its prefix', () => {
    expect(relocate('C:\\older\\fix', 'C:\\old', 'D:\\new')).toBeNull();
  });
});

describe('relocate at the folder itself', () => {
  it('moves the folder itself, with either slash', () => {
    expect(relocate('C:/OLD/build', 'c:\\old\\build', 'D:\\new\\build')).toBe('D:\\new\\build');
  });
});

describe('FolderStore.moveRoot', () => {
  let base: string;
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-move-'));
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  function layout(names: string[]) {
    const from = path.join(base, 'old');
    const to = path.join(base, 'new');
    for (const name of names) fs.mkdirSync(path.join(from, name, 'thread'), { recursive: true });
    return { from, to, folders: names.map((name) => ({ from: path.join(from, name), to: path.join(to, name) })) };
  }

  it('renames every Channel folder under the new root, keeping what is inside', () => {
    const move = layout(['a', 'b']);
    new FolderStore(() => move.from).moveRoot(move);
    expect(fs.readdirSync(move.to).sort()).toEqual(['a', 'b']);
    expect(fs.existsSync(path.join(move.to, 'a', 'thread'))).toBe(true);
    expect(fs.readdirSync(move.from)).toEqual([]);
  });

  it('puts back the folders it moved, in reverse order, when the second of three renames fails', () => {
    const move = layout(['a', 'b', 'c']);
    const calls: string[] = [];
    const rename = (from: string, to: string) => {
      calls.push(`${path.basename(from)}->${path.basename(path.dirname(to))}`);
      if (path.basename(from) === 'b') throw Object.assign(new Error('nope'), { code: 'EIO' });
      fs.renameSync(from, to);
    };

    expect(() => new FolderStore(() => move.from, rename).moveRoot(move)).toThrow(RootMoveError);

    expect(fs.readdirSync(move.from).sort()).toEqual(['a', 'b', 'c']);
    expect(fs.existsSync(move.to)).toBe(false);
    expect(calls).toEqual(['a->new', 'b->new', 'a->old']);
  });

  it.each([
    ['EXDEV', 'Pressure Cooker can move folders only within one drive. Move them by hand, or keep them where they are.'],
    ['EBUSY', 'b is in use. Close what is using it and try again.'],
    ['EPERM', 'b is in use. Close what is using it and try again.'],
    ['EIO', 'Could not move b: nope'],
  ])('reports %s in words', (code, message) => {
    const move = layout(['a', 'b']);
    const rename = (from: string, to: string) => {
      if (path.basename(from) === 'b') throw Object.assign(new Error('nope'), { code });
      fs.renameSync(from, to);
    };
    expect(() => new FolderStore(() => move.from, rename).moveRoot(move)).toThrow(message);
  });

  it('keeps a new root it did not make', () => {
    const move = layout(['a']);
    fs.mkdirSync(move.to);
    const rename = () => {
      throw Object.assign(new Error('x'), { code: 'EBUSY' });
    };
    expect(() => new FolderStore(() => move.from, rename).moveRoot(move)).toThrow();
    expect(fs.existsSync(move.to)).toBe(true);
  });

  it('says why a new root that cannot be made cannot be made', () => {
    const move = layout(['a']);
    fs.writeFileSync(path.join(base, 'file'), 'x');
    const store = new FolderStore(() => move.from);
    const inside = { ...move, to: path.join(base, 'file', 'root') };
    expect(() => store.moveRoot(inside)).toThrow(RootMoveError);
    expect(() => store.moveRoot(inside)).toThrow(`Could not make the new root folder ${inside.to}: `);
    const onFile = { ...move, to: path.join(base, 'file') };
    expect(() => store.moveRoot(onFile)).toThrow(`Could not make the new root folder ${onFile.to}: `);
    expect(fs.existsSync(path.join(move.from, 'a'))).toBe(true);
  });

  it('removes the folders it made, and only those, when the move fails', () => {
    const move = layout(['a']);
    const deeper = { ...move, to: path.join(base, 'new', 'deeper'), folders: [{ from: path.join(move.from, 'a'), to: path.join(base, 'new', 'deeper', 'a') }] };
    const rename = () => {
      throw Object.assign(new Error('x'), { code: 'EBUSY' });
    };
    expect(() => new FolderStore(() => move.from, rename).moveRoot(deeper)).toThrow();
    expect(fs.existsSync(path.join(base, 'new', 'deeper'))).toBe(false);
    expect(fs.existsSync(path.join(base, 'new'))).toBe(false);
  });

  it('keeps a made folder above the first one it made, and one that is not empty', () => {
    const move = layout(['a']);
    fs.mkdirSync(path.join(base, 'new'));
    const deeper = { ...move, to: path.join(base, 'new', 'deeper'), folders: [{ from: path.join(move.from, 'a'), to: path.join(base, 'new', 'deeper', 'a') }] };
    const rename = () => {
      fs.writeFileSync(path.join(deeper.to, 'stray.txt'), 'x');
      throw Object.assign(new Error('x'), { code: 'EBUSY' });
    };
    expect(() => new FolderStore(() => move.from, rename).moveRoot(deeper)).toThrow();
    expect(fs.existsSync(path.join(base, 'new'))).toBe(true);
    expect(fs.existsSync(path.join(deeper.to, 'stray.txt'))).toBe(true);
  });

  it('names the folders that could not be put back when a forward move fails', () => {
    const move = layout(['a', 'b', 'c']);
    const rename = (from: string, to: string) => {
      if (path.basename(from) === 'c' || (path.basename(to) === 'a' && path.basename(path.dirname(to)) === 'old')) throw Object.assign(new Error('nope'), { code: 'EIO' });
      fs.renameSync(from, to);
    };
    expect(() => new FolderStore(() => move.from, rename).moveRoot(move)).toThrow(
      `Could not move c: nope These folders are still in ${move.to}: a.`,
    );
    expect(fs.readdirSync(move.from).sort()).toEqual(['b', 'c']);
    expect(fs.readdirSync(move.to)).toEqual(['a']);
  });

  describe('putBack', () => {
    it('renames the folders back and removes the root it made', () => {
      const move = layout(['a', 'b']);
      const store = new FolderStore(() => move.from);
      const moved = store.moveRoot(move);
      expect(store.putBack(moved)).toEqual([]);
      expect(fs.readdirSync(move.from).sort()).toEqual(['a', 'b']);
      expect(fs.existsSync(move.to)).toBe(false);
    });

    it('collects the folders that would not go back, and never moves anything forward again', () => {
      const move = layout(['a', 'b']);
      const calls: string[] = [];
      let putting = false;
      const rename = (from: string, to: string) => {
        calls.push(`${path.basename(from)}:${path.basename(path.dirname(from))}->${path.basename(path.dirname(to))}`);
        if (putting && path.basename(from) === 'b') throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        fs.renameSync(from, to);
      };
      const store = new FolderStore(() => move.from, rename);
      const moved = store.moveRoot(move);
      putting = true;
      calls.length = 0;

      expect(store.putBack(moved)).toEqual(['b']);

      expect(calls).toEqual(['b:new->old', 'a:new->old']);
      expect(fs.readdirSync(move.to)).toEqual(['b']);
      expect(fs.readdirSync(move.from)).toEqual(['a']);
    });

    it('never removes an empty folder above the first one the move made', () => {
      // An empty folder the Owner had, with the new root made under it. If the first made folder is reported in a form
      // the cleanup does not recognise, it must stop at once rather than climb into the Owner's folders.
      const owners = path.join(base, 'owners-empty');
      const to = path.join(owners, 'new', 'root');
      fs.mkdirSync(to, { recursive: true });
      const store = new FolderStore(() => path.join(base, 'old'));
      store.putBack({ move: { from: path.join(base, 'old'), to, folders: [] }, firstCreated: path.join(base, 'unrelated') });
      expect(fs.existsSync(owners)).toBe(true);
      expect(fs.existsSync(to)).toBe(true);
    });

    it('climbs only up to the first folder the move made, even when it is reported with the \\\\?\\ prefix', () => {
      const owners = path.join(base, 'owners-empty-2');
      fs.mkdirSync(owners);
      const firstCreated = path.join(owners, 'new');
      const to = path.join(firstCreated, 'root');
      fs.mkdirSync(to, { recursive: true });
      const store = new FolderStore(() => path.join(base, 'old'));
      const reported = process.platform === 'win32' ? `\\\\?\\${firstCreated}` : firstCreated;
      store.putBack({ move: { from: path.join(base, 'old'), to, folders: [] }, firstCreated: reported });
      expect(fs.existsSync(firstCreated)).toBe(false);
      expect(fs.existsSync(owners)).toBe(true);
    });
  });
});
