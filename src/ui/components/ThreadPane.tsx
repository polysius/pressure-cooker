import { useEffect, useState } from 'react';
import type { Agent, Thread } from '../../core/model';
import { api, describeError } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { REPLY_PLACEHOLDER_WITH_CARD, waitingRunCardId } from '../board/runCard';
import { agentOfThread } from '../board/state';
import { workingIndicatorFor } from '../board/workingIndicator';
import { Composer } from './Composer';
import { AgentControls } from './AgentControls';
import { LabelEditor } from './LabelEditor';
import { MessageList } from './MessageList';

interface ThreadPaneProps {
  threadId: Thread['id'];
  onCollapse: () => void;
}

/** What the reply box says: how to start an Agent in a Note, and what a reply does to an Ended Agent. */
function replyPlaceholder(thread: Thread, agent: Agent | undefined, cardWaiting: boolean): string {
  if (cardWaiting) return REPLY_PLACEHOLDER_WITH_CARD;
  if (thread.kind === 'note') return 'Write @janko to start an Agent here.';
  if (agent?.status === 'ended') return `Reply to wake @${agent.name}. It is Ended, and a reply starts it again.`;
  return 'Reply';
}

export function ThreadPane({ threadId, onCollapse }: ThreadPaneProps) {
  const { state, dispatch } = useBoard();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const thread = state.threads[threadId];
  const entry = state.messages[threadId];

  // The Messages come once from the API. After that the event stream keeps them current.
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    api
      .getThread(threadId)
      .then(({ thread: loaded, messages }) => {
        if (!cancelled) dispatch({ type: 'thread-loaded', thread: loaded, messages });
      })
      .catch((failure: unknown) => {
        if (!cancelled) setLoadError(describeError(failure));
      });
    return () => {
      cancelled = true;
    };
  }, [threadId, attempt, dispatch]);

  if (!thread || !entry?.loaded) {
    return (
      <section className="thread-pane">
        {loadError ? (
          <div className="empty">
            <p className="error" role="alert">{loadError}</p>
            <button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
          </div>
        ) : (
          <p className="empty">Loading Thread.</p>
        )}
      </section>
    );
  }

  const agent = agentOfThread(thread, state.agents);
  const waitingCardId = waitingRunCardId(entry.items);
  const placeholder = replyPlaceholder(thread, agent, waitingCardId !== null);

  const reply = async (markdown: string) => {
    const message = await api.postMessage(thread.id, markdown, waitingCardId ?? undefined);
    dispatch({ type: 'adopt', event: { type: 'message', message } });
  };

  return (
    <section className="thread-pane" aria-label={thread.title}>
      <header className="pane-header">
        <div className="pane-title">
          <h2>{thread.title}</h2>
          <div className="pane-title-actions">
            <button type="button" className="quiet pane-toggle" aria-label="Collapse thread pane" title="Collapse thread pane" onClick={onCollapse}>»</button>
            <button type="button" className="quiet" onClick={() => dispatch({ type: 'open-thread', threadId: null })}>
              Close
            </button>
          </div>
        </div>
        {agent && thread.kind === 'agent' && (
          <AgentControls
            agent={agent}
            channel={state.channels[agent.channelId]}
            folder={thread.folder}
            heldDeliveries={state.heldDeliveries[agent.id] ?? 0}
          />
        )}
        <LabelEditor thread={thread} />
      </header>

      <MessageList messages={entry.items} resetKey={thread.id} workingText={workingIndicatorFor(thread, state.agents)} />

      <Composer key={thread.id} channelId={thread.channelId} placeholder={placeholder} onSend={reply} />
    </section>
  );
}
