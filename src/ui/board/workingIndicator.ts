// The line under a Thread's last Message while its Agent is Working.
import type { Agent, Thread } from '../../core/model';
import { holderOf } from './tasks';

/** "Working…", with the Agent's background tasks when it has any. */
export function workingIndicatorText(agent: Pick<Agent, 'backgroundTasks'>): string {
  const count = agent.backgroundTasks;
  if (count === 0) return 'Working…';
  return `Working… · ${count} ${count === 1 ? 'background task' : 'background tasks'}`;
}

/** The Agent behind a Thread: a Home thread's own Agent, or the holder of a Task's Claim. */
export function threadAgent(thread: Thread, agents: Record<string, Agent | undefined>): Agent | undefined {
  if (thread.kind === 'home') return agents[thread.agentId];
  if (thread.kind === 'task') {
    const holder = holderOf(thread.task.status);
    return holder === null ? undefined : agents[holder];
  }
  return undefined;
}

/** The indicator's text for a Thread, or null when its Agent is not Working. */
export function workingIndicatorFor(thread: Thread, agents: Record<string, Agent | undefined>): string | null {
  const agent = threadAgent(thread, agents);
  return agent?.status === 'working' ? workingIndicatorText(agent) : null;
}
