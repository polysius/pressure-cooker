import { describe, expect, it } from 'vitest';
import { resolveAgentChoice } from '../../src/core/agent-choice';

const settings = { defaultModel: 'opus', defaultEffort: 'xhigh' } as const;

describe('resolveAgentChoice', () => {
  it('falls back to the default settings when the request says nothing', () => {
    expect(resolveAgentChoice({}, settings)).toEqual({ model: 'opus', effort: 'xhigh' });
  });

  it('lets each field of the request win on its own', () => {
    expect(resolveAgentChoice({ model: 'sonnet' }, settings)).toEqual({ model: 'sonnet', effort: 'xhigh' });
    expect(resolveAgentChoice({ effort: 'low' }, settings)).toEqual({ model: 'opus', effort: 'low' });
    expect(resolveAgentChoice({ model: 'haiku', effort: 'max' }, settings)).toEqual({ model: 'haiku', effort: 'max' });
  });

  it('treats an explicit null as Claude Code\'s own default, not as a missing field', () => {
    expect(resolveAgentChoice({ model: null, effort: null }, settings)).toEqual({ model: null, effort: null });
    expect(resolveAgentChoice({ model: undefined, effort: undefined }, settings)).toEqual({ model: 'opus', effort: 'xhigh' });
  });
});
