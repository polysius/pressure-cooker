// The rules of a Run card (ADR 0007) as pure functions. The Board stores the cards and the server runs them.
import type { RunCard } from './model';

/** The one thing the Owner may write in a reply to run the waiting card. */
const RUN_REPLY = /^\s*(yes|run)\s*[.!]*\s*$/i;

/** True when the whole reply is `yes` or `run`, in any case, with only spaces and trailing `.` or `!` around it. */
export function isRunReply(markdown: string): boolean {
  return RUN_REPLY.test(markdown);
}

/** The Owner Message a card sends: the command first, so it runs as a slash command, and the brief as its arguments. */
export function runMessage(card: Pick<RunCard, 'command' | 'brief'>): string {
  return `${card.command} ${card.brief}`;
}

/** Letters, digits and `_ . : -` only, so no invisible character, `//` or space gets through. */
const SLASH_COMMAND = /^\/[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

/** Why a command cannot go on a card, or null when it can. It is one slash command name, with no arguments. */
export function commandProblem(command: string): string | null {
  if (!SLASH_COMMAND.test(command)) return 'command: must be one plain slash command, such as /pstack:poteto-mode or /grill-with-docs';
  return null;
}

/** Why a brief cannot go on a card, or null when it can. */
export function briefProblem(brief: string): string | null {
  return brief.trim() === '' ? 'brief: must not be blank' : null;
}

/** Only a waiting card can be run, edited or dismissed. */
export function isWaiting(card: Pick<RunCard, 'state'>): boolean {
  return card.state === 'waiting';
}
