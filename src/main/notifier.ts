// Watches the Board's live events and hands the ones the Owner should hear about to `show`.
import type { Board } from '../core/board';
import type { AgentId, AgentStatus, Thread } from '../core/model';
import { notificationFor, type Notification } from './notifications';

/**
 * Subscribes to events from now on. History is never replayed, so starting Pressure Cooker stays quiet.
 * Statuses the decision needs "before" are remembered here, seeded from the Board as it is now.
 * Returns the function that stops watching.
 */
export function watchBoard(board: Board, show: (notification: Notification) => void): () => void {
  const agentStatus = new Map<AgentId, AgentStatus>();
  for (const agent of board.snapshot().agents) agentStatus.set(agent.id, agent.status);

  return board.subscribe(({ event }) => {
    const agentId =
      event.type === 'agent' ? event.agent.id
      : event.type === 'loop-guard' ? event.agentId
      : event.type === 'message' && event.message.author.kind === 'agent' ? event.message.author.agentId
      : null;
    const agent = agentId === null ? null : board.getAgent(agentId);
    const wentIdle = event.type === 'agent' && agentStatus.get(event.agent.id) === 'working' && event.agent.status === 'idle';
    const notification = notificationFor(event, {
      previousAgentStatus: event.type === 'agent' ? (agentStatus.get(event.agent.id) ?? null) : null,
      latestAgentText: wentIdle && agent ? turnTextOf(board, agent.threadId, agent.id) : null,
      // A Mention names the Thread the Message is in, which is not always the Agent's own.
      thread: event.type === 'message' ? board.getThread(event.message.threadId) : agent ? board.getThread(agent.threadId) : null,
      handle: board.getSettings().handle,
    });
    // Remember after deciding, so the decision saw the state before this event.
    if (event.type === 'agent') agentStatus.set(event.agent.id, event.agent.status);
    if (notification) show(notification);
  });
}

/**
 * The Agent's latest text in the turn that just ended, or null when it wrote none. The turn began at the latest text
 * someone else wrote, so an earlier turn's Mention can't silence this turn's notification.
 */
function turnTextOf(board: Board, threadId: Thread['id'], agentId: AgentId): string | null {
  for (const message of board.listMessages(threadId).toReversed()) {
    if (message.body.kind !== 'text') continue;
    const byThisAgent = message.author.kind === 'agent' && message.author.agentId === agentId;
    return byThisAgent ? message.body.markdown : null;
  }
  return null;
}
