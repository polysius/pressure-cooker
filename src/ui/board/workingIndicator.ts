// The line under a Thread's last Message while its Agent is Working.
import type { Agent, Thread } from '../../core/model';
import { agentOfThread } from './state';

/** "Working…", with the Agent's background tasks when it has any. */
export function workingIndicatorText(agent: Pick<Agent, 'backgroundTasks'>): string {
  const count = agent.backgroundTasks;
  if (count === 0) return 'Working…';
  return `Working… · ${count} ${count === 1 ? 'background task' : 'background tasks'}`;
}

/** The indicator's text for a Thread, or null when its current Agent is not Working. */
export function workingIndicatorFor(thread: Thread, agents: Record<string, Agent | undefined>): string | null {
  const agent = agentOfThread(thread, agents);
  return agent?.status === 'working' ? workingIndicatorText(agent) : null;
}
