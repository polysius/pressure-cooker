import type { Channel, Thread } from '../../core/model';
import { api } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { authorName, channelLabel, formatTime } from '../board/names';
import { threadsInChannel } from '../board/state';
import { Composer } from './Composer';
import { LabelChips } from './LabelChips';

interface ChannelPaneProps {
  channel: Channel;
  onEdit: () => void;
  onNewAgent: () => void;
}

export function ChannelPane({ channel, onEdit, onNewAgent }: ChannelPaneProps) {
  const { state, dispatch } = useBoard();
  const threads = threadsInChannel(state, channel.id);

  const startThread = async (markdown: string) => {
    const { thread, messages } = await api.createThread(channel.id, markdown);
    dispatch({ type: 'open-thread', threadId: thread.id });
    dispatch({ type: 'thread-loaded', thread, messages });
  };

  return (
    <section className="channel-pane" aria-label={channelLabel(channel.name)}>
      <header className="pane-header">
        <div className="pane-title">
          <h2>{channelLabel(channel.name)}</h2>
          <div className="pane-actions">
            <button type="button" onClick={onNewAgent}>New Agent</button>
            <button type="button" onClick={onEdit}>Edit</button>
          </div>
        </div>
        <dl className="channel-facts">
          <dt>Project folder</dt>
          <dd>{channel.projectFolder ?? <span className="muted">None</span>}</dd>
          <dt>Starter</dt>
          <dd>
            {channel.starter ? (
              <>
                <code>{channel.starter.command}</code>
                {channel.starter.model && <span className="muted"> on {channel.starter.model}</span>}
              </>
            ) : (
              <span className="muted">None</span>
            )}
          </dd>
        </dl>
      </header>

      <div className="thread-list">
        {threads.length === 0 && (
          <p className="empty">No Threads in {channelLabel(channel.name)} yet. Write the first Message below.</p>
        )}
        <ul>
          {threads.map((thread) => (
            <li key={thread.id}>
              <ThreadRow thread={thread} />
            </li>
          ))}
        </ul>
      </div>

      <Composer key={channel.id} placeholder={`Start a Thread in ${channelLabel(channel.name)}`} onSend={startThread} />
    </section>
  );
}

function ThreadRow({ thread }: { thread: Thread }) {
  const { state, dispatch } = useBoard();
  return (
    <button
      type="button"
      className="thread-row"
      data-selected={state.openThreadId === thread.id}
      onClick={() => dispatch({ type: 'open-thread', threadId: thread.id })}
    >
      <span className="thread-title">
        {thread.title}
        {thread.kind === 'home' && <span className="marker">Home thread</span>}
      </span>
      <LabelChips labels={thread.labels} />
      <span className="thread-meta">
        {authorName(state, thread.createdBy)} · {formatTime(thread.lastActivityAt)}
      </span>
    </button>
  );
}
