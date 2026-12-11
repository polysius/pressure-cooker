import { useId, useState, type ReactNode } from 'react';
import { api, describeError } from '../board/api';

interface FolderFieldProps {
  label: string;
  value: string;
  onChange: (folder: string) => void;
  placeholder?: string;
  /** Shown under the field, such as why it is needed. */
  children?: ReactNode;
}

/** A folder text field with a Browse button that opens the Windows folder picker. */
export function FolderField({ label, value, onChange, placeholder, children }: FolderFieldProps) {
  const inputId = useId();
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const browse = async () => {
    setBrowsing(true);
    setError(null);
    try {
      const path = await api.pickFolder({ title: `Choose the ${label.toLowerCase()}`, defaultPath: value.trim() || undefined });
      // null is the Owner closing the picker: the field stays as it was.
      if (path !== null) onChange(path);
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBrowsing(false);
    }
  };

  return (
    <div className="folder-field">
      <label htmlFor={inputId}>{label}</label>
      <div className="folder-row">
        <input id={inputId} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
        <button type="button" disabled={browsing} onClick={() => void browse()}>
          Browse…
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {children}
    </div>
  );
}
