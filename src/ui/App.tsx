import { useEffect, useState, type CSSProperties } from 'react';
import type { ChannelId } from '../core/model';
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
import { usePaneLayout, useWindowWidth } from './board/usePaneLayout';
import { ChannelForm } from './components/ChannelForm';
import { ChannelPane } from './components/ChannelPane';
import { ResizeHandle } from './components/ResizeHandle';
import { NewAgentForm, type AgentPrefill } from './components/NewAgentForm';
import { NewTaskForm } from './components/NewTaskForm';
import { SettingsForm } from './components/SettingsForm';
import { Sidebar } from './components/Sidebar';
import { ThreadPane } from './components/ThreadPane';

type Dialog =
  | { kind: 'channel'; editing: ChannelId | null }
  | { kind: 'agent'; channelId: ChannelId | null; prefill?: AgentPrefill }
  | { kind: 'task' }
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
  const { state } = useBoard();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);
  const [panes, setPanes] = usePaneLayout();
  const windowWidth = useWindowWidth();
  // What is drawn follows the window. What is remembered is only what the Owner chose.
  const shown = effectivePaneWidths(panes, windowWidth);

  // A Thread opened from a click, a notification or the URL must not hide behind the collapsed rail.
  useEffect(() => {
    if (state.openThreadId) setPanes({ threadCollapsed: false });
  }, [state.openThreadId, state.threadOpenRequests]);

  const channel = state.selectedChannelId ? state.channels[state.selectedChannelId] : undefined;

  return (
    <div
      className="layout"
      style={{ '--sidebar-width': panes.sidebarCollapsed ? `${RAIL_WIDTH}px` : `${shown.sidebar}px` } as CSSProperties}
    >
      {state.connection === 'down' && (
        <p className="banner" role="alert">Connection to Janko lost. Reconnecting. What you see may be out of date.</p>
      )}
      <Sidebar
        collapsed={panes.sidebarCollapsed}
        onToggleCollapsed={() => setPanes({ sidebarCollapsed: !panes.sidebarCollapsed })}
        onNewChannel={() => setDialog({ kind: 'channel', editing: null })}
        onNewAgent={() => setDialog({ kind: 'agent', channelId: state.selectedChannelId })}
        onSettings={() => setDialog({ kind: 'settings' })}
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
          <p className="empty">Connecting to Janko.</p>
        ) : channel ? (
          <ChannelPane
            key={channel.id}
            channel={channel}
            onEdit={() => setDialog({ kind: 'channel', editing: channel.id })}
            onNewAgent={() => setDialog({ kind: 'agent', channelId: channel.id })}
            onNewTask={() => setDialog({ kind: 'task' })}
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
              onStartAgent={(prefill) => setDialog({ kind: 'agent', channelId: prefill.channelId, prefill })}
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
      {dialog?.kind === 'agent' && <NewAgentForm initialChannelId={dialog.channelId} prefill={dialog.prefill} onClose={close} />}
      {dialog?.kind === 'settings' && <SettingsForm onClose={close} />}
      {dialog?.kind === 'task' && channel && <NewTaskForm channel={channel} onClose={close} />}
    </div>
  );
}
