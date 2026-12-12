import { useState } from 'react';
import type { Message } from '../../core/model';
import { api, describeError } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { briefChanged, runCardLabel, runDisabledTitle, type RunCardBody } from '../board/runCard';
import { agentOfThread } from '../board/state';

/**
 * A skill only the Owner may start, proposed by @janko. While it waits the Owner can edit the brief,
 * choose a Fresh session, and run or dismiss it. After that it is a plain record.
 */
export function RunCardView({ message, body }: { message: Message; body: RunCardBody }) {
  const { state, dispatch } = useBoard();
  const [draft, setDraft] = useState(body.brief);
  // Held here as well as saved, so a Run clicked before the save comes back still runs what the Owner chose.
  const [freshSession, setFreshSession] = useState(body.freshSession);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const label = runCardLabel(body.state);
  if (label !== null) {
    return (
      <article className="run-card" data-state={body.state}>
        <code className="run-card-command">{body.command}</code>
        <p className="run-card-brief">{body.brief}</p>
        <p className="note">{label}</p>
      </article>
    );
  }

  const thread = state.threads[message.threadId];
  const agent = thread ? agentOfThread(thread, state.agents) : undefined;
  const disabledTitle = runDisabledTitle(freshSession, agent);

  /** Runs one call, shows its error inside the card, and says whether it worked. */
  const attempt = async (call: () => Promise<void>): Promise<boolean> => {
    setError(null);
    try {
      await call();
      return true;
    } catch (failure) {
      setError(describeError(failure));
      return false;
    }
  };

  const saveBrief = () => {
    if (briefChanged(body.brief, draft)) void attempt(() => api.editRunCard(message.id, { brief: draft }).then(() => undefined));
  };

  const saveFreshSession = (next: boolean) => {
    setFreshSession(next);
    void attempt(() => api.editRunCard(message.id, { freshSession: next }).then(() => undefined));
  };

  const run = async () => {
    setBusy(true);
    await attempt(async () => {
      const posted = await api.runRunCard(message.id, { brief: draft, freshSession });
      dispatch({ type: 'adopt', event: { type: 'message', message: posted } });
    });
    setBusy(false);
  };

  const dismiss = async () => {
    setBusy(true);
    await attempt(() => api.dismissRunCard(message.id).then(() => undefined));
    setBusy(false);
  };

  return (
    <article className="run-card" data-state="waiting">
      <code className="run-card-command">{body.command}</code>
      <textarea
        className="run-card-brief"
        aria-label="Brief"
        rows={6}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={saveBrief}
      />
      <label className="run-card-switch">
        <input type="checkbox" checked={freshSession} onChange={(event) => saveFreshSession(event.target.checked)} />
        Start the build in a Fresh session
      </label>
      <div className="run-card-actions">
        <button type="button" className="primary" disabled={busy || disabledTitle !== null} title={disabledTitle ?? undefined} onClick={() => void run()}>
          Run
        </button>
        <button type="button" disabled={busy} onClick={() => void dismiss()}>
          Dismiss
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </article>
  );
}
