// The Owner's preferred widths for the sidebar and the thread pane, and whether each is collapsed. Remembered between launches.

export interface PaneLayout {
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  threadWidth: number;
  threadCollapsed: boolean;
}

export const STORAGE_KEY = 'pressure-cooker.paneLayout.v1';

export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 232;
export const THREAD_MIN = 320;
export const THREAD_DEFAULT = 520;
/** Only a sanity limit on what is remembered. What is shown also depends on the window, see effectivePaneWidths. */
export const THREAD_STORED_MAX = 4000;
/** The Channel pane never gets narrower than this while the window has room. */
export const CHANNEL_MIN = 280;
/** The width of a collapsed pane's rail. */
export const RAIL_WIDTH = 36;

export const defaultPaneLayout: PaneLayout = {
  sidebarWidth: SIDEBAR_DEFAULT,
  sidebarCollapsed: false,
  threadWidth: THREAD_DEFAULT,
  threadCollapsed: false,
};

export function clampSidebarWidth(width: number): number {
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(width)));
}

export function clampStoredThreadWidth(width: number): number {
  return Math.min(THREAD_STORED_MAX, Math.max(THREAD_MIN, Math.round(width)));
}

export interface EffectivePaneWidths {
  /** The sidebar's width, or 0 when it is collapsed to its rail. */
  sidebar: number;
  /** The thread pane's width, or 0 when it is collapsed to its rail. */
  thread: number;
  /** The widest the thread pane can be dragged in this window. */
  threadMax: number;
}

/**
 * The widths to draw for the remembered layout in a window of this width. The remembered layout is the Owner's
 * preference and stays as it is, so a wide thread pane comes back when the window is wide again.
 * In a window too narrow for every minimum, the thread pane gives way first, then the sidebar.
 */
export function effectivePaneWidths(layout: PaneLayout, windowWidth: number): EffectivePaneWidths {
  const width = Math.max(0, windowWidth);
  const sidebar = layout.sidebarCollapsed ? 0 : Math.min(clampSidebarWidth(layout.sidebarWidth), Math.max(0, width - CHANNEL_MIN));
  const sidebarSpace = layout.sidebarCollapsed ? RAIL_WIDTH : sidebar;
  const room = Math.max(0, width - sidebarSpace - CHANNEL_MIN);
  const threadMax = Math.min(THREAD_STORED_MAX, room);
  const thread = layout.threadCollapsed ? 0 : Math.min(threadMax, clampStoredThreadWidth(layout.threadWidth));
  return { sidebar, thread, threadMax };
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Reads what storage held. Anything missing or malformed falls back to the default for that field. */
export function parsePaneLayout(raw: string | null): PaneLayout {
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
    threadWidth: clampStoredThreadWidth(numberOr(saved.threadWidth, THREAD_DEFAULT)),
    threadCollapsed: booleanOr(saved.threadCollapsed, false),
  };
}

export function loadPaneLayout(): PaneLayout {
  try {
    return parsePaneLayout(localStorage.getItem(STORAGE_KEY));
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
