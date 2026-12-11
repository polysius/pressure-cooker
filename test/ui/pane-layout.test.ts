// Reading the remembered pane sizes back from storage.
import { describe, expect, it } from 'vitest';
import { defaultPaneLayout, parsePaneLayout, clampThreadWidth } from '../../src/ui/board/paneLayout';

const WINDOW = 1000;

describe('parsePaneLayout', () => {
  it('uses the defaults when nothing was saved', () => {
    expect(parsePaneLayout(null, WINDOW)).toEqual(defaultPaneLayout);
  });

  it('uses the defaults for corrupt data', () => {
    expect(parsePaneLayout('{not json', WINDOW)).toEqual(defaultPaneLayout);
    expect(parsePaneLayout('42', WINDOW)).toEqual(defaultPaneLayout);
    expect(parsePaneLayout('null', WINDOW)).toEqual(defaultPaneLayout);
  });

  it('keeps good data as it is', () => {
    const saved = { sidebarWidth: 300, sidebarCollapsed: true, threadWidth: 600, threadCollapsed: true };
    expect(parsePaneLayout(JSON.stringify(saved), WINDOW)).toEqual(saved);
  });

  it('clamps widths that are out of range', () => {
    const layout = parsePaneLayout(JSON.stringify({ sidebarWidth: 5000, threadWidth: 10 }), WINDOW);
    expect(layout.sidebarWidth).toBe(420);
    expect(layout.threadWidth).toBe(320);
    expect(parsePaneLayout(JSON.stringify({ sidebarWidth: 1, threadWidth: 99999 }), WINDOW)).toMatchObject({
      sidebarWidth: 180,
      threadWidth: 700,
    });
  });

  it('falls back field by field when a value has the wrong type', () => {
    const layout = parsePaneLayout(JSON.stringify({ sidebarWidth: '300', sidebarCollapsed: 'yes', threadWidth: 600 }), WINDOW);
    expect(layout).toEqual({ ...defaultPaneLayout, threadWidth: 600 });
  });
});

describe('clampThreadWidth', () => {
  it('stays usable in a small window', () => {
    expect(clampThreadWidth(900, 400)).toBe(320);
  });
});
