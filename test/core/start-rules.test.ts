import { describe, expect, it } from 'vitest';
import type { Author } from '../../src/core/model';
import { mentionsJanko, startsAgentOnNewThread, startsAgentOnReply } from '../../src/core/start-rules';

const owner: Author = { kind: 'owner' };
const agent: Author = { kind: 'agent', agentId: 'ag_1' as never };
const guest: Author = { kind: 'guest', guestId: 'gu_1' as never };
const app: Author = { kind: 'app' };

describe('mentionsJanko', () => {
  it.each([
    ['@janko', true],
    ['@janko look at this', true],
    ['hey @janko, look', true],
    ['@JANKO,', true],
    ['@Janko!', true],
    ['line one\n@janko', true],
    ['(@janko)', true],
    ['@jankos', false],
    ['@janko2', false],
    ['@janko_x', false],
    ['@janko-x', false],
    ['email@janko', false],
    ['email@janko.com', false],
    ['janko', false],
    ['@ janko', false],
    ['', false],
  ])('%j gives %s', (markdown, expected) => {
    expect(mentionsJanko(markdown)).toBe(expected);
  });
});

describe('who starts an Agent', () => {
  const authors: [string, Author][] = [['owner', owner], ['agent', agent], ['guest', guest], ['app', app]];

  it.each(authors)('a new Thread by the %s starts an Agent only for the Owner, and only with @janko', (name, author) => {
    expect(startsAgentOnNewThread(author, '@janko do it')).toBe(name === 'owner');
    expect(startsAgentOnNewThread(author, 'do it')).toBe(false);
    expect(startsAgentOnNewThread(author, '@jankos do it')).toBe(false);
  });

  describe('a reply', () => {
    it.each(authors)('by the %s starts an Agent in a Note only for the Owner, and only with @janko', (name, author) => {
      expect(startsAgentOnReply(author, { kind: 'note' }, '@janko do it')).toBe(name === 'owner');
      expect(startsAgentOnReply(author, { kind: 'note' }, 'do it')).toBe(false);
    });

    it('starts nothing in a Thread that already has an Agent, or in a Task', () => {
      expect(startsAgentOnReply(owner, { kind: 'agent' }, '@janko do it')).toBe(false);
      expect(startsAgentOnReply(owner, { kind: 'task' }, '@janko do it')).toBe(false);
    });
  });
});
