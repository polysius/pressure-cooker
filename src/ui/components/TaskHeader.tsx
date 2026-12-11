import { useState } from 'react';
import { ownerActionsFor } from '../../core/tasks';
import type { AgentId, Message, ThreadId } from '../../core/model';
import { api, describeError, type OwnerTaskAction } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { sortedAgents } from '../board/state';
import { badgeText, taskBrief, type TaskThread } from '../board/tasks';
import type { AgentPrefill } from './NewAgentForm';
import { TaskBadge } from './TaskBadge';

/** In the order they read best: undo a block, finish, give up, bring back. */
const ownerButtons: { action: OwnerTaskAction; label: string }[] = [
  { action: 'unblock', label: 'Unblock' },
  { action: 'complete', label: 'Complete' },
  { action: 'cancel', label: 'Cancel' },
  { action: 'reopen', label: 'Reopen' },
];

interface TaskHeaderProps {
  thread: TaskThread;
  messages: readonly Message[];
  onStartAgent: (prefill: AgentPrefill) => void;
}

/** The Task half of a Thread header: state, holder, reason, Dependencies, Assignee and the Owner's actions. */
export function TaskHeader({ thread, messages, onStartAgent }: TaskHeaderProps) {
  const { state, dispatch } = useBoard();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { status, assignee, dependsOn } = thread.task;
  const allowed = new Set(ownerActionsFor(status.state));
  const reason = status.state === 'blocked' || status.state === 'failed' ? status.reason : null;

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="task-header">
      <dl className="agent-facts">
        <dt>State</dt>
        <dd>
          <TaskBadge task={thread} />
        </dd>
        {reason && (
          <>
            <dt>{status.state === 'blocked' ? 'Blocked because' : 'Failed because'}</dt>
            <dd>{reason}</dd>
          </>
        )}
        <dt>Assignee</dt>
        <dd>
          <select
            aria-label="Assignee"
            value={assignee ?? ''}
            disabled={busy}
            onChange={(event) => void run(() => api.setAssignee(thread.id, (event.target.value || null) as AgentId | null))}
          >
            <option value="">Anyone</option>
            {sortedAgents(state).map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
                {agent.status === 'ended' ? ' (Ended)' : ''}
              </option>
            ))}
          </select>
        </dd>
        {dependsOn.length > 0 && (
          <>
            <dt>Dependencies</dt>
            <dd>
              <ul className="dependency-list">
                {dependsOn.map((id) => {
                  const dependency = state.threads[id];
                  const dependencyState = dependency?.kind === 'task' ? badgeText(dependency.task.status, state) : '';
                  return (
                    <li key={id}>
                      <button type="button" className="link" onClick={() => dispatch({ type: 'open-thread', threadId: id })}>
                        {dependency?.title ?? id}
                      </button>{' '}
                      <span className="muted">{dependencyState}</span>
                    </li>
                  );
                })}
              </ul>
            </dd>
          </>
        )}
      </dl>

      <div className="agent-buttons">
        {ownerButtons
          .filter(({ action }) => allowed.has(action))
          .map(({ action, label }) => (
            <button key={action} type="button" disabled={busy} onClick={() => void run(() => api.taskAction(thread.id, action))}>
              {label}
            </button>
          ))}
        {status.state === 'ready' && (
          <button
            type="button"
            className="primary"
            onClick={() => onStartAgent({ channelId: thread.channelId, brief: taskBrief(thread.title, messages), startedOnTask: thread.id })}
          >
            Start Agent on this task
          </button>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

/** A plain Thread's way into the Task states. */
export function MakeTaskButton({ threadId }: { threadId: ThreadId }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.makeTask(threadId);
    } catch (failure) {
      setError(describeError(failure));
      setBusy(false);
    }
  };

  return (
    <div className="task-header">
      <div className="agent-buttons">
        <button type="button" disabled={busy} onClick={() => void make()}>Make this a Task</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
