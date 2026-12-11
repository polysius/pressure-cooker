import { useState, type FormEvent } from 'react';
import type { Channel } from '../../core/model';
import { api, describeError } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { Dialog } from './Dialog';

interface ChannelFormProps {
  /** The Channel to edit, or null to create one. */
  channel: Channel | null;
  onClose: () => void;
}

export function ChannelForm({ channel, onClose }: ChannelFormProps) {
  const { dispatch } = useBoard();
  const [name, setName] = useState(channel?.name.replace(/^#+/, '') ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const input = { name: name.trim().replace(/^#+/, '') };
    try {
      const saved = channel ? await api.updateChannel(channel.id, input) : await api.createChannel(input);
      dispatch({ type: 'adopt', event: { type: 'channel', channel: saved } });
      if (!channel) dispatch({ type: 'select-channel', channelId: saved.id });
      onClose();
    } catch (failure) {
      setError(describeError(failure));
      setSaving(false);
    }
  };

  return (
    <Dialog title={channel ? 'Edit Channel' : 'New Channel'} onClose={onClose}>
      <form className="form" onSubmit={(event) => void submit(event)}>
        <label>
          Name
          <input value={name} onChange={(event) => setName(event.target.value)} autoFocus required />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="form-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={saving || name.trim() === ''}>
            {saving ? 'Saving' : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
