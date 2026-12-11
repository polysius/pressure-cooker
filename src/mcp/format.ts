// How the MCP tools word what they return: compact text with names instead of ids, except where an id is needed to act.
import type { Author } from '../core/model';
import type { BoardView, Channel, Message, Thread } from './api-client';

export function authorName(author: Author, board: BoardView): string {
  switch (author.kind) {
    case 'owner':
      return 'the Owner';
    case 'agent':
      return `${board.agents.find((a) => a.id === author.agentId)?.name ?? 'an Agent'} (Agent)`;
    case 'guest':
      return `${board.guests.find((g) => g.id === author.guestId)?.name ?? 'a Guest'} (Guest)`;
    case 'janko':
      return 'Janko';
  }
}

function channelName(channelId: string, board: BoardView): string {
  return `#${board.channels.find((c) => c.id === channelId)?.name ?? channelId}`;
}

function labelList(thread: Thread): string {
  const pairs = Object.entries(thread.labels).map(([key, value]) => `${key}=${value}`);
  return pairs.length === 0 ? '' : `  labels: ${pairs.join(', ')}`;
}

export function formatChannels(channels: readonly Channel[]): string {
  if (channels.length === 0) return 'There are no channels yet.';
  return channels
    .map((c) => `#${c.name}  (id ${c.id})${c.projectFolder ? `  project folder: ${c.projectFolder}` : ''}`)
    .join('\n');
}

export function formatThreads(threads: readonly Thread[], channel: Channel, board: BoardView): string {
  if (threads.length === 0) return `No matching threads in #${channel.name}.`;
  const lines = threads.map((t) => {
    const home = t.kind === 'home' ? '  (an Agent\'s Home thread)' : '';
    return `${t.id}  "${t.title}"  by ${authorName(t.createdBy, board)}  last activity ${t.lastActivityAt}${labelList(t)}${home}`;
  });
  return [`Threads in #${channel.name}, oldest first:`, ...lines].join('\n');
}

const TOOL_TEXT_LIMIT = 300;

function clip(text: string): string {
  return text.length <= TOOL_TEXT_LIMIT ? text : `${text.slice(0, TOOL_TEXT_LIMIT)}... (${text.length - TOOL_TEXT_LIMIT} more characters)`;
}

/** One Message as text, or null when it is not shown: a tool call without `includeToolCalls`. */
function formatMessage(message: Message, board: BoardView, includeToolCalls: boolean): string | null {
  const who = authorName(message.author, board);
  const { body } = message;
  switch (body.kind) {
    case 'text':
      return `${who}, ${message.createdAt}:\n${body.markdown}`;
    case 'note':
      return `${who}, ${message.createdAt} (note): ${body.text}`;
    case 'tool': {
      if (!includeToolCalls) return null;
      const output = body.output === null ? 'no result yet' : clip(body.output);
      return `${who}, ${message.createdAt} (tool call ${body.name}): ${clip(JSON.stringify(body.input))}\n=> ${body.isError ? 'error: ' : ''}${output}`;
    }
  }
}

export function formatThread(
  thread: Thread,
  messages: readonly Message[],
  board: BoardView,
  options: { includeToolCalls: boolean; limit: number },
): string {
  const shown = messages
    .map((m) => formatMessage(m, board, options.includeToolCalls))
    .filter((text): text is string => text !== null);
  const recent = shown.slice(-options.limit);
  const omitted = shown.length - recent.length;
  return [
    `Thread ${thread.id} "${thread.title}" in ${channelName(thread.channelId, board)}${labelList(thread)}`,
    omitted > 0 ? `(${omitted} earlier messages not shown)` : null,
    ...recent.flatMap((text) => ['', text]),
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export function formatNewMessages(
  messages: readonly Message[],
  threads: readonly Thread[],
  board: BoardView,
  cursor: number,
): string {
  const entries = messages.map((m) => {
    const thread = threads.find((t) => t.id === m.threadId);
    const where = thread ? `thread ${thread.id} "${thread.title}" in ${channelName(thread.channelId, board)}` : `thread ${m.threadId}`;
    return `In ${where}\n${formatMessage(m, board, false) ?? ''}`;
  });
  return [`${messages.length} new message${messages.length === 1 ? '' : 's'}.`, '', entries.join('\n\n'), '', cursorLine(cursor)].join('\n');
}

export function cursorLine(cursor: number): string {
  return `Cursor: ${cursor}. Pass it as \`after\` to wait_for_messages to continue without missing anything.`;
}

export function formatLabels(thread: Thread): string {
  const pairs = Object.entries(thread.labels).map(([key, value]) => `${key}=${value}`);
  return `Labels on ${thread.id}: ${pairs.length === 0 ? 'none' : pairs.join(', ')}`;
}
