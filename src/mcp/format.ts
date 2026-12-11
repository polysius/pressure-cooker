// How the MCP tools word what they return: compact text with names instead of ids, except where an id is needed to act.
import type { Author } from '../core/model';
import { describeStatus } from '../core/tasks';
import type { BoardView, Channel, Message, Thread } from './api-client';

export function authorName(author: Author, board: BoardView): string {
  switch (author.kind) {
    case 'owner':
      return 'the Owner';
    case 'agent':
      return agentLabel(author.agentId, board);
    case 'guest':
      return `${board.guests.find((g) => g.id === author.guestId)?.name ?? 'a Guest'} (Guest)`;
    case 'app':
      return 'Pressure Cooker';
  }
}

/** Every Agent is called @janko, so the Thread it belongs to tells them apart. */
function agentLabel(agentId: string, board: BoardView): string {
  const agent = board.agents.find((a) => a.id === agentId);
  if (!agent) return 'an Agent';
  const thread = board.threads.find((t) => t.id === agent.threadId);
  return thread ? `@${agent.name} (thread "${thread.title}")` : `@${agent.name}`;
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
  return channels.map((c) => `#${c.name}  (id ${c.id})`).join('\n');
}

export function formatThreads(threads: readonly Thread[], channel: Channel, board: BoardView): string {
  if (threads.length === 0) return `No matching threads in #${channel.name}.`;
  const lines = threads.map((t) => {
    const home = t.kind === 'agent' ? '  (has an Agent)' : '';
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
    case 'notice':
      return `${who}, ${message.createdAt} (notice): ${body.text}`;
    case 'run-card': {
      const how = body.freshSession ? 'fresh session' : 'current session';
      return `${who}, ${message.createdAt}:\nRun card (${body.state}): ${body.command}, ${how}\n${body.brief}`;
    }
    case 'tool': {
      if (!includeToolCalls) return null;
      const output = body.output === null ? 'no result yet' : clip(body.output);
      const result = `=> ${body.isError ? 'error: ' : ''}${output}`;
      // A subagent's call hangs under the call that started it.
      if (body.parentToolUseId !== null) {
        return `  \u21b3 ${body.name} ${message.createdAt}: ${clip(JSON.stringify(body.input))}\n    ${result}`;
      }
      return `${who}, ${message.createdAt} (tool call ${body.name}): ${clip(JSON.stringify(body.input))}\n${result}`;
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

/** "Ready", "Claimed by ada", "Blocked by ada: need the API key", "Failed: tests will not pass". */
function stateText(thread: Thread, board: BoardView): string {
  if (!thread.task) return 'not a Task';
  const { status } = thread.task;
  const agentName = (id: string) => board.agents.find((a) => a.id === id)?.name ?? id;
  const words = describeStatus(status, agentName);
  if (status.state === 'blocked') return `${words}: ${status.reason}`;
  if (status.state === 'failed' && status.reason) return `${words}: ${status.reason}`;
  return words;
}

/** One Task on one line: its id, state, title, Labels, Assignee and the state of each Dependency. */
export function formatTaskLine(task: Thread, board: BoardView): string {
  const parts = [`${task.id}  [${stateText(task, board)}]  "${task.title}"`];
  if (Object.keys(task.labels).length > 0) parts.push(labelList(task).trim());
  const assignee = task.task?.assignee;
  if (assignee) parts.push(`assignee: ${board.agents.find((a) => a.id === assignee)?.name ?? assignee}`);
  const dependencies = (task.task?.dependsOn ?? []).map((id) => {
    const dependency = board.threads.find((t) => t.id === id);
    return `${id} (${dependency ? stateText(dependency, board) : 'unknown'})`;
  });
  if (dependencies.length > 0) parts.push(`depends on: ${dependencies.join(', ')}`);
  return parts.join('  ');
}

export function formatTasks(tasks: readonly Thread[], board: BoardView): string {
  if (tasks.length === 0) return 'No matching Tasks.';
  return [`${tasks.length} Task${tasks.length === 1 ? '' : 's'}, oldest first:`, ...tasks.map((t) => formatTaskLine(t, board))].join('\n');
}

export function formatLabels(thread: Thread): string {
  const pairs = Object.entries(thread.labels).map(([key, value]) => `${key}=${value}`);
  return `Labels on ${thread.id}: ${pairs.length === 0 ? 'none' : pairs.join(', ')}`;
}
