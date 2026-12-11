import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ChannelId } from '../../core/model';
import { api, describeError } from '../board/api';
import { activeMention, insertMention, mentionKeyAction, mentionOptions, moveHighlight } from '../board/mentions';
import { sendsMessage } from '../board/sendKey';

interface ComposerProps {
  placeholder: string;
  /** The Channel whose folders the @ list offers. */
  channelId: ChannelId;
  /** Resolves when the text was saved. A rejection keeps the text and shows the error. */
  onSend: (text: string) => Promise<void>;
  hint?: string;
  /** Extra controls next to Send, such as the model and effort for a new Thread. */
  controls?: ReactNode;
}

const DEFAULT_HINT = 'Enter to send · Shift+Enter for a new line';

export function Composer({ placeholder, channelId, onSend, hint = DEFAULT_HINT, controls }: ComposerProps) {
  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [folders, setFolders] = useState<string[]>([]);
  const [highlight, setHighlight] = useState(0);
  /** The `@` position of a mention the Owner closed with Escape. Typing another mention opens the list again. */
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const caretAfterInsert = useRef<number | null>(null);

  const mention = activeMention(text, caret);
  const options = mention ? mentionOptions(folders, mention.query) : [];
  const listOpen = mention !== null && options.length > 0 && mention.start !== closedAt;
  const typingMention = mention !== null;
  const selected = Math.min(highlight, Math.max(options.length - 1, 0));

  // The folders are read when the Owner starts a mention, so a folder an Agent just made is there.
  useEffect(() => {
    if (!typingMention) return;
    let cancelled = false;
    api
      .listFolders(channelId)
      .then((names) => {
        if (!cancelled) setFolders(names);
      })
      .catch(() => {
        // @janko is still offered when the folders cannot be read.
      });
    return () => {
      cancelled = true;
    };
  }, [typingMention, channelId]);

  useLayoutEffect(() => {
    if (caretAfterInsert.current === null) return;
    field.current?.setSelectionRange(caretAfterInsert.current, caretAfterInsert.current);
    caretAfterInsert.current = null;
  }, [text]);

  const canSend = text.trim() !== '' && !sending;

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      await onSend(text);
      setText('');
      setCaret(0);
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setSending(false);
    }
  };

  const pick = (name: string) => {
    if (!mention) return;
    const inserted = insertMention(text, mention, name);
    caretAfterInsert.current = inserted.caret;
    setText(inserted.text);
    setCaret(inserted.caret);
    setHighlight(0);
    field.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const isComposing = event.nativeEvent.isComposing;
    const action = listOpen ? mentionKeyAction({ key: event.key, isComposing }) : null;
    if (action) {
      event.preventDefault();
      if (action === 'pick') pick(options[selected] ?? options[0]!);
      else if (action === 'close') setClosedAt(mention?.start ?? null);
      else setHighlight(moveHighlight(selected, options.length, action));
      return;
    }
    if (sendsMessage({ ...event, isComposing })) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <div className="composer">
      <div className="composer-field">
        <textarea
          ref={field}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart);
            setHighlight(0);
            if (!activeMention(event.target.value, event.target.selectionStart)) setClosedAt(null);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          rows={3}
          aria-label={placeholder}
        />
        {listOpen && (
          <ul className="mention-list" role="listbox" aria-label="Mention">
            {options.map((name, index) => (
              <li
                key={name}
                role="option"
                aria-selected={index === selected}
                // mousedown, not click, so the textarea keeps focus.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(name);
                }}
              >
                @{name}
              </li>
            ))}
          </ul>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="composer-bar">
        <span className="hint">{hint}</span>
        {controls}
        <button type="button" className="primary" disabled={!canSend} onClick={() => void send()}>
          {sending ? 'Sending' : 'Send'}
        </button>
      </div>
    </div>
  );
}
