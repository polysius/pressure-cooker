import type { AgentStatus } from '../../core/model';
import { statusLabel } from '../board/agentStatus';

/** Working is a filled dot, Idle a ring and Ended a small dim dot, so the three differ by shape and not only by color. */
export function StatusDot({ status }: { status: AgentStatus }) {
  return <span className={`status-dot ${status}`} role="img" aria-label={statusLabel(status)} title={statusLabel(status)} />;
}
