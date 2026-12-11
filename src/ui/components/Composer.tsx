import { useState, type KeyboardEvent } from 'react';
import { describeError } from '../board/api';
import { sendsMessage } from '../board/sendKey';

interface ComposerProps {
  placeholder: string;
  /** Resolves when the text was saved. A rejection keeps the text and shows the error. */
  onSend: (text: string) => Promise<void>;
}

export function Composer({ placeholder, onSend }: ComposerProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSend = text.trim() !== '' && !sending;

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      await onSend(text);
      setText('');
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (sendsMessage({ ...event, isComposing: event.nativeEvent.isComposing })) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <div className="composer">
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        rows={3}
        aria-label={placeholder}
      />
      {error && <p className="error" role="alert">{error}</p>}
      <div className="composer-bar">
        <span className="hint">Enter to send · Shift+Enter for a new line</span>
        <button type="button" className="primary" disabled={!canSend} onClick={() => void send()}>
          {sending ? 'Sending' : 'Send'}
        </button>
      </div>
    </div>
  );
}
