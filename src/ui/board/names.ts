// How the UI says who wrote something, and when. Words follow GLOSSARY.md.
import type { Author } from '../../core/model';
import type { BoardState } from './state';

export function authorName(state: BoardState, author: Author): string {
  switch (author.kind) {
    case 'owner':
      return 'You';
    case 'app':
      return 'Pressure Cooker';
    case 'agent':
      {
      const agent = state.agents[author.agentId];
      return agent ? `@${agent.name}` : 'Unknown Agent';
    }
    case 'guest':
      return state.guests[author.guestId]?.name ?? 'Unknown Guest';
  }
}

/** Channel names are shown with a leading #, whether or not the stored name has one. */
export function channelLabel(name: string): string {
  return `#${name.replace(/^#+/, '')}`;
}

const timeOnly = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dateAndTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function formatTime(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  return date.toDateString() === today.toDateString() ? timeOnly.format(date) : dateAndTime.format(date);
}
