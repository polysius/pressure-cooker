import { describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../../src/core/model';
import { changedSettings } from '../../src/ui/board/settings';

const current: Settings = { ...defaultSettings, rootFolder: 'C:\\Root' };

describe('changedSettings', () => {
  it('sends nothing when nothing changed, so the default root is never stored as a choice', () => {
    expect(changedSettings(current, { ...current })).toEqual({});
  });

  it('sends only the fields the Owner changed', () => {
    expect(changedSettings(current, { ...current, loopLimit: 5, rootFolder: 'D:\\Work' })).toEqual({ loopLimit: 5, rootFolder: 'D:\\Work' });
  });

  it('sends the mode colors as one object, and only when one changed', () => {
    expect(changedSettings(current, { ...current, modeColors: { ...current.modeColors } })).toEqual({});
    const modeColors = { ...current.modeColors, building: '#112233' };
    expect(changedSettings(current, { ...current, modeColors })).toEqual({ modeColors });
  });

  it('sends everything when the Board has not sent its settings yet', () => {
    expect(changedSettings(null, current)).toEqual(current);
  });
});
