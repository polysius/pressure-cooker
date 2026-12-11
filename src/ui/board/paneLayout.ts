// How wide the sidebar and the thread pane are, and whether each is collapsed. Remembered between launches.

export interface PaneLayout {
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  threadWidth: number;
  threadCollapsed: boolean;
}

export const STORAGE_KEY = 'janko.paneLayout.v1';

export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 232;
export const THREAD_MIN = 320;
export const THREAD_DEFAULT = 520;
/** The thread pane never takes more than this share of the window, so the Channel pane stays usable. */
const THREAD_MAX_SHARE = 0.7;

export const defaultPaneLayout: PaneLayout = {
  sidebarWidth: SIDEBAR_DEFAULT,
  sidebarCollapsed: false,
  threadWidth: THREAD_DEFAULT,
  threadCollapsed: false,
};

export function clampSidebarWidth(width: number): number {
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(width)));
}

export function threadMaxWidth(windowWidth: number): number {
  return Math.max(THREAD_MIN, Math.floor(windowWidth * THREAD_MAX_SHARE));
}

export function clampThreadWidth(width: number, windowWidth: number): number {
  return Math.min(threadMaxWidth(windowWidth), Math.max(THREAD_MIN, Math.round(width)));
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Reads what storage held. Anything missing or malformed falls back to the default for that field. */
export function parsePaneLayout(raw: string | null, windowWidth: number): PaneLayout {
  let data: unknown;
  try {
    data = raw === null ? null : JSON.parse(raw);
  } catch {
    return defaultPaneLayout;
  }
  if (typeof data !== 'object' || data === null) return defaultPaneLayout;
  const saved = data as Record<string, unknown>;
  return {
    sidebarWidth: clampSidebarWidth(numberOr(saved.sidebarWidth, SIDEBAR_DEFAULT)),
    sidebarCollapsed: booleanOr(saved.sidebarCollapsed, false),
    threadWidth: clampThreadWidth(numberOr(saved.threadWidth, THREAD_DEFAULT), windowWidth),
    threadCollapsed: booleanOr(saved.threadCollapsed, false),
  };
}

export function loadPaneLayout(): PaneLayout {
  try {
    return parsePaneLayout(localStorage.getItem(STORAGE_KEY), window.innerWidth);
  } catch {
    // Storage can be blocked. The panes still work, they just forget.
    return defaultPaneLayout;
  }
}

export function savePaneLayout(layout: PaneLayout): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // See loadPaneLayout.
  }
}
