// The Channel composer's model and effort follow the Settings defaults.
import { describe, expect, it } from 'vitest';
import { followDefaults } from '../../src/ui/board/composerChoice';

const defaults = { defaultModel: 'opus', defaultEffort: 'high' } as const;

describe('followDefaults', () => {
  it('starts from the Settings defaults', () => {
    expect(followDefaults(null, defaults)).toMatchObject({ model: { kind: 'named', name: 'opus' }, effort: 'high' });
  });

  it('keeps the Owner\'s choice while the defaults stay the same', () => {
    const started = followDefaults(null, defaults);
    const chosen = { ...started, model: { kind: 'named', name: 'haiku' } as const };
    expect(followDefaults(chosen, { ...defaults })).toBe(chosen);
  });

  it('resets to the new defaults when Settings change them', () => {
    const chosen = { ...followDefaults(null, defaults), model: { kind: 'named', name: 'haiku' } as const };
    expect(followDefaults(chosen, { defaultModel: 'sonnet', defaultEffort: 'high' })).toMatchObject({
      model: { kind: 'named', name: 'sonnet' },
      effort: 'high',
    });
    expect(followDefaults(chosen, { defaultModel: 'opus', defaultEffort: 'low' }).effort).toBe('low');
  });
});
