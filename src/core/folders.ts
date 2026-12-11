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

/**
 * The folders under the root folder. The root is read on every call, so a change in Settings takes effect at once.
 * Nothing here deletes or renames a folder: a running Claude Code session breaks if its folder moves.
 */
export class FolderStore {
  private readonly rootFolder: () => string;

  constructor(rootFolder: () => string) {
    this.rootFolder = rootFolder;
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

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}
