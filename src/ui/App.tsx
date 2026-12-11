import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ChannelId, Thread, ThreadId } from '../core/model';
import { BoardProvider, useBoard } from './board/BoardProvider';
import {
  type PaneLayout,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  THREAD_DEFAULT,
  RAIL_WIDTH,
  THREAD_MIN,
  clampStoredThreadWidth,
  effectivePaneWidths,
} from './board/paneLayout';
import { api } from './board/api';
import { inboxItems, shouldMarkSeen } from './board/inbox';
import { usePaneLayout, useWindowWidth } from './board/usePaneLayout';
import { ChannelForm } from './components/ChannelForm';
import { ChannelPane } from './components/ChannelPane';
import { ResizeHandle } from './components/ResizeHandle';
import { SettingsForm } from './components/SettingsForm';
import { Sidebar } from './components/Sidebar';
import { ThreadPane } from './components/ThreadPane';

type Dialog =
  | { kind: 'channel'; editing: ChannelId | null }
  | { kind: 'settings' };

export function App() {
  return (
    <BoardProvider>
      <Layout />
    </BoardProvider>
  );
}

/** The Channel pane takes what is left. The thread pane is a fixed width, or a thin rail when collapsed. */
function mainColumns(threadOpen: boolean, panes: PaneLayout, threadWidth: number): string {
  if (!threadOpen) return 'minmax(0, 1fr)';
  if (panes.threadCollapsed) return `minmax(0, 1fr) ${RAIL_WIDTH}px`;
  return `minmax(0, 1fr) ${threadWidth}px`;
}

function Layout() {
  const { state, dispatch } = useBoard();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);
  const [panes, setPanes] = usePaneLayout();
  const windowWidth = useWindowWidth();
  // What is drawn follows the window. What is remembered is only what the Owner chose.
  const shown = effectivePaneWidths(panes, windowWidth);

  useMarkSeen(state.openThreadId, panes.threadCollapsed, state.threads);

  // Choosing an Inbox item is the Owner's own action, so it shows the thread pane and remembers that, like the expand button.
  const openInboxThread = (threadId: ThreadId) => {
    dispatch({ type: 'open-thread', threadId });
    if (panes.threadCollapsed) setPanes({ threadCollapsed: false });
  };

  const channel = state.selectedChannelId ? state.channels[state.selectedChannelId] : undefined;

  return (
    <div
      className="layout"
      style={{ '--sidebar-width': panes.sidebarCollapsed ? `${RAIL_WIDTH}px` : `${shown.sidebar}px` } as CSSProperties}
    >
      {state.connection === 'down' && (
        <p className="banner" role="alert">Connection to Pressure Cooker lost. Reconnecting. What you see may be out of date.</p>
      )}
      <Sidebar
        collapsed={panes.sidebarCollapsed}
        onToggleCollapsed={() => setPanes({ sidebarCollapsed: !panes.sidebarCollapsed })}
        onNewChannel={() => setDialog({ kind: 'channel', editing: null })}
        onSettings={() => setDialog({ kind: 'settings' })}
        onOpenInboxThread={openInboxThread}
      />
      {!panes.sidebarCollapsed && (
        <ResizeHandle
          className="resize-sidebar"
          label="Resize sidebar"
          width={shown.sidebar}
          min={SIDEBAR_MIN}
          max={SIDEBAR_MAX}
          defaultWidth={SIDEBAR_DEFAULT}
          growsRightward
          onResize={(sidebarWidth) => setPanes({ sidebarWidth })}
        />
      )}
      <main className="main" style={{ gridTemplateColumns: mainColumns(state.openThreadId !== null, panes, shown.thread) }}>
        {!state.ready ? (
          <p className="empty">Connecting to Pressure Cooker.</p>
        ) : channel ? (
          <ChannelPane
            key={channel.id}
            channel={channel}
            onEdit={() => setDialog({ kind: 'channel', editing: channel.id })}
          />
        ) : (
          <div className="empty">
            <p>The Board has no Channels yet.</p>
            <button type="button" className="primary" onClick={() => setDialog({ kind: 'channel', editing: null })}>
              Create a Channel
            </button>
          </div>
        )}
        {state.openThreadId && !panes.threadCollapsed && (
          <>
            <ResizeHandle
              className="resize-thread"
              label="Resize thread pane"
              width={shown.thread}
              min={THREAD_MIN}
              max={Math.max(THREAD_MIN, shown.threadMax)}
              defaultWidth={THREAD_DEFAULT}
              growsRightward={false}
              onResize={(threadWidth) => setPanes({ threadWidth: clampStoredThreadWidth(threadWidth) })}
            />
            <ThreadPane
              key={state.openThreadId}
              threadId={state.openThreadId}
              onCollapse={() => setPanes({ threadCollapsed: true })}
            />
          </>
        )}
        {state.openThreadId && panes.threadCollapsed && (
          <div className="thread-rail">
            <button type="button" className="quiet pane-toggle" aria-label="Expand thread pane" title="Expand thread pane" onClick={() => setPanes({ threadCollapsed: false })}>
              «
            </button>
          </div>
        )}
      </main>

      {dialog?.kind === 'channel' && (
        <ChannelForm channel={dialog.editing ? (state.channels[dialog.editing] ?? null) : null} onClose={close} />
      )}
      {dialog?.kind === 'settings' && <SettingsForm onClose={close} />}
    </div>
  );
}

/**
 * Tells the Board the Owner has seen the open Thread, but only while they can: pane expanded, window focused, and the
 * Thread has an open item. It runs when a Thread opens, an item appears, the window regains focus or the pane expands.
 */
function useMarkSeen(openThreadId: ThreadId | null, threadPaneCollapsed: boolean, threads: Record<string, Thread>) {
  const openThread = openThreadId === null ? undefined : threads[openThreadId];
  const items = openThread ? inboxItems([openThread]) : [];
  // The times of the open Thread's items, so a new item triggers a check even when one was already open.
  const itemKey = items.map((item) => item.at).join(' ');
  const check = useRef(() => {});
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  check.current = () => {
    const openItemThreadIds = new Set(items.length > 0 && openThreadId ? [openThreadId] : []);
    if (!shouldMarkSeen({ openThreadId, threadPaneCollapsed, windowFocused: document.hasFocus(), openItemThreadIds })) return;
    void api.markSeen(openThreadId as ThreadId).catch(() => {
      // Try once more shortly, while the Owner may still be looking at the Thread.
      if (retry.current) clearTimeout(retry.current);
      retry.current = setTimeout(() => check.current(), 3000);
    });
  };

  useEffect(() => check.current(), [openThreadId, threadPaneCollapsed, itemKey]);
  useEffect(() => () => {
    if (retry.current) clearTimeout(retry.current);
  }, []);
  useEffect(() => {
    const onFocus = () => check.current();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
}
