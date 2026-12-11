// Every call the UI makes to the board core. Requests carry no identity header, so they act as the Owner.
import type {
  Agent,
  AgentId,
  Channel,
  ChannelId,
  Effort,
  Guest,
  Labels,
  Message,
  Seq,
  Settings,
  Starter,
  Thread,
  ThreadId,
} from '../../core/model';

export interface Snapshot {
  channels: Channel[];
  threads: Thread[];
  agents: Agent[];
  guests: Guest[];
  settings: Settings;
  /** Deliveries the loop guard holds, by Agent id. Only Agents with some held are listed. */
  heldDeliveries: Record<string, number>;
  seq: Seq;
}

/** A failed call, with the server's own `{ error }` text when it sent one. */
export class ApiError extends Error {}

function isErrorPayload(payload: unknown): payload is { error: string } {
  return typeof payload === 'object' && payload !== null && typeof (payload as { error?: unknown }).error === 'string';
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Cannot reach Pressure Cooker. Check that the app is running.');
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(isErrorPayload(payload) ? payload.error : `Request failed with status ${response.status}`);
  }
  return payload as T;
}

export interface ChannelInput {
  name: string;
  projectFolder: string | null;
  starter: Starter | null;
}

export interface AgentInput {
  name: string;
  channelId: ChannelId;
  projectFolder?: string;
  brief: string;
  /** Null is Claude Code's default. Left out, the server picks the Starter's value, then the Board's default. */
  model?: string | null;
  effort?: Effort | null;
  /** Start the Agent on this Task: it claims the Task before it gets the brief. */
  startedOnTask?: ThreadId;
  /** Hand off: the finished Agent this one continues from. */
  handedOffFrom?: AgentId;
}

export interface ThreadWithMessages {
  thread: Thread;
  messages: Message[];
}

/** What a Hand off form starts from: the Agent's Project folder and the files it wrote or edited. */
export interface HandOffInfo {
  projectFolder: string;
  files: string[];
}

export interface TaskInput {
  channelId: ChannelId;
  title: string;
  markdown?: string;
  labels?: Labels;
  dependsOn?: ThreadId[];
  assignee?: AgentId | null;
}

/** The Task actions the Owner can take. Claiming, failing, blocking and releasing belong to Agents. */
export type OwnerTaskAction = 'unblock' | 'complete' | 'cancel' | 'reopen';

/** What the folder picker starts from. `defaultPath` is left out when the field is empty. */
export interface FolderPickerInput {
  title?: string;
  defaultPath?: string;
}

export const api = {
  getState: () => request<Snapshot>('GET', '/api/state'),
  getThread: (id: ThreadId) => request<ThreadWithMessages>('GET', `/api/threads/${id}`),
  createThread: (channelId: ChannelId, markdown: string) =>
    request<ThreadWithMessages>('POST', '/api/threads', { channelId, markdown }),
  postMessage: (threadId: ThreadId, markdown: string) =>
    request<Message>('POST', `/api/threads/${threadId}/messages`, { markdown }),
  /** A `null` value removes the key. */
  patchLabels: (threadId: ThreadId, patch: Record<string, string | null>) =>
    request<Labels>('PATCH', `/api/threads/${threadId}/labels`, patch),
  createChannel: (input: ChannelInput) => request<Channel>('POST', '/api/channels', input),
  updateChannel: (id: ChannelId, input: ChannelInput) => request<Channel>('PATCH', `/api/channels/${id}`, input),
  createAgent: (input: AgentInput) => request<Agent>('POST', '/api/agents', input),
  getHandOff: (id: AgentId) => request<HandOffInfo>('GET', `/api/agents/${id}/handoff`),
  stopAgent: (id: AgentId) => request<unknown>('POST', `/api/agents/${id}/stop`, {}),
  endAgent: (id: AgentId) => request<unknown>('POST', `/api/agents/${id}/end`, {}),
  createTask: (input: TaskInput) => request<ThreadWithMessages>('POST', '/api/tasks', input),
  makeTask: (threadId: ThreadId) => request<ThreadWithMessages>('POST', `/api/threads/${threadId}/task`, {}),
  taskAction: (taskId: ThreadId, action: OwnerTaskAction) => request<Thread>('POST', `/api/tasks/${taskId}/${action}`, {}),
  setAssignee: (taskId: ThreadId, assignee: AgentId | null) => request<Thread>('PATCH', `/api/tasks/${taskId}`, { assignee }),
  setAgentChoice: (id: AgentId, choice: { model: string | null; effort: Effort | null }) =>
    request<Agent>('PATCH', `/api/agents/${id}`, choice),
  /** Opens the Windows folder picker. Null means the Owner closed it without choosing. */
  pickFolder: async (input: FolderPickerInput) =>
    (await request<{ path: string | null }>('POST', '/api/dialogs/folder', input)).path,
  updateSettings: (patch: Partial<Settings>) => request<Settings>('PATCH', '/api/settings', patch),
};

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
