// What the UI needs to know about Tasks that is not a component: grouping, wording and the Start Agent brief.
import type { Agent, ChannelId, Labels, Message, TaskState, TaskStatus, Thread } from '../../core/model';
import type { BoardState } from './state';

export type TaskThread = Extract<Thread, { kind: 'task' }>;

export function isTask(thread: Thread | undefined): thread is TaskThread {
  return thread?.kind === 'task';
}

/** The order of the Tasks tab: what needs the Owner first, then what can start, then the rest. */
export const groupOrder: readonly TaskState[] = ['blocked', 'ready', 'claimed', 'waiting', 'failed', 'completed', 'canceled'];

export interface TaskGroup {
  state: TaskState;
  tasks: TaskThread[];
}

/** Ready and Waiting Tasks are a queue, so the oldest comes first. The other groups show the latest activity first. */
function compareInGroup(state: TaskState): (a: TaskThread, b: TaskThread) => number {
  const queue = state === 'ready' || state === 'waiting';
  return (a, b) => (queue ? a.createdAt.localeCompare(b.createdAt) : b.lastActivityAt.localeCompare(a.lastActivityAt));
}

/** A Channel's Tasks grouped by state in `groupOrder`. Empty groups are left out. */
export function groupTasks(tasks: readonly TaskThread[]): TaskGroup[] {
  return groupOrder
    .map((state) => ({ state, tasks: tasks.filter((task) => task.task.status.state === state).toSorted(compareInGroup(state)) }))
    .filter((group) => group.tasks.length > 0);
}

export function tasksInChannel(state: BoardState, channelId: ChannelId): TaskThread[] {
  return Object.values(state.threads).filter((thread): thread is TaskThread => isTask(thread) && thread.channelId === channelId);
}

export const stateWords: Record<TaskState, string> = {
  waiting: 'Waiting',
  ready: 'Ready',
  claimed: 'Claimed',
  blocked: 'Blocked',
  completed: 'Completed',
  failed: 'Failed',
  canceled: 'Canceled',
};

/** The Agent holding the Claim, if the Task is Claimed or Blocked. */
export function holderOf(status: TaskStatus): Agent['id'] | null {
  return status.state === 'claimed' || status.state === 'blocked' ? status.claimedBy : null;
}

/** The state in words, naming the holder where there is one: "Claimed by build-2". */
export function badgeText(status: TaskStatus, state: BoardState): string {
  const holder = holderOf(status);
  return holder === null ? stateWords[status.state] : `${stateWords[status.state]} by ${state.agents[holder]?.name ?? 'an Agent'}`;
}

/** Labels written as `key=value, key=value`. Throws a sentence the form can show. */
export function parseLabels(text: string): Labels {
  const labels: Record<string, string> = {};
  for (const part of text.split(',').map((p) => p.trim()).filter((p) => p !== '')) {
    const separator = part.indexOf('=');
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (separator < 1 || value === '') throw new Error(`Write each Label as key=value, separated by commas. "${part}" does not fit.`);
    labels[key] = value;
  }
  return labels;
}

/** The brief "Start Agent on this task" prefills: the Task's title, then its first Message. */
export function taskBrief(title: string, messages: readonly Message[]): string {
  const first = messages.find((message) => message.body.kind === 'text');
  const body = first?.body.kind === 'text' ? first.body.markdown.trim() : '';
  return body === '' || body === title ? `Work on this Task: ${title}` : `Work on this Task: ${title}\n\n${body}`;
}
