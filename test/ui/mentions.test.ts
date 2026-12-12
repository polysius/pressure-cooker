// The composer's @ list: the mention being typed, what the list offers and what each key does.
import { describe, expect, it } from 'vitest';
import {
  activeMention,
  insertMention,
  mentionKeyAction,
  mentionOptions,
  moveHighlight,
} from '../../src/ui/board/mentions';
import { mentionedFolder } from '../../src/core/folders';

describe('activeMention', () => {
  it('finds the @ the caret is inside', () => {
    expect(activeMention('hello @ja', 9)).toEqual({ start: 6, query: 'ja' });
    expect(activeMention('@', 1)).toEqual({ start: 0, query: '' });
  });

  it('reads only up to the caret', () => {
    expect(activeMention('hi @janko', 6)).toEqual({ start: 3, query: 'ja' });
  });

  it('finds a mention on a later line', () => {
    expect(activeMention('first\n@jan', 10)).toEqual({ start: 6, query: 'jan' });
  });

  it('is not a mention once a space follows, or inside an email address', () => {
    expect(activeMention('@janko ', 7)).toBeNull();
    expect(activeMention('mail me at a@b', 14)).toBeNull();
    expect(activeMention('no mention', 10)).toBeNull();
  });
});

describe('mentionOptions', () => {
  const folders = ['api-docs', 'Website', 'janko-notes'];

  it('offers @janko first, then every folder, for a bare @', () => {
    expect(mentionOptions(folders, '')).toEqual(['janko', 'api-docs', 'Website', 'janko-notes']);
  });

  it('filters by what follows the @, ignoring case', () => {
    expect(mentionOptions(folders, 'web')).toEqual(['Website']);
    expect(mentionOptions(folders, 'JAN')).toEqual(['janko', 'janko-notes']);
  });

  it('offers nothing when nothing matches', () => {
    expect(mentionOptions(folders, 'zzz')).toEqual([]);
  });

  it('lists @janko once even when a folder has that name', () => {
    expect(mentionOptions(['Janko'], '')).toEqual(['janko']);
  });
});

describe('mentionKeyAction', () => {
  const press = (key: string, isComposing = false) => mentionKeyAction({ key, isComposing });

  it('moves with the arrow keys', () => {
    expect(press('ArrowUp')).toBe('previous');
    expect(press('ArrowDown')).toBe('next');
  });

  it('picks on Enter and Tab, so Enter does not send', () => {
    expect(press('Enter')).toBe('pick');
    expect(press('Tab')).toBe('pick');
  });

  it('closes on Escape', () => {
    expect(press('Escape')).toBe('close');
  });

  it('leaves other keys and IME composition alone', () => {
    expect(press('a')).toBeNull();
    expect(press('Enter', true)).toBeNull();
  });
});

describe('moveHighlight', () => {
  it('stops at both ends', () => {
    expect(moveHighlight(0, 3, 'previous')).toBe(0);
    expect(moveHighlight(0, 3, 'next')).toBe(1);
    expect(moveHighlight(2, 3, 'next')).toBe(2);
    expect(moveHighlight(0, 0, 'next')).toBe(0);
  });
});

describe('insertMention', () => {
  it('replaces the typed part with the name and a space, and puts the caret after it', () => {
    const mention = activeMention('ask @ja', 7)!;
    expect(insertMention('ask @ja', mention, 'janko')).toEqual({ text: 'ask @janko ', caret: 11 });
  });

  it('quotes a name with whitespace, and the server reads it back as that folder', () => {
    const mention = activeMention('ask @My', 7)!;
    expect(insertMention('ask @me', mention, 'me@work').text).toBe('ask @"me@work" ');
    const { text, caret } = insertMention('ask @My', mention, 'My Project');
    expect(text).toBe('ask @"My Project" ');
    expect(caret).toBe(text.length);
    expect(mentionedFolder(text, ['My Project'])).toBe('My Project');
  });

  it('keeps the text after the caret', () => {
    const mention = activeMention('@we later', 3)!;
    expect(insertMention('@we later', mention, 'Website')).toEqual({ text: '@Website  later', caret: 9 });
  });
});
