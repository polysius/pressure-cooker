// The Inbox: what needs the Owner. It is derived from three times on each Thread, never stored as rows of its own.
import type { Thread, ThreadId, Timestamp } from './model';

export type InboxItemKind = 'mention' | 'your-turn';

export interface InboxItem {
  threadId: ThreadId;
  kind: InboxItemKind;
  at: Timestamp;
}

/** True when `at` happened and the Owner has not had the Thread open since. Timestamps are ISO strings, so they compare as text. */
function isOpen(at: Timestamp | null, ownerSeenAt: Timestamp | null): at is Timestamp {
  return at !== null && (ownerSeenAt === null || at > ownerSeenAt);
}

/** The open items of every Thread, newest first. A Thread has at most one Mention and one Your turn. */
export function inboxItems(threads: readonly Thread[]): InboxItem[] {
  const items: InboxItem[] = [];
  for (const thread of threads) {
    if (isOpen(thread.mentionAt, thread.ownerSeenAt)) items.push({ threadId: thread.id, kind: 'mention', at: thread.mentionAt });
    if (isOpen(thread.yourTurnAt, thread.ownerSeenAt)) items.push({ threadId: thread.id, kind: 'your-turn', at: thread.yourTurnAt });
  }
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/**
 * Whether the Message writes the Handle as a whole word, ignoring case: `@owner,` does and `@owners` does not.
 * Code is not prose, so the Handle inside a fenced block or inline code doesn't count, nor does one inside a link.
 */
export function mentionsHandle(markdown: string, handle: string): boolean {
  const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A Handle may contain `.` and `-`, so a trailing `.` ends a sentence but `.x` continues the word.
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_/])${escaped}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_-])`, 'iu');
  return pattern.test(withoutCode(markdown));
}

/** The Message without fenced code blocks and inline code spans. */
function withoutCode(markdown: string): string {
  return markdown.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, ' ').replace(/`[^`\n]*`/g, ' ');
}
