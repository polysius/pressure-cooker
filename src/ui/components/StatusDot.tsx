import type { AgentStatus } from '../../core/model';

const labels: Record<AgentStatus, string> = { working: 'Working', idle: 'Idle', ended: 'Ended' };

/** Working is a filled dot, Idle a ring and Ended a small dim dot, so the three differ by shape and not only by color. */
export function StatusDot({ status }: { status: AgentStatus }) {
  return <span className={`status-dot ${status}`} role="img" aria-label={labels[status]} title={labels[status]} />;
}

export function statusLabel(status: AgentStatus): string {
  return labels[status];
}
