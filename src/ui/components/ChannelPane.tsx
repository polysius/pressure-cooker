import { useState } from 'react';
import { defaultSettings, type Channel, type Thread } from '../../core/model';
import { api } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { followDefaults, type ComposerChoice } from '../board/composerChoice';
import { modelFromChoice, type ModelChoice } from '../board/modelChoice';
import { authorName, channelLabel, formatTime } from '../board/names';
import { inboxItems } from '../board/inbox';
import { agentOfThread, threadsInChannel } from '../board/state';
import { Composer } from './Composer';
import { EffortSelect, effortFromChoice, type EffortChoice } from './EffortSelect';
import { LabelChips } from './LabelChips';
import { ModelSelect } from './ModelSelect';
import { StatusDot } from './StatusDot';

interface ChannelPaneProps {
  channel: Channel;
  onEdit: () => void;
}

export function ChannelPane({ channel, onEdit }: ChannelPaneProps) {
  const { state, dispatch } = useBoard();
  const settings = state.settings ?? { ...defaultSettings, rootFolder: '' };
  // Each send passes these. They only matter when the Message mentions @janko. They start from the Settings defaults,
  // and a change to those defaults replaces the Owner's choice.
  const [choice, setChoice] = useState<ComposerChoice>(() => followDefaults(null, settings));
  const current = followDefaults(choice, settings);
  if (current !== choice) setChoice(current);
  const { model, effort } = current;
  const setModel = (next: ModelChoice) => setChoice({ ...current, model: next });
  const setEffort = (next: EffortChoice) => setChoice({ ...current, effort: next });
  const threads = threadsInChannel(state, channel.id);

  const startThread = async (markdown: string) => {
    const choice = { model: modelFromChoice(model), effort: effortFromChoice(effort) };
    const { thread, messages } = await api.createThread(channel.id, markdown, choice);
    dispatch({ type: 'open-thread', threadId: thread.id });
    dispatch({ type: 'thread-loaded', thread, messages });
  };

  return (
    <section className="channel-pane" aria-label={channelLabel(channel.name)}>
      <header className="pane-header">
        <div className="pane-title">
          <h2>{channelLabel(channel.name)}</h2>
          <div className="pane-actions">
            <button type="button" onClick={onEdit}>Edit</button>
          </div>
        </div>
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

      <Composer
        key={channel.id}
        channelId={channel.id}
        placeholder={`Start a Thread in ${channelLabel(channel.name)}`}
        hint="Enter to send · Shift+Enter for a new line · @janko starts an Agent"
        onSend={startThread}
        controls={
          <span className="composer-controls">
            <ModelSelect value={model} onChange={setModel} />
            <EffortSelect value={effort} onChange={setEffort} />
          </span>
        }
      />
    </section>
  );
}

function ThreadRow({ thread }: { thread: Thread }) {
  const { state, dispatch } = useBoard();
  const agent = agentOfThread(thread, state.agents);
  const needsOwner = inboxItems([thread]).length > 0;
  return (
    <button
      type="button"
      className="thread-row"
      data-selected={state.openThreadId === thread.id}
      onClick={() => dispatch({ type: 'open-thread', threadId: thread.id })}
    >
      <span className="thread-title">
        {agent && <StatusDot status={agent.status} />}
        {thread.title}
        {needsOwner && <span className="inbox-dot" role="img" aria-label="Needs you" title="Needs you" />}
      </span>
      <LabelChips labels={thread.labels} />
      <span className="thread-meta">
        {authorName(state, thread.createdBy)} · {formatTime(thread.lastActivityAt)}
      </span>
    </button>
  );
}
