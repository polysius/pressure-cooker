// Reading the remembered pane sizes back from storage.
import { describe, expect, it } from 'vitest';
import {
  CHANNEL_MIN,
  RAIL_WIDTH,
  THREAD_MIN,
  defaultPaneLayout,
  effectivePaneWidths,
  parsePaneLayout,
  type PaneLayout,
} from '../../src/ui/board/paneLayout';

describe('parsePaneLayout', () => {
  it('uses the defaults when nothing was saved', () => {
    expect(parsePaneLayout(null)).toEqual(defaultPaneLayout);
  });

  it('uses the defaults for corrupt data', () => {
    expect(parsePaneLayout('{not json')).toEqual(defaultPaneLayout);
    expect(parsePaneLayout('42')).toEqual(defaultPaneLayout);
    expect(parsePaneLayout('null')).toEqual(defaultPaneLayout);
  });

  it('keeps good data as it is', () => {
    const saved = { sidebarWidth: 300, sidebarCollapsed: true, threadWidth: 600, threadCollapsed: true };
    expect(parsePaneLayout(JSON.stringify(saved))).toEqual(saved);
  });

  it('bounds widths only by sanity limits, never by the window', () => {
    const layout = parsePaneLayout(JSON.stringify({ sidebarWidth: 5000, threadWidth: 10 }));
    expect(layout.sidebarWidth).toBe(420);
    expect(layout.threadWidth).toBe(320);
    expect(parsePaneLayout(JSON.stringify({ sidebarWidth: 1, threadWidth: 99999 }))).toMatchObject({
      sidebarWidth: 180,
      threadWidth: 4000,
    });
    expect(parsePaneLayout(JSON.stringify({ threadWidth: 1500 })).threadWidth).toBe(1500);
  });

  it('falls back field by field when a value has the wrong type', () => {
    const layout = parsePaneLayout(JSON.stringify({ sidebarWidth: '300', sidebarCollapsed: 'yes', threadWidth: 600 }));
    expect(layout).toEqual({ ...defaultPaneLayout, threadWidth: 600 });
  });
});

const layout = (change: Partial<PaneLayout> = {}): PaneLayout => ({ ...defaultPaneLayout, ...change });

describe('effectivePaneWidths', () => {
  it('shows the preference when the window has room', () => {
    expect(effectivePaneWidths(layout({ threadWidth: 900 }), 1920)).toMatchObject({ sidebar: 232, thread: 900 });
  });

  it('keeps a wide preference through a narrow launch and brings it back in a wide window', () => {
    const preferred = layout({ threadWidth: 1300 });
    const narrow = effectivePaneWidths(preferred, 1264);
    expect(narrow.thread).toBe(1264 - 232 - CHANNEL_MIN);
    // The remembered layout is untouched, so the wide window shows the full preference again.
    expect(preferred.threadWidth).toBe(1300);
    expect(effectivePaneWidths(preferred, 1920).thread).toBe(1300);
  });

  it('never lets sidebar, thread and the Channel minimum add up to more than the window', () => {
    for (const windowWidth of [200, 400, 600, 780, 900, 1264, 2560]) {
      for (const sidebarWidth of [180, 232, 420]) {
        const { sidebar, thread } = effectivePaneWidths(layout({ sidebarWidth, threadWidth: 4000 }), windowWidth);
        expect(sidebar + thread).toBeLessThanOrEqual(Math.max(0, windowWidth - CHANNEL_MIN));
      }
    }
  });

  it('keeps the Channel pane its minimum when the sidebar is at its widest', () => {
    const { sidebar, thread } = effectivePaneWidths(layout({ sidebarWidth: 420, threadWidth: 4000 }), 1264);
    expect(1264 - sidebar - thread).toBe(CHANNEL_MIN);
  });

  it('makes the thread pane give way before the sidebar', () => {
    const { sidebar, thread } = effectivePaneWidths(layout({ sidebarWidth: 300, threadWidth: 600 }), 700);
    expect(sidebar).toBe(300);
    expect(thread).toBe(700 - 300 - CHANNEL_MIN);
    expect(thread).toBeLessThan(THREAD_MIN);
  });

  it('shrinks the sidebar only once the thread pane is gone', () => {
    expect(effectivePaneWidths(layout({ sidebarWidth: 300 }), 500)).toMatchObject({ sidebar: 220, thread: 0 });
  });

  it('shows no width for a collapsed pane and leaves room for its rail', () => {
    const sidebarCollapsed = effectivePaneWidths(layout({ sidebarCollapsed: true, threadWidth: 4000 }), 1000);
    expect(sidebarCollapsed.sidebar).toBe(0);
    expect(sidebarCollapsed.thread).toBe(1000 - RAIL_WIDTH - CHANNEL_MIN);
    expect(effectivePaneWidths(layout({ threadCollapsed: true }), 1000).thread).toBe(0);
  });

  it('survives a tiny window', () => {
    expect(effectivePaneWidths(layout(), 100)).toMatchObject({ sidebar: 0, thread: 0, threadMax: 0 });
    expect(effectivePaneWidths(layout(), 0)).toMatchObject({ sidebar: 0, thread: 0 });
  });

  it('reports how far the thread pane can be dragged', () => {
    expect(effectivePaneWidths(layout(), 1264).threadMax).toBe(1264 - 232 - CHANNEL_MIN);
  });
});
