import { useBoard } from '../board/BoardProvider';
import { channelLabel } from '../board/names';
import { sortedAgents, sortedChannels } from '../board/state';
import { ConnectionIndicator } from './ConnectionIndicator';
import { StatusDot } from './StatusDot';

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onNewChannel: () => void;
  onNewAgent: () => void;
  onSettings: () => void;
}

export function Sidebar({ collapsed, onToggleCollapsed, onNewChannel, onNewAgent, onSettings }: SidebarProps) {
  const { state, dispatch } = useBoard();
  const agents = sortedAgents(state);
  const homeOpen = (agentHome: string) => state.openThreadId === agentHome;

  if (collapsed) {
    return (
      <nav className="sidebar sidebar-rail" aria-label="Channels and Agents">
        <button type="button" className="quiet pane-toggle" aria-label="Expand sidebar" title="Expand sidebar" onClick={onToggleCollapsed}>»</button>
      </nav>
    );
  }

  return (
    <nav className="sidebar" aria-label="Channels and Agents">
      <header className="sidebar-title">
        <h1 className="app-name">Pressure Cooker</h1>
        <button type="button" className="quiet pane-toggle" aria-label="Collapse sidebar" title="Collapse sidebar" onClick={onToggleCollapsed}>«</button>
      </header>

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
          <h2>Agents</h2>
          <button type="button" className="quiet" onClick={onNewAgent} aria-label="New Agent">New</button>
        </header>
        {agents.length === 0 && <p className="empty-line">No Agents yet.</p>}
        <ul>
          {agents.map((agent) => (
            <li key={agent.id}>
              <button
                type="button"
                className="sidebar-item"
                data-status={agent.status}
                data-selected={homeOpen(agent.homeThreadId)}
                onClick={() => dispatch({ type: 'open-thread', threadId: agent.homeThreadId })}
              >
                <StatusDot status={agent.status} />
                <span className="agent-name">{agent.name}</span>
              </button>
            </li>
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
