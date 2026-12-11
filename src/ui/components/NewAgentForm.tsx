import { useState, type FormEvent } from 'react';
import type { Channel, ChannelId, ThreadId } from '../../core/model';
import { api, describeError } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { channelLabel } from '../board/names';
import { sortedChannels, type BoardState } from '../board/state';
import { Dialog } from './Dialog';

interface FormValues {
  name: string;
  projectFolder: string;
  brief: string;
  model: string;
}

/** What each field holds until the Owner types over it: the Channel's Starter and Project folder, and a fresh name. */
function defaultsFor(state: BoardState, channel: Channel | undefined, prefillBrief = ''): FormValues {
  const base = (channel?.name ?? 'agent').replace(/^#+/, '');
  const taken = new Set(Object.values(state.agents).map((agent) => agent.name));
  let number = 1;
  while (taken.has(`${base}-${number}`)) number += 1;

  const starter = channel?.starter;
  return {
    name: `${base}-${number}`,
    projectFolder: channel?.projectFolder ?? '',
    brief: starter ? `${starter.command} ${prefillBrief}` : prefillBrief,
    model: starter?.model ?? '',
  };
}

/** What "Start Agent on this task" fills in. The Agent claims the Task, and the Channel and brief come from it. */
export interface AgentPrefill {
  channelId: ChannelId;
  brief: string;
  startedOnTask: ThreadId;
}

interface NewAgentFormProps {
  initialChannelId: ChannelId | null;
  prefill?: AgentPrefill | undefined;
  onClose: () => void;
}

export function NewAgentForm({ initialChannelId, prefill, onClose }: NewAgentFormProps) {
  const { state, dispatch } = useBoard();
  const channels = sortedChannels(state);
  const [channelId, setChannelId] = useState<ChannelId | null>(initialChannelId ?? channels[0]?.id ?? null);
  const [values, setValues] = useState(() => defaultsFor(state, channelId ? state.channels[channelId] : undefined, prefill?.brief));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const channel = channelId ? state.channels[channelId] : undefined;
  const set = (field: keyof FormValues, value: string) => setValues((current) => ({ ...current, [field]: value }));

  // Switching Channel updates every field the Owner has not changed, and keeps the ones they have.
  const changeChannel = (id: ChannelId) => {
    const before = defaultsFor(state, channel, prefill?.brief);
    const after = defaultsFor(state, state.channels[id], prefill?.brief);
    setChannelId(id);
    setValues((current) => {
      const next = { ...current };
      for (const field of Object.keys(after) as (keyof FormValues)[]) {
        if (current[field] === before[field]) next[field] = after[field];
      }
      return next;
    });
  };

  const needsFolder = values.projectFolder.trim() === '';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!channelId) return;
    setSaving(true);
    setError(null);
    try {
      const agent = await api.createAgent({
        name: values.name.trim(),
        channelId,
        projectFolder: values.projectFolder.trim() || undefined,
        brief: values.brief.trim(),
        model: values.model.trim() || undefined,
        startedOnTask: prefill?.startedOnTask,
      });
      dispatch({ type: 'adopt', event: { type: 'agent', agent } });
      dispatch({ type: 'open-thread', threadId: agent.homeThreadId });
      onClose();
    } catch (failure) {
      setError(describeError(failure));
      setSaving(false);
    }
  };

  const canSubmit = !saving && channelId !== null && values.name.trim() !== '' && values.brief.trim() !== '' && !needsFolder;

  return (
    <Dialog title="New Agent" onClose={onClose}>
      <form className="form" onSubmit={(event) => void submit(event)}>
        {prefill && (
          <p className="hint">
            This Agent starts on the Task "{state.threads[prefill.startedOnTask]?.title ?? prefill.startedOnTask}" and claims it.
          </p>
        )}
        <label>
          Name
          <input value={values.name} onChange={(event) => set('name', event.target.value)} autoFocus required />
        </label>
        <label>
          Channel
          <select value={channelId ?? ''} onChange={(event) => changeChannel(event.target.value as ChannelId)}>
            {channels.map((option) => (
              <option key={option.id} value={option.id}>{channelLabel(option.name)}</option>
            ))}
          </select>
        </label>
        <label>
          Project folder
          <input
            value={values.projectFolder}
            onChange={(event) => set('projectFolder', event.target.value)}
            placeholder="C:\Users\you\Desktop\my-project"
          />
          {needsFolder && channel && (
            <span className="hint">{channelLabel(channel.name)} has no Project folder. Enter the folder this Agent works in.</span>
          )}
        </label>
        <label>
          Brief
          <textarea value={values.brief} onChange={(event) => set('brief', event.target.value)} rows={6} required />
          {channel?.starter && (
            <span className="hint">The Starter command is filled in ahead of your brief. Clear it for a one-off Agent.</span>
          )}
        </label>
        <label>
          Model
          <input value={values.model} onChange={(event) => set('model', event.target.value)} placeholder="default" />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="form-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={!canSubmit}>
            {saving ? 'Starting' : 'Start Agent'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
