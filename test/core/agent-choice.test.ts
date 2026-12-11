import { describe, expect, it } from 'vitest';
import { resolveAgentChoice } from '../../src/core/agent-choice';
import { defaultSettings, type Starter } from '../../src/core/model';

const settings = { ...defaultSettings, defaultModel: 'opus', defaultEffort: 'xhigh' as const };
const starter = (model: string | null, effort: Starter['effort']): Starter => ({ command: '/x', model, effort });

describe('resolveAgentChoice', () => {
  it('uses the default settings when neither the request nor a Starter says', () => {
    expect(resolveAgentChoice({}, null, settings)).toEqual({ model: 'opus', effort: 'xhigh' });
    expect(resolveAgentChoice({}, starter(null, null), settings)).toEqual({ model: 'opus', effort: 'xhigh' });
  });

  it("uses the Starter's values over the default settings", () => {
    expect(resolveAgentChoice({}, starter('sonnet', 'low'), settings)).toEqual({ model: 'sonnet', effort: 'low' });
  });

  it('resolves model and effort separately', () => {
    expect(resolveAgentChoice({}, starter('sonnet', null), settings)).toEqual({ model: 'sonnet', effort: 'xhigh' });
    expect(resolveAgentChoice({}, starter(null, 'max'), settings)).toEqual({ model: 'opus', effort: 'max' });
  });

  it('lets the request win over the Starter and the settings', () => {
    const requested = { model: 'haiku', effort: 'medium' as const };
    expect(resolveAgentChoice(requested, starter('sonnet', 'low'), settings)).toEqual(requested);
  });

  it("keeps an explicit null from the request as Claude Code's default", () => {
    expect(resolveAgentChoice({ model: null, effort: null }, starter('sonnet', 'low'), settings)).toEqual({
      model: null,
      effort: null,
    });
    expect(resolveAgentChoice({ model: null }, null, settings)).toEqual({ model: null, effort: 'xhigh' });
  });

  it('treats undefined like a field left out', () => {
    expect(resolveAgentChoice({ model: undefined, effort: undefined }, null, settings)).toEqual({
      model: 'opus',
      effort: 'xhigh',
    });
  });
});
