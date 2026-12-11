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
  MessageId,
  Seq,
  Settings,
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
}

/** The model and effort a new Thread's Agent starts on, if the Message mentions @janko. Null is Claude Code's default. */
export interface AgentChoice {
  model: string | null;
  effort: Effort | null;
}

export interface ThreadWithMessages {
  thread: Thread;
  messages: Message[];
}

/** What the folder picker starts from. `defaultPath` is left out when the field is empty. */
export interface FolderPickerInput {
  title?: string;
  defaultPath?: string;
}

export const api = {
  getState: () => request<Snapshot>('GET', '/api/state'),
  getThread: (id: ThreadId) => request<ThreadWithMessages>('GET', `/api/threads/${id}`),
  createThread: (channelId: ChannelId, markdown: string, { model, effort }: AgentChoice) =>
    request<ThreadWithMessages>('POST', '/api/threads', { channelId, markdown, model, effort }),
  postMessage: (threadId: ThreadId, markdown: string, runCardId?: MessageId) =>
    request<Message>('POST', `/api/threads/${threadId}/messages`, runCardId === undefined ? { markdown } : { markdown, runCardId }),
  /** The Folder names in a Channel's folder, for the composer's @ list. */
  listFolders: async (channelId: ChannelId) =>
    (await request<{ folders: string[] }>('GET', `/api/channels/${channelId}/folders`)).folders,
  /** Ends the Thread's Agent and starts a new one in the same folder. */
  freshSession: (threadId: ThreadId) => request<Thread>('POST', `/api/threads/${threadId}/fresh-session`, {}),
  /** Saves the Owner's edits to a waiting Run card. */
  editRunCard: (messageId: MessageId, edit: { brief?: string; freshSession?: boolean }) =>
    request<Message>('PATCH', `/api/messages/${messageId}/run-card`, edit),
  /** Runs a waiting Run card with the values on screen. Answers with the Message the card posted. */
  runRunCard: (messageId: MessageId, values: { brief: string; freshSession: boolean }) =>
    request<Message>('POST', `/api/messages/${messageId}/run-card/run`, values),
  dismissRunCard: (messageId: MessageId) => request<unknown>('POST', `/api/messages/${messageId}/run-card/dismiss`, {}),
  /** A `null` value removes the key. */
  patchLabels: (threadId: ThreadId, patch: Record<string, string | null>) =>
    request<Labels>('PATCH', `/api/threads/${threadId}/labels`, patch),
  /** Tells the Board the Owner has this Thread in view, which clears its Inbox items. */
  markSeen: (threadId: ThreadId) => request<Thread>('POST', `/api/threads/${threadId}/seen`, {}),
  createChannel: (input: ChannelInput) => request<Channel>('POST', '/api/channels', input),
  updateChannel: (id: ChannelId, input: ChannelInput) => request<Channel>('PATCH', `/api/channels/${id}`, input),
  stopAgent: (id: AgentId) => request<unknown>('POST', `/api/agents/${id}/stop`, {}),
  endAgent: (id: AgentId) => request<unknown>('POST', `/api/agents/${id}/end`, {}),
  setAgentChoice: (id: AgentId, choice: AgentChoice) => request<Agent>('PATCH', `/api/agents/${id}`, choice),
  /** Opens the Windows folder picker. Null means the Owner closed it without choosing. */
  pickFolder: async (input: FolderPickerInput) =>
    (await request<{ path: string | null }>('POST', '/api/dialogs/folder', input)).path,
  updateSettings: (patch: Partial<Settings>) => request<Settings>('PATCH', '/api/settings', patch),
  /** Moves the Channel folders to the new root, and saves it as the root. */
  moveRoot: (rootFolder: string) => request<Settings>('POST', '/api/settings/root', { rootFolder }),
};

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
