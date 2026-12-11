import type { Agent, AgentStatus } from '../../core/model';

const labels: Record<AgentStatus, string> = { working: 'Working', idle: 'Idle', ended: 'Ended' };

export function statusLabel(status: AgentStatus): string {
  return labels[status];
}

/** The status with what keeps a Working Agent busy after its turn ended, such as "Working · 2 background tasks running". A background task is a subagent or a command claude runs in the background. */
export function agentStatusText(agent: Pick<Agent, 'status' | 'backgroundTasks'>): string {
  const label = statusLabel(agent.status);
  if (agent.status !== 'working' || agent.backgroundTasks === 0) return label;
  return `${label} · ${agent.backgroundTasks} ${agent.backgroundTasks === 1 ? 'background task' : 'background tasks'} running`;
}
