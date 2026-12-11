import { useState } from 'react';
import type { ChannelId } from '../core/model';
import { BoardProvider, useBoard } from './board/BoardProvider';
import { ChannelForm } from './components/ChannelForm';
import { ChannelPane } from './components/ChannelPane';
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

function Layout() {
  const { state } = useBoard();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);

  const channel = state.selectedChannelId ? state.channels[state.selectedChannelId] : undefined;

  return (
    <div className="layout" data-thread-open={state.openThreadId !== null}>
      {state.connection === 'down' && (
        <p className="banner" role="alert">Connection to Janko lost. Reconnecting. What you see may be out of date.</p>
      )}
      <Sidebar
        onNewChannel={() => setDialog({ kind: 'channel', editing: null })}
        onNewAgent={() => setDialog({ kind: 'agent', channelId: state.selectedChannelId })}
        onSettings={() => setDialog({ kind: 'settings' })}
      />
      <main className="main">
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
        {state.openThreadId ? (
          <ThreadPane
            key={state.openThreadId}
            threadId={state.openThreadId}
            onStartAgent={(prefill) => setDialog({ kind: 'agent', channelId: prefill.channelId, prefill })}
          />
        ) : (
          state.ready && channel && <p className="empty thread-placeholder">Open a Thread to read it.</p>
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
