import { useState, type FormEvent } from 'react';
import type { AgentId, Channel, ThreadId } from '../../core/model';
import { api, describeError } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { sortedAgents } from '../board/state';
import { badgeText, parseLabels, tasksInChannel } from '../board/tasks';
import { Dialog } from './Dialog';

interface NewTaskFormProps {
  channel: Channel;
  onClose: () => void;
}

export function NewTaskForm({ channel, onClose }: NewTaskFormProps) {
  const { state, dispatch } = useBoard();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [labels, setLabels] = useState('');
  const [dependsOn, setDependsOn] = useState<ThreadId[]>([]);
  const [assignee, setAssignee] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const candidates = tasksInChannel(state, channel.id).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  const toggleDependency = (id: ThreadId) =>
    setDependsOn((current) => (current.includes(id) ? current.filter((other) => other !== id) : [...current, id]));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const { thread, messages } = await api.createTask({
        channelId: channel.id,
        title: title.trim(),
        ...(body.trim() === '' ? {} : { markdown: body.trim() }),
        labels: parseLabels(labels),
        dependsOn,
        assignee: (assignee || null) as AgentId | null,
      });
      dispatch({ type: 'adopt', event: { type: 'thread', thread } });
      dispatch({ type: 'open-thread', threadId: thread.id });
      dispatch({ type: 'thread-loaded', thread, messages });
      onClose();
    } catch (failure) {
      setError(describeError(failure));
      setSaving(false);
    }
  };

  return (
    <Dialog title="New Task" onClose={onClose}>
      <form className="form" onSubmit={(event) => void submit(event)}>
        <label>
          Title
          <input value={title} onChange={(event) => setTitle(event.target.value)} autoFocus required />
        </label>
        <label>
          Body
          <textarea value={body} onChange={(event) => setBody(event.target.value)} rows={5} />
          <span className="hint">What to do and how to tell it is done. Leave it empty to use the title.</span>
        </label>
        <label>
          Labels
          <input value={labels} onChange={(event) => setLabels(event.target.value)} placeholder="kind=bug, area=ui" />
        </label>
        <fieldset className="dependency-picker">
          <legend>Dependencies</legend>
          {candidates.length === 0 && <span className="muted">No Tasks in this Channel yet.</span>}
          {candidates.map((task) => (
            <label key={task.id} className="checkbox-row">
              <input type="checkbox" checked={dependsOn.includes(task.id)} onChange={() => toggleDependency(task.id)} />
              <span>
                {task.title} <span className="muted">{badgeText(task.task.status, state)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <label>
          Assignee
          <select value={assignee} onChange={(event) => setAssignee(event.target.value)}>
            <option value="">Anyone</option>
            {sortedAgents(state).map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="form-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={saving || title.trim() === ''}>
            {saving ? 'Creating' : 'Create Task'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
