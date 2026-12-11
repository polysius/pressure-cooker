// The composer's @ list: which text the Owner is mentioning, what the list offers, and what each key does.
// Pure, so the rules are tested without a browser.

/** The name that starts an Agent. */
export const AGENT_MENTION = 'janko';

/** An `@word` being typed: `start` is the index of the `@`, `query` is what follows it up to the caret. */
export interface ActiveMention {
  start: number;
  query: string;
}

/** The mention the caret is inside, or null. The `@` must open a word, so an email address is not a mention. */
export function activeMention(text: string, caret: number): ActiveMention | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  return { start: caret - query.length - 1, query };
}

/** The names the list offers, @janko first, then the Channel's folders, that start with what was typed. Case is ignored. */
export function mentionOptions(folders: readonly string[], query: string): string[] {
  const wanted = query.toLowerCase();
  const names = [AGENT_MENTION, ...folders.filter((folder) => folder.toLowerCase() !== AGENT_MENTION)];
  return names.filter((name) => name.toLowerCase().startsWith(wanted));
}

export interface MentionKeyEvent {
  key: string;
  /** True while an input method (IME) is turning keystrokes into text. */
  isComposing: boolean;
}

export type MentionKeyAction = 'previous' | 'next' | 'pick' | 'close';

/** What a key does while the list is open, or null when the key is not the list's business. Enter picks and never sends. */
export function mentionKeyAction(event: MentionKeyEvent): MentionKeyAction | null {
  if (event.isComposing) return null;
  switch (event.key) {
    case 'ArrowUp':
      return 'previous';
    case 'ArrowDown':
      return 'next';
    case 'Enter':
    case 'Tab':
      return 'pick';
    case 'Escape':
      return 'close';
    default:
      return null;
  }
}

/** The highlighted row after Up or Down. It stops at the ends. */
export function moveHighlight(index: number, count: number, direction: 'previous' | 'next'): number {
  if (count === 0) return 0;
  return direction === 'next' ? Math.min(index + 1, count - 1) : Math.max(index - 1, 0);
}

/** The text with the mention replaced by `@name` and a space, and where the caret goes. */
export function insertMention(text: string, mention: ActiveMention, name: string): { text: string; caret: number } {
  const end = mention.start + 1 + mention.query.length;
  // A name with whitespace or an @ is quoted, so the server reads it as one name.
  const inserted = /[\s@]/.test(name) ? `@"${name}" ` : `@${name} `;
  return { text: text.slice(0, mention.start) + inserted + text.slice(end), caret: mention.start + inserted.length };
}
