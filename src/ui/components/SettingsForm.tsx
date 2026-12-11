import { useState, type FormEvent } from 'react';
import { defaultSettings, type ModeColors, type Settings } from '../../core/model';
import { api, describeError } from '../board/api';
import { changedSettings } from '../board/settings';
import { useBoard } from '../board/BoardProvider';
import { Dialog } from './Dialog';
import { EffortSelect } from './EffortSelect';
import { FolderField } from './FolderField';

interface SettingsFormProps {
  onClose: () => void;
}

const MODE_COLOR_FIELDS: { mode: keyof ModeColors; label: string }[] = [
  { mode: 'grilling', label: 'Grilling' },
  { mode: 'building', label: 'Building' },
  { mode: 'buildingSubagent', label: 'Building helpers' },
];

/** The Board's settings: the model assignment for Agents and their subagents, and the two limits. */
export function SettingsForm({ onClose }: SettingsFormProps) {
  const { state, dispatch } = useBoard();
  const [values, setValues] = useState<Settings>(state.settings ?? { ...defaultSettings, rootFolder: '' });
  const [moveFolders, setMoveFolders] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof Settings>(field: K, value: Settings[K]) => setValues((current) => ({ ...current, [field]: value }));
  const setModeColor = (mode: keyof ModeColors, color: string) => set('modeColors', { ...values.modeColors, [mode]: color });
  const setNumber = (field: 'loopLimit' | 'idleTimeoutMinutes', text: string) => set(field, Number(text));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      // Only what the Owner changed is sent, so saving never stores the default root folder as a choice.
      const { rootFolder, ...others } = changedSettings(state.settings, values);
      const moving = rootFolder !== undefined && moveFolders;
      const patch = moving ? others : { ...others, ...(rootFolder === undefined ? {} : { rootFolder }) };
      // The other fields are saved first, so a refused move does not lose them.
      if (Object.keys(patch).length > 0) {
        const saved = await api.updateSettings(patch);
        dispatch({ type: 'adopt', event: { type: 'settings', settings: saved } });
      }
      if (moving) {
        const moved = await api.moveRoot(rootFolder);
        dispatch({ type: 'adopt', event: { type: 'settings', settings: moved } });
      }
      onClose();
    } catch (failure) {
      setError(describeError(failure));
      setSaving(false);
    }
  };

  const rootChanged = state.settings !== null && values.rootFolder !== state.settings.rootFolder;

  return (
    <Dialog title="Settings" onClose={onClose}>
      <form className="form" onSubmit={(event) => void submit(event)}>
        <FolderField label="Root folder" value={values.rootFolder} onChange={(folder) => set('rootFolder', folder)} placeholder="C:\Users\you\Pressure Cooker">
          {rootChanged ? (
            <fieldset className="radio-group">
              <label>
                <input type="radio" name="move-folders" checked={moveFolders} onChange={() => setMoveFolders(true)} />
                Move the existing Channel folders to the new root
              </label>
              <label>
                <input type="radio" name="move-folders" checked={!moveFolders} onChange={() => setMoveFolders(false)} />
                Leave them where they are
              </label>
              <p className="hint">
                {moveFolders
                  ? 'Agents must be Idle. Their sessions continue in the new place.'
                  : 'Existing Threads keep their folders. New Channels and Threads use the new root.'}
              </p>
            </fieldset>
          ) : (
            <p className="hint">Existing Threads keep their folders unless you move them when you change the root.</p>
          )}
        </FolderField>
        <label>
          Handle
          <input value={values.handle} onChange={(event) => set('handle', event.target.value)} required />
        </label>
        <p className="hint">
          Agents write this to put a Thread in your Inbox. A change reaches an Agent the next time its process starts.
        </p>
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
        <fieldset className="mode-colors">
          <legend>Mode colors</legend>
          <p className="hint">Each Agent Message is tinted by the Thread's Mode when it was written. Talking has no tint.</p>
          <div className="form-row">
            {MODE_COLOR_FIELDS.map(({ mode, label }) => (
              <label key={mode}>
                {label}
                <input type="color" value={values.modeColors[mode]} onChange={(event) => setModeColor(mode, event.target.value)} />
              </label>
            ))}
          </div>
          <button type="button" onClick={() => set('modeColors', defaultSettings.modeColors)}>Reset colors</button>
        </fieldset>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="form-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={saving}>{saving ? 'Saving' : 'Save'}</button>
        </div>
      </form>
    </Dialog>
  );
}
