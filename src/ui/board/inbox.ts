// What the Owner's Inbox holds, worked out in the UI from the Threads in the snapshot. This mirrors the core's rule:
// a Mention or Your turn is open while its time is after the Owner last saw the Thread, or the Thread was never seen.
// Times are the server's ISO strings and are only compared with each other, never with the client's clock.
import type { Thread, ThreadId, Timestamp } from '../../core/model';

export type InboxItemKind = 'mention' | 'your-turn';

export interface InboxItem {
  threadId: ThreadId;
  kind: InboxItemKind;
  at: Timestamp;
}

function isOpen(at: Timestamp | null, seenAt: Timestamp | null): at is Timestamp {
  if (at === null) return false;
  return seenAt === null || at > seenAt;
}

/** At most one Mention and one Your turn per Thread, newest first. */
export function inboxItems(threads: readonly Thread[]): InboxItem[] {
  const items: InboxItem[] = [];
  for (const thread of threads) {
    if (isOpen(thread.mentionAt, thread.ownerSeenAt)) items.push({ threadId: thread.id, kind: 'mention', at: thread.mentionAt });
    if (isOpen(thread.yourTurnAt, thread.ownerSeenAt)) items.push({ threadId: thread.id, kind: 'your-turn', at: thread.yourTurnAt });
  }
  return items.toSorted((a, b) => b.at.localeCompare(a.at));
}

export function inboxLabel(kind: InboxItemKind): string {
  return kind === 'mention' ? 'Mention' : 'Your turn';
}

export interface SeenCheck {
  openThreadId: ThreadId | null;
  threadPaneCollapsed: boolean;
  windowFocused: boolean;
  openItemThreadIds: ReadonlySet<ThreadId>;
}

/** True only when the Owner can see the open Thread and it has an item to clear. */
export function shouldMarkSeen({ openThreadId, threadPaneCollapsed, windowFocused, openItemThreadIds }: SeenCheck): boolean {
  if (openThreadId === null || threadPaneCollapsed || !windowFocused) return false;
  return openItemThreadIds.has(openThreadId);
}
