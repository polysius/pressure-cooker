import { useState, type FormEvent } from 'react';
import type { Thread } from '../../core/model';
import { api, describeError } from '../board/api';

/** A Thread's Labels as removable chips, plus a small field to add one as `key=value`. */
export function LabelEditor({ thread }: { thread: Thread }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const patch = async (change: Record<string, string | null>) => {
    setError(null);
    try {
      await api.patchLabels(thread.id, change);
    } catch (failure) {
      setError(describeError(failure));
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const separator = draft.indexOf('=');
    const key = draft.slice(0, separator).trim();
    const value = draft.slice(separator + 1).trim();
    if (separator < 1 || value === '') {
      setError('Write a Label as key=value, for example kind=bug.');
      return;
    }
    await patch({ [key]: value });
    setDraft('');
  };

  return (
    <div className="label-editor">
      <span className="chips">
        {Object.entries(thread.labels).map(([key, value]) => (
          <span key={key} className="chip">
            {key}={value}
            <button type="button" className="chip-remove" aria-label={`Remove Label ${key}`} onClick={() => void patch({ [key]: null })}>
              ×
            </button>
          </span>
        ))}
      </span>
      <form onSubmit={(event) => void add(event)}>
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Add Label key=value"
          aria-label="Add Label"
          size={18}
        />
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
