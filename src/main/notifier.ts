// Watches the Board's live events and hands the ones the Owner should hear about to `show`.
import type { Board } from '../core/board';
import type { AgentId, AgentStatus, TaskState, ThreadId } from '../core/model';
import { notificationFor, type Notification } from './notifications';

/**
 * Subscribes to events from now on. History is never replayed, so starting Pressure Cooker stays quiet.
 * Statuses the decision needs "before" are remembered here, seeded from the Board as it is now.
 * Returns the function that stops watching.
 */
export function watchBoard(board: Board, show: (notification: Notification) => void): () => void {
  const agentStatus = new Map<AgentId, AgentStatus>();
  const taskState = new Map<ThreadId, TaskState>();
  const snapshot = board.snapshot();
  for (const agent of snapshot.agents) agentStatus.set(agent.id, agent.status);
  for (const thread of snapshot.threads) if (thread.kind === 'task') taskState.set(thread.id, thread.task.status.state);

  return board.subscribe(({ event }) => {
    const wentIdle = event.type === 'agent' && agentStatus.get(event.agent.id) === 'working' && event.agent.status === 'idle';
    const notification = notificationFor(event, {
      previousAgentStatus: event.type === 'agent' ? (agentStatus.get(event.agent.id) ?? null) : null,
      previousTaskState: event.type === 'thread' && event.thread.kind === 'task' ? (taskState.get(event.thread.id) ?? null) : null,
      latestAgentText: event.type === 'agent' && wentIdle ? latestTextOf(board, event.agent.id) : null,
      agent: event.type === 'loop-guard' ? board.getAgent(event.agentId) : null,
    });
    // Remember after deciding, so the decision saw the state before this event.
    if (event.type === 'agent') agentStatus.set(event.agent.id, event.agent.status);
    if (event.type === 'thread' && event.thread.kind === 'task') taskState.set(event.thread.id, event.thread.task.status.state);
    if (notification) show(notification);
  });
}

function latestTextOf(board: Board, agentId: AgentId): string | null {
  const agent = board.getAgent(agentId);
  if (!agent) return null;
  for (const message of board.listMessages(agent.homeThreadId).toReversed()) {
    if (message.author.kind === 'agent' && message.body.kind === 'text') return message.body.markdown;
  }
  return null;
}
