import type { Thread } from '../../core/model';
import { useBoard } from '../board/BoardProvider';
import { channelLabel } from '../board/names';
import { activeThreads, agentOfThread, sortedChannels } from '../board/state';
import { ConnectionIndicator } from './ConnectionIndicator';
import { StatusDot } from './StatusDot';

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onNewChannel: () => void;
  onSettings: () => void;
}

export function Sidebar({ collapsed, onToggleCollapsed, onNewChannel, onSettings }: SidebarProps) {
  const { state, dispatch } = useBoard();
  const active = activeThreads(state);

  if (collapsed) {
    return (
      <nav className="sidebar sidebar-rail" aria-label="Inbox, Channels and Active Threads">
        <button type="button" className="quiet pane-toggle" aria-label="Expand sidebar" title="Expand sidebar" onClick={onToggleCollapsed}>»</button>
      </nav>
    );
  }

  return (
    <nav className="sidebar" aria-label="Inbox, Channels and Active Threads">
      <header className="sidebar-title">
        <h1 className="app-name">Pressure Cooker</h1>
        <button type="button" className="quiet pane-toggle" aria-label="Collapse sidebar" title="Collapse sidebar" onClick={onToggleCollapsed}>«</button>
      </header>

      <section>
        <header className="sidebar-heading">
          <h2>Inbox</h2>
        </header>
        <p className="empty-line">Nothing yet</p>
      </section>

      <section>
        <header className="sidebar-heading">
          <h2>Channels</h2>
          <button type="button" className="quiet" onClick={onNewChannel} aria-label="New Channel">New</button>
        </header>
        <ul>
          {sortedChannels(state).map((channel) => (
            <li key={channel.id}>
              <button
                type="button"
                className="sidebar-item"
                aria-current={state.selectedChannelId === channel.id && state.openThreadId === null ? 'page' : undefined}
                data-selected={state.selectedChannelId === channel.id}
                onClick={() => dispatch({ type: 'select-channel', channelId: channel.id })}
              >
                {channelLabel(channel.name)}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <header className="sidebar-heading">
          <h2>Active</h2>
        </header>
        {active.length === 0 && <p className="empty-line">No Agent is working.</p>}
        <ul>
          {active.map((thread) => (
            <ActiveThreadItem key={thread.id} thread={thread} />
          ))}
        </ul>
      </section>

      <footer className="sidebar-footer">
        <ConnectionIndicator />
        <button type="button" className="quiet" onClick={onSettings}>Settings</button>
      </footer>
    </nav>
  );
}

function ActiveThreadItem({ thread }: { thread: Thread }) {
  const { state, dispatch } = useBoard();
  const agent = agentOfThread(thread, state.agents);
  return (
    <li>
      <button
        type="button"
        className="sidebar-item"
        data-selected={state.openThreadId === thread.id}
        onClick={() => dispatch({ type: 'open-thread', threadId: thread.id })}
      >
        {agent && <StatusDot status={agent.status} />}
        <span className="thread-name">{thread.title}</span>
      </button>
    </li>
  );
}
