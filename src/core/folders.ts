// Folder names and the folders on disk. Pressure Cooker makes these in code, never with an Agent (ADR 0008).
import fs from 'node:fs';
import path from 'node:path';
import type { Board } from './board';
import { AGENT_NAME, type Channel } from './model';

const NAME_LIMIT = 40;
const EMPTY_NAME = 'thread';

// A mention starts at an @ that does not follow a word character, so `email@host` is not one.
// A folder name with whitespace or an @ is quoted: `@"My Project"`. A quote closes on its own line or not at all.
const QUOTED_MENTION = /(?<!\w)@"([^"\n]+)"/g;
// Anything up to the next whitespace, so `@me@work` is the folder `me@work`, not `me`.
const PLAIN_MENTION = /(?<!\w)@([^\s"]\S*)/g;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}'"]+$/;

// Characters Windows does not allow in a name, plus control characters. Tab, newline and the like are left for the
// whitespace rule, so they join words with a hyphen instead of gluing them together.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARACTERS = /[<>:"/\\|?*\u0000-\u0008\u000e-\u001f]/g;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

/** A folder name from a Channel's name or a Thread's first line. Mentions are dropped. See ADR 0008 for the rules. */
export function folderNameFrom(text: string): string {
  const cleaned = text
    .replace(/(?<!\w)@(?:"[^"\n]*"|\S+)/g, '')
    .toLowerCase()
    .replace(FORBIDDEN_CHARACTERS, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '');
  // Cut on characters, not UTF-16 code units, so an emoji is never split in half.
  const name = Array.from(cleaned).slice(0, NAME_LIMIT).join('').replace(/[. -]+$/, '');
  if (name === '') return EMPTY_NAME;
  // Windows reserves the name before its first dot, so `con.txt` is as bad as `con`.
  return WINDOWS_RESERVED.test(name.split('.')[0] ?? '') ? `${name}-folder` : name;
}

/** `base`, or `base-2`, `base-3` and so on, until the name is not in `taken`. Names compare without regard to case. */
export function uniqueFolderName(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((name) => name.toLowerCase()));
  let candidate = base;
  for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = `${base}-${n}`;
  return candidate;
}

/** The first @word, other than @janko, that names a folder in `existing`. Returns the folder's own spelling. */
export function mentionedFolder(markdown: string, existing: readonly string[]): string | null {
  for (const candidates of mentionCandidates(markdown)) {
    for (const candidate of candidates) {
      if (!candidate || candidate.toLowerCase() === AGENT_NAME) continue;
      const folder = existing.find((name) => name.toLowerCase() === candidate.toLowerCase());
      if (folder !== undefined) return folder;
    }
  }
  return null;
}

/**
 * Every mention in the order it was written, each as the names it may stand for. A quoted one is its text. A plain one
 * is the word, or the word without trailing punctuation. Both kinds are read, so a stray quote hides no later mention.
 */
function mentionCandidates(markdown: string): string[][] {
  const quoted = [...markdown.matchAll(QUOTED_MENTION)].map((match) => ({ at: match.index, names: [match[1] ?? ''] }));
  const plain = [...markdown.matchAll(PLAIN_MENTION)].map((match) => {
    const word = match[1] ?? '';
    return { at: match.index, names: [word, word.replace(TRAILING_PUNCTUATION, '')] };
  });
  return [...quoted, ...plain].sort((a, b) => a.at - b.at).map((mention) => mention.names);
}

/** The first non-empty line, which names a Thread's folder. */
export function firstLineOf(text: string): string {
  return text.split('\n').find((line) => line.trim() !== '')?.trim() ?? '';
}

// A drive path or a UNC share. A drive-relative `\\foo` is not one, though `path.isAbsolute` accepts it on Windows.
export function isFullPath(value: string): boolean {
  // A share's server name can't start with . or ?, which would make it a device path such as \\.\pipe or \\?\.
  const rooted = /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\/.?][^\\/]*[\\/][^\\/]+/.test(value);
  // Windows drops a trailing dot or space from a folder name, so a process can't be started in such a folder.
  const badName = value.split(/[\\/]/).some((name) => name !== '.' && name !== '..' && /[. ]$/.test(name));
  return rooted && !badName;
}

export const ROOT_NOT_FULL_PATH =
  'The root folder must be a full path on a drive, such as C:\\Pressure Cooker, or a network share, and no folder name in it may end with a dot or a space.';

/** A path as a key for comparing: resolved, without a trailing separator, and without regard to case. */
function pathKey(folder: string): string {
  // `fs.mkdirSync` reports the folder it made with the `\\?\` prefix on Windows: `\\?\C:\…` on a drive and
  // `\\?\UNC\server\share\…` on a network share.
  const plain = folder.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[A-Za-z]:)/, '');
  return path.resolve(plain).replace(/[\\/]+$/, '').toLowerCase();
}

function isInside(folder: string, parent: string): boolean {
  return pathKey(folder).startsWith(`${pathKey(parent)}${path.sep}`);
}

/** `folder` at the same place under `to`, or null when it is neither `from` nor inside it. Compares without regard to case. */
export function relocate(folder: string, from: string, to: string): string | null {
  if (pathKey(folder) === pathKey(from)) return to;
  return isInside(folder, from) ? path.join(to, path.resolve(folder).slice(path.resolve(from).length)) : null;
}

/** `folder` moved with the first of `folders` it is, or is inside. Null when none of them holds it. */
export function relocateWithin(folder: string, folders: readonly { from: string; to: string }[]): string | null {
  for (const pair of folders) {
    const moved = relocate(folder, pair.from, pair.to);
    if (moved !== null) return moved;
  }
  return null;
}

/** A move of the Channel folders from one root to another, planned before anything touches the disk. */
export interface RootMove {
  from: string;
  to: string;
  /** One per Channel folder that exists under `from`. */
  folders: { from: string; to: string }[];
}

export type RootMovePlan = { move: RootMove } | { refused: string };

/** Plans a move of the Channel folders from `from` to `to`, or says why it cannot be done. `exists` tells what is on disk. */
export function planRootMove(
  from: string,
  to: string,
  channels: readonly Pick<Channel, 'folderName'>[],
  exists: (folder: string) => boolean = fs.existsSync,
): RootMovePlan {
  const target = to.trim();
  if (!isFullPath(target)) return { refused: ROOT_NOT_FULL_PATH };
  if (pathKey(from) === pathKey(target)) return { refused: 'The new root folder is the current one.' };
  if (isInside(target, from) || isInside(from, target)) {
    return { refused: 'One root folder cannot be inside the other. Pick a folder outside the current root.' };
  }
  const taken = channels.find((channel) => exists(path.join(target, channel.folderName)));
  if (taken) return { refused: `The new root folder already has a folder or file named ${taken.folderName}.` };
  const folders = channels
    .map((channel) => ({ from: path.join(from, channel.folderName), to: path.join(target, channel.folderName) }))
    .filter((folder) => exists(folder.from));
  return { move: { from, to: target, folders } };
}

/** A move that did not complete. Whatever it had moved is back where it was, unless the message says otherwise. */
export class RootMoveError extends Error {}

/** What a finished `moveRoot` did, so `putBack` can undo it. */
export interface MovedRoot {
  move: RootMove;
  /** The first folder made for the new root, or null when it existed already. */
  firstCreated: string | null;
}

/** The sentence that says where folders are stuck after a put-back that failed. */
export function stillInNewRoot(newRoot: string, names: readonly string[]): string {
  return `These folders are still in ${newRoot}: ${names.join(', ')}.`;
}

type Rename = (from: string, to: string) => void;

function describeMoveFailure(folder: string, error: unknown): string {
  const code = error instanceof Error && 'code' in error ? String(error.code) : '';
  if (code === 'EXDEV') return 'Pressure Cooker can move folders only within one drive. Move them by hand, or keep them where they are.';
  if (code === 'EBUSY' || code === 'EPERM') return `${folder} is in use. Close what is using it and try again.`;
  const reason = error instanceof Error ? error.message : String(error);
  return `Could not move ${folder}: ${reason}`;
}

/**
 * The folders under the root folder. The root is read on every call, so a change in Settings takes effect at once.
 * Only `moveRoot` renames a folder, and only while no Agent runs: a running Claude Code session breaks if its folder moves.
 */
export class FolderStore {
  private readonly rootFolder: () => string;
  private readonly rename: Rename;

  /** `rename` is injectable so a test can fail one of the renames of a move. */
  constructor(rootFolder: () => string, rename: Rename = fs.renameSync) {
    this.rootFolder = rootFolder;
    this.rename = rename;
  }

  /**
   * Makes the new root and renames each Channel folder into it. If a step fails, what was moved is put back, what was
   * made is removed, and the error says why, and which folders could not be put back. A move across drives fails:
   * nothing is copied and deleted. Returns what `putBack` needs to undo the move.
   */
  moveRoot(move: RootMove): MovedRoot {
    let firstCreated: string | null;
    try {
      // The first folder it made, so a failed move can remove exactly the folders it added.
      firstCreated = fs.mkdirSync(move.to, { recursive: true }) ?? null;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new RootMoveError(`Could not make the new root folder ${move.to}: ${reason}`, { cause: error });
    }
    const moved: RootMove['folders'] = [];
    try {
      for (const folder of move.folders) {
        this.rename(folder.from, folder.to);
        moved.push(folder);
      }
    } catch (error) {
      const failed = move.folders[moved.length];
      const leftBehind = this.revert(moved, move.to, firstCreated);
      const message = describeMoveFailure(failed ? path.basename(failed.from) : move.from, error);
      throw new RootMoveError(leftBehind.length === 0 ? message : `${message} ${stillInNewRoot(move.to, leftBehind)}`, { cause: error });
    }
    return { move, firstCreated };
  }

  /**
   * Undoes a finished `moveRoot`: renames every folder back and removes the folders the move made. It never moves
   * anything forward again. Returns the names of the folders that would not go back and are still in the new root.
   */
  putBack({ move, firstCreated }: MovedRoot): string[] {
    return this.revert(move.folders, move.to, firstCreated);
  }

  /** Renames `moved` back, last first, then removes the new root folders that are empty. Returns the names left in the new root. */
  private revert(moved: RootMove['folders'], to: string, firstCreated: string | null): string[] {
    const leftBehind: string[] = [];
    for (const folder of [...moved].reverse()) {
      try {
        this.rename(folder.to, folder.from);
      } catch (error) {
        console.error(`Could not put back the folder ${folder.to}`, error);
        leftBehind.push(path.basename(folder.to));
      }
    }
    if (firstCreated !== null) removeEmptyFolders(to, firstCreated);
    return leftBehind;
  }

  channelFolder(channel: Pick<Channel, 'folderName'>): string {
    return path.join(this.rootFolder(), channel.folderName);
  }

  /** The folder names inside the Channel folder, sorted. A Channel folder that does not exist yet has none. */
  listFolders(channel: Pick<Channel, 'folderName'>): string[] {
    return this.readEntries(channel)
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  }

  /** Every name inside the Channel folder, files included. */
  private listEntries(channel: Pick<Channel, 'folderName'>): string[] {
    return this.readEntries(channel).map((entry) => entry.name);
  }

  private readEntries(channel: Pick<Channel, 'folderName'>): fs.Dirent[] {
    try {
      return fs.readdirSync(this.channelFolder(channel), { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  /** Makes the Channel folder, or adopts one of that name already on disk. */
  ensureChannelFolder(channel: Pick<Channel, 'folderName'>): string {
    const folder = this.channelFolder(channel);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  }

  /**
   * The folder for a Thread whose Agent is starting. A folder `text` @-mentions is adopted as it is.
   * Otherwise a folder is made, named from the first line of `nameFrom` and not clashing with the folders on disk
   * or with `takenByThreads`, the folder names other Threads of the Channel already use.
   *
   * `text` is the Owner's Message that starts the Agent. `nameFrom` is the Thread's first Message, and differs only
   * when a reply starts an Agent in a Note: the reply names the folder to adopt, and the Note's root names a new one.
   */
  folderForNewThread(
    channel: Pick<Channel, 'folderName'>,
    text: string,
    takenByThreads: readonly string[],
    nameFrom: string = text,
  ): string {
    const adopted = mentionedFolder(text, this.listFolders(channel));
    // A file of the same name blocks a new folder too, so every entry counts as taken, not only the folders.
    const name =
      adopted ?? uniqueFolderName(folderNameFrom(firstLineOf(nameFrom)), [...this.listEntries(channel), ...takenByThreads]);
    const folder = path.join(this.channelFolder(channel), name);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  }

  /**
   * Makes the root folder, every Channel folder and every Agent Thread's folder that is missing.
   * A folder it cannot make, such as one on a drive that is not there, is logged and skipped.
   */
  repair(board: Pick<Board, 'listChannels' | 'listThreads'>): void {
    const make = (folder: string) => {
      try {
        fs.mkdirSync(folder, { recursive: true });
      } catch (error) {
        console.error(`Could not make the folder ${folder}`, error);
      }
    };
    make(this.rootFolder());
    for (const channel of board.listChannels()) make(this.channelFolder(channel));
    for (const thread of board.listThreads()) {
      if (thread.kind === 'agent') make(thread.folder);
    }
  }
}

/** Removes `from` and then its parents up to and including `through`, stopping at the first one that is not empty. */
function removeEmptyFolders(from: string, through: string): void {
  let folder = from;
  for (;;) {
    // Never climb above the first folder the move made, whatever form its path was reported in.
    if (pathKey(folder) !== pathKey(through) && !isInside(folder, through)) return;
    try {
      fs.rmdirSync(folder);
    } catch {
      // Not empty, or not ours to remove: leave it and everything above it.
      return;
    }
    if (pathKey(folder) === pathKey(through)) return;
    const parent = path.dirname(folder);
    if (parent === folder) return;
    folder = parent;
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}
