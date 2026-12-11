import { useState, type FormEvent } from 'react';
import { defaultSettings, type AgentId, type Channel, type ChannelId, type ThreadId } from '../../core/model';
import { api, describeError } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { composeBrief } from '../board/briefs';
import { channelLabel } from '../board/names';
import { sortedChannels, type BoardState } from '../board/state';
import { modelChoiceFromModel, modelFromChoice, sameModelChoice, type ModelChoice } from '../board/modelChoice';
import { Dialog } from './Dialog';
import { FolderField } from './FolderField';
import { ModelSelect } from './ModelSelect';
import { DEFAULT_EFFORT, EffortSelect, effortFromChoice, type EffortChoice } from './EffortSelect';

interface FormValues {
  name: string;
  projectFolder: string;
  brief: string;
  model: ModelChoice;
  effort: EffortChoice;
}

/**
 * What each field holds until the Owner types over it: the Channel's Starter and Project folder, and a fresh name.
 * Model and effort follow the Starter, then the Board's default settings, as the server does for an Agent created without them.
 */
function defaultsFor(state: BoardState, channel: Channel | undefined, prefill: AgentPrefill | undefined): FormValues {
  const base = (channel?.name ?? 'agent').replace(/^#+/, '');
  const taken = new Set(Object.values(state.agents).map((agent) => agent.name));
  let number = 1;
  while (taken.has(`${base}-${number}`)) number += 1;

  const starter = channel?.starter;
  const settings = state.settings ?? defaultSettings;
  return {
    name: `${base}-${number}`,
    projectFolder: prefill?.projectFolder ?? channel?.projectFolder ?? '',
    brief: composeBrief(starter, prefill?.brief ?? ''),
    model: modelChoiceFromModel(starter?.model ?? settings.defaultModel),
    effort: starter?.effort ?? settings.defaultEffort,
  };
}

/**
 * What "Start Agent on this task" and Hand off fill in. `brief` is what follows the Channel's Starter,
 * so the Starter still changes with the Channel picker.
 */
export interface AgentPrefill {
  channelId: ChannelId;
  brief: string;
  /** Overrides the Channel's Project folder. A Hand off keeps the folder of the Agent it comes from. */
  projectFolder?: string;
  /** The new Agent claims this Task. */
  startedOnTask?: ThreadId;
  /** The finished Agent this one continues from. */
  handedOffFrom?: AgentId;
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
  const [values, setValues] = useState(() => defaultsFor(state, channelId ? state.channels[channelId] : undefined, prefill));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const channel = channelId ? state.channels[channelId] : undefined;
  const set = (field: 'name' | 'projectFolder' | 'brief', value: string) => setValues((current) => ({ ...current, [field]: value }));

  // Switching Channel updates every field the Owner has not changed, and keeps the ones they have.
  const changeChannel = (id: ChannelId) => {
    const before = defaultsFor(state, channel, prefill);
    const after = defaultsFor(state, state.channels[id], prefill);
    setChannelId(id);
    setValues((current) => {
      const next = { ...current };
      const follow = <K extends Exclude<keyof FormValues, 'model'>>(field: K) => {
        if (current[field] === before[field]) next[field] = after[field];
      };
      for (const field of ['name', 'projectFolder', 'brief', 'effort'] as const) follow(field);
      if (sameModelChoice(current.model, before.model)) next.model = after.model;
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
        // Claude Code's default goes as null, not as left out, so the server does not pick another.
        model: modelFromChoice(values.model),
        effort: effortFromChoice(values.effort),
        startedOnTask: prefill?.startedOnTask,
        handedOffFrom: prefill?.handedOffFrom,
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
        {prefill?.startedOnTask && (
          <p className="hint">
            This Agent starts on the Task "{state.threads[prefill.startedOnTask]?.title ?? prefill.startedOnTask}" and claims it.
          </p>
        )}
        {prefill?.handedOffFrom && (
          <p className="hint">This Agent continues the work of {state.agents[prefill.handedOffFrom]?.name ?? 'another Agent'}.</p>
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
        <FolderField label="Project folder" value={values.projectFolder} onChange={(folder) => set('projectFolder', folder)} placeholder="C:\Users\you\Desktop\my-project">
          {needsFolder && channel && (
            <span className="hint">{channelLabel(channel.name)} has no Project folder. Enter the folder this Agent works in.</span>
          )}
        </FolderField>
        <label>
          Brief
          <textarea value={values.brief} onChange={(event) => set('brief', event.target.value)} rows={6} required />
          {channel?.starter && (
            <span className="hint">The Starter command is filled in ahead of your brief. Clear it for a one-off Agent.</span>
          )}
        </label>
        <div className="form-row">
          <label>
            Model
            <ModelSelect value={values.model} onChange={(model) => setValues((current) => ({ ...current, model }))} />
          </label>
          <label>
            Effort
            <EffortSelect value={values.effort} onChange={(effort) => setValues((current) => ({ ...current, effort }))} />
          </label>
        </div>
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
