// The URL hash names the open Thread, so a reload keeps it and a notification click can open it.
import type { ThreadId } from '../../core/model';

const THREAD_ROUTE = /^#\/thread\/([^/]+)$/;

export function threadIdFromHash(hash: string): ThreadId | null {
  const match = THREAD_ROUTE.exec(hash);
  return match?.[1] ? (decodeURIComponent(match[1]) as ThreadId) : null;
}

export function hashForThread(threadId: ThreadId): string {
  return `#/thread/${encodeURIComponent(threadId)}`;
}
