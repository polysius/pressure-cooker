import { useState, type FormEvent } from 'react';
import { defaultSettings, type Settings } from '../../core/model';
import { api, describeError } from '../board/api';
import { changedSettings } from '../board/settings';
import { useBoard } from '../board/BoardProvider';
import { Dialog } from './Dialog';
import { EffortSelect } from './EffortSelect';
import { FolderField } from './FolderField';

interface SettingsFormProps {
  onClose: () => void;
}

/** The Board's settings: the model assignment for Agents and their subagents, and the two limits. */
export function SettingsForm({ onClose }: SettingsFormProps) {
  const { state, dispatch } = useBoard();
  const [values, setValues] = useState<Settings>(state.settings ?? { ...defaultSettings, rootFolder: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof Settings>(field: K, value: Settings[K]) => setValues((current) => ({ ...current, [field]: value }));
  const setNumber = (field: 'loopLimit' | 'idleTimeoutMinutes', text: string) => set(field, Number(text));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      // Only what the Owner changed is sent, so saving never stores the default root folder as a choice.
      const saved = await api.updateSettings(changedSettings(state.settings, values));
      dispatch({ type: 'adopt', event: { type: 'settings', settings: saved } });
      onClose();
    } catch (failure) {
      setError(describeError(failure));
      setSaving(false);
    }
  };

  return (
    <Dialog title="Settings" onClose={onClose}>
      <form className="form" onSubmit={(event) => void submit(event)}>
        <FolderField label="Root folder" value={values.rootFolder} onChange={(folder) => set('rootFolder', folder)} placeholder="C:\Users\you\Pressure Cooker">
          <p className="hint">Existing Threads keep their folders. New Channels and Threads use the new root.</p>
        </FolderField>
        <p className="hint">
          A new Agent runs on the default model and effort unless the Channel composer says otherwise.
          Agents are told to run the subagents that write or check code on the coding pair.
        </p>
        <div className="form-row">
          <label>
            Default model
            <input value={values.defaultModel} onChange={(event) => set('defaultModel', event.target.value)} required />
          </label>
          <label>
            Default effort
            <EffortSelect value={values.defaultEffort} onChange={(choice) => choice && set('defaultEffort', choice)} allowDefault={false} label="Default effort" />
          </label>
        </div>
        <div className="form-row">
          <label>
            Coding subagent model
            <input value={values.codingModel} onChange={(event) => set('codingModel', event.target.value)} required />
          </label>
          <label>
            Coding subagent effort
            <EffortSelect value={values.codingEffort} onChange={(choice) => choice && set('codingEffort', choice)} allowDefault={false} label="Coding subagent effort" />
          </label>
        </div>
        <div className="form-row">
          <label>
            Loop limit
            <input type="number" min={1} value={values.loopLimit} onChange={(event) => setNumber('loopLimit', event.target.value)} required />
          </label>
          <label>
            Idle timeout (minutes)
            <input
              type="number"
              min={1}
              max={1440}
              value={values.idleTimeoutMinutes}
              onChange={(event) => setNumber('idleTimeoutMinutes', event.target.value)}
              required
            />
          </label>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="form-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={saving}>{saving ? 'Saving' : 'Save'}</button>
        </div>
      </form>
    </Dialog>
  );
}
