// The Inbox in the UI: the core's rule for which items are open, plus the labels and when to tell the Board the
// Owner has seen a Thread. Times are the server's ISO strings and are only compared with each other.
import type { ThreadId } from '../../core/model';

// One rule for the server and the UI: the core's.
export { inboxItems, type InboxItem, type InboxItemKind } from '../../core/inbox';
import type { InboxItemKind } from '../../core/inbox';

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
