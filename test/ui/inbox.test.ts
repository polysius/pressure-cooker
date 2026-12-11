import { describe, expect, it } from 'vitest';
import type { Thread, ThreadId, Timestamp } from '../../src/core/model';
import { inboxItems, shouldMarkSeen, type SeenCheck } from '../../src/ui/board/inbox';

const t = (n: number) => `2026-12-11T10:00:0${n}.000Z` as Timestamp;
const id = (s: string) => s as ThreadId;

function thread(name: string, times: { seen?: number; mention?: number; turn?: number }): Thread {
  return {
    id: id(name),
    ownerSeenAt: times.seen === undefined ? null : t(times.seen),
    mentionAt: times.mention === undefined ? null : t(times.mention),
    yourTurnAt: times.turn === undefined ? null : t(times.turn),
  } as Thread;
}

describe('inboxItems', () => {
  const cases: { name: string; threads: Thread[]; expected: [string, string][] }[] = [
    { name: 'nothing happened', threads: [thread('a', {})], expected: [] },
    { name: 'a Mention on a never-seen Thread', threads: [thread('a', { mention: 1 })], expected: [['a', 'mention']] },
    { name: 'Your turn on a never-seen Thread', threads: [thread('a', { turn: 1 })], expected: [['a', 'your-turn']] },
    { name: 'seen after the Mention clears it', threads: [thread('a', { mention: 1, seen: 2 })], expected: [] },
    { name: 'seen at the same time clears it', threads: [thread('a', { mention: 2, seen: 2 })], expected: [] },
    { name: 'a Mention after being seen is open', threads: [thread('a', { mention: 3, seen: 2 })], expected: [['a', 'mention']] },
    { name: 'each kind clears on its own time', threads: [thread('a', { mention: 1, turn: 3, seen: 2 })], expected: [['a', 'your-turn']] },
    { name: 'both kinds on one Thread give one item each, newest first', threads: [thread('a', { mention: 1, turn: 2 })], expected: [['a', 'your-turn'], ['a', 'mention']] },
    { name: 'items across Threads are newest first', threads: [thread('a', { turn: 1 }), thread('b', { mention: 3 }), thread('c', { turn: 2 })], expected: [['b', 'mention'], ['c', 'your-turn'], ['a', 'your-turn']] },
  ];
  it.each(cases)('$name', ({ threads, expected }) => {
    expect(inboxItems(threads).map((item) => [item.threadId, item.kind])).toEqual(expected);
  });
});

describe('shouldMarkSeen', () => {
  const ready: SeenCheck = { openThreadId: id('a'), threadPaneCollapsed: false, windowFocused: true, openItemThreadIds: new Set([id('a')]) };
  const cases: { name: string; change: Partial<SeenCheck>; expected: boolean }[] = [
    { name: 'open, expanded, focused, with an item', change: {}, expected: true },
    { name: 'no Thread open', change: { openThreadId: null }, expected: false },
    { name: 'pane collapsed', change: { threadPaneCollapsed: true }, expected: false },
    { name: 'window unfocused', change: { windowFocused: false }, expected: false },
    { name: 'the open Thread has no item', change: { openItemThreadIds: new Set([id('b')]) }, expected: false },
    { name: 'no items at all', change: { openItemThreadIds: new Set<ThreadId>() }, expected: false },
  ];
  it.each(cases)('$name', ({ change, expected }) => {
    expect(shouldMarkSeen({ ...ready, ...change })).toBe(expected);
  });

});
