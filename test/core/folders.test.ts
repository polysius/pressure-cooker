import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FolderStore, folderNameFrom, mentionedFolder, uniqueFolderName } from '../../src/core/folders';
import { newBoard, owner, testRootFolder } from './helpers';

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
