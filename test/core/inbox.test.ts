import { describe, expect, it } from 'vitest';
import { inboxItems, mentionsHandle } from '../../src/core/inbox';
import type { Thread, ThreadId } from '../../src/core/model';

function thread(id: string, times: { seen?: string; mention?: string; turn?: string }): Thread {
  return {
    id: id as ThreadId,
    channelId: 'ch_1' as never,
    title: id,
    labels: {},
    createdBy: { kind: 'owner' },
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
    ownerSeenAt: times.seen ?? null,
    mentionAt: times.mention ?? null,
    yourTurnAt: times.turn ?? null,
    kind: 'note',
  };
}

describe('inboxItems', () => {
  it.each([
    ['nothing happened', [thread('a', {})], []],
    ['a Mention never seen', [thread('a', { mention: '010' })], [['a', 'mention', '010']]],
    ['a Mention after the Owner looked', [thread('a', { seen: '005', mention: '010' })], [['a', 'mention', '010']]],
    ['a Mention before the Owner looked', [thread('a', { seen: '010', mention: '005' })], []],
    ['a Mention at the very time the Owner looked', [thread('a', { seen: '010', mention: '010' })], []],
    ['Your turn never seen', [thread('a', { turn: '010' })], [['a', 'your-turn', '010']]],
    ['Your turn before the Owner looked', [thread('a', { seen: '011', turn: '010' })], []],
    ['both kinds in one Thread, newest first', [thread('a', { mention: '010', turn: '020' })], [['a', 'your-turn', '020'], ['a', 'mention', '010']]],
    ['one kind cleared and the other open', [thread('a', { seen: '015', mention: '010', turn: '020' })], [['a', 'your-turn', '020']]],
    [
      'several Threads, newest first',
      [thread('a', { mention: '010' }), thread('b', { turn: '030' }), thread('c', { mention: '020' })],
      [['b', 'your-turn', '030'], ['c', 'mention', '020'], ['a', 'mention', '010']],
    ],
  ])('%s', (_name, threads, expected) => {
    expect(inboxItems(threads).map((item) => [item.threadId, item.kind, item.at])).toEqual(expected);
  });
});

describe('mentionsHandle', () => {
  it.each<[string, string, string, boolean]>([
    ['the Handle alone', '@owner', '@owner', true],
    ['inside a sentence', 'I need a decision, @owner, on this.', '@owner', true],
    ['followed by a comma', '@owner, please look', '@owner', true],
    ['ending a sentence', 'Over to you @owner.', '@owner', true],
    ['in another case', 'Hey @OWNER', '@owner', true],
    ['a Handle in another case', 'Hey @owner', '@Owner', true],
    ['on its own line', 'Done.\n@owner\nThanks', '@owner', true],
    ['in bold', '**@owner**', '@owner', true],
    ['a longer word', 'ask @owners', '@owner', false],
    ['a longer word with a dash', 'ask @owner-ish', '@owner', false],
    ['a longer word with a dot and letters', 'ask @owner.name', '@owner', false],
    ['an email address', 'mail me@owner', '@owner', false],
    ['no @', 'the owner decides', '@owner', false],
    ['an empty Message', '', '@owner', false],
    ['a Handle with a dot', 'ping @the.boss now', '@the.boss', true],
    ['a dot in the Handle is not any character', 'ping @theXboss now', '@the.boss', false],
    ['a Handle with regex characters', 'ping @a+b now', '@a+b', true],
    ['a Handle with a dash', 'ping @big-boss.', '@big-boss', true],
    ['inside a fenced code block', 'Here:\n```\nnotify("@owner")\n```\nDone.', '@owner', false],
    ['inside inline code', 'Write `@owner` to ping', '@owner', false],
    ['in prose next to code', 'Run `npm test`, @owner', '@owner', true],
    ['inside a link', 'see https://example.com/@owner', '@owner', false],
    ['followed by a letter beyond ASCII', 'ask @owneré', '@owner', false],
  ])('%s', (_name, markdown, handle, expected) => {
    expect(mentionsHandle(markdown, handle)).toBe(expected);
  });
});
