// The model dropdown's value and what it stores.
import { describe, expect, it } from 'vitest';
import { modelChoiceFromModel, modelFromChoice, sameModelChoice } from '../../src/ui/board/modelChoice';

describe('modelChoiceFromModel', () => {
  it('maps null to Claude Code default', () => {
    expect(modelChoiceFromModel(null)).toEqual({ kind: 'default' });
    expect(modelChoiceFromModel('  ')).toEqual({ kind: 'default' });
  });

  it('maps the three names to themselves', () => {
    expect(modelChoiceFromModel('opus')).toEqual({ kind: 'named', name: 'opus' });
    expect(modelChoiceFromModel('sonnet')).toEqual({ kind: 'named', name: 'sonnet' });
    expect(modelChoiceFromModel('haiku')).toEqual({ kind: 'named', name: 'haiku' });
  });

  it('shows any other value as Other with the text filled in', () => {
    expect(modelChoiceFromModel('claude-opus-4-1')).toEqual({ kind: 'other', text: 'claude-opus-4-1' });
  });
});

describe('modelFromChoice', () => {
  it('sends null for Claude Code default', () => {
    expect(modelFromChoice({ kind: 'default' })).toBeNull();
  });

  it('sends the name or the trimmed typed text', () => {
    expect(modelFromChoice({ kind: 'named', name: 'haiku' })).toBe('haiku');
    expect(modelFromChoice({ kind: 'other', text: ' my-model ' })).toBe('my-model');
  });

  it('treats Other with no text as the default', () => {
    expect(modelFromChoice({ kind: 'other', text: '  ' })).toBeNull();
  });

  it('round-trips every stored model', () => {
    for (const model of [null, 'opus', 'sonnet', 'haiku', 'something-else']) {
      expect(modelFromChoice(modelChoiceFromModel(model))).toBe(model);
    }
  });
});

describe('sameModelChoice', () => {
  it('compares the choice the Owner sees', () => {
    expect(sameModelChoice({ kind: 'default' }, { kind: 'default' })).toBe(true);
    expect(sameModelChoice({ kind: 'named', name: 'opus' }, { kind: 'named', name: 'sonnet' })).toBe(false);
  });

  it('compares the resulting model, so Other typed as opus is the named opus', () => {
    expect(sameModelChoice({ kind: 'other', text: 'opus' }, { kind: 'named', name: 'opus' })).toBe(true);
    expect(sameModelChoice({ kind: 'other', text: ' opus ' }, modelChoiceFromModel('opus'))).toBe(true);
    expect(sameModelChoice({ kind: 'other', text: '' }, { kind: 'default' })).toBe(true);
    expect(sameModelChoice({ kind: 'other', text: 'opus' }, { kind: 'named', name: 'sonnet' })).toBe(false);
  });
});
