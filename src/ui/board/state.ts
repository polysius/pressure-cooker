// The UI's one store. Every event from the Board replaces an entity by id, so the reducer stays a list of small puts.
import type {
  Agent,
  BoardEvent,
  Channel,
  ChannelId,
  Guest,
  LoggedEvent,
  Message,
  Seq,
  Settings,
  Thread,
  ThreadId,
} from '../../core/model';
import type { Snapshot } from './api';
import { inboxItems, type InboxItem } from './inbox';

export type Connection = 'connecting' | 'open' | 'down';

export interface ThreadMessages {
  /** False until the first GET /api/threads/:id answers. Events that arrive meanwhile are kept. */
  loaded: boolean;
  items: Message[];
}

export interface BoardState {
  /** True once the first snapshot has arrived. */
  ready: boolean;
  channels: Record<string, Channel>;
  threads: Record<string, Thread>;
  agents: Record<string, Agent>;
  guests: Record<string, Guest>;
  settings: Settings | null;
  /** Messages by thread id, only for Threads the Owner has opened. */
  messages: Record<string, ThreadMessages>;
  /** Deliveries the loop guard held, by Agent id. */
  heldDeliveries: Record<string, number>;
  selectedChannelId: ChannelId | null;
  openThreadId: ThreadId | null;
  lastSeq: Seq;
  connection: Connection;
}

export const initialState: BoardState = {
  ready: false,
  channels: {},
  threads: {},
  agents: {},
  guests: {},
  settings: null,
  messages: {},
  heldDeliveries: {},
  selectedChannelId: null,
  openThreadId: null,
  lastSeq: 0 as Seq,
  connection: 'connecting',
};

export type Action =
  | { type: 'snapshot'; snapshot: Snapshot }
  /** An event from the WebSocket. Advances lastSeq. */
  | { type: 'logged'; logged: LoggedEvent }
  /** An entity from an API response. Kept only if the event stream has not delivered it yet. */
  | { type: 'adopt'; event: BoardEvent }
  | { type: 'thread-loaded'; thread: Thread; messages: Message[] }
  | { type: 'select-channel'; channelId: ChannelId }
  | { type: 'open-thread'; threadId: ThreadId | null }
  | { type: 'connection'; connection: Connection };

function byId<T extends { id: string }>(items: T[]): Record<string, T> {
  return Object.fromEntries(items.map((item) => [item.id, item]));
}

/** Replaces the entity by id. When adopting, an entity the stream already delivered wins. */
function put<T extends { id: string }>(record: Record<string, T>, entity: T, adopting: boolean): Record<string, T> {
  if (adopting && record[entity.id]) return record;
  return { ...record, [entity.id]: entity };
}

function sortByTime(messages: Message[]): Message[] {
  return messages.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function putMessage(state: BoardState, message: Message, adopting: boolean): BoardState {
  const entry = state.messages[message.threadId];
  if (!entry) return state;
  const index = entry.items.findIndex((m) => m.id === message.id);
  if (index >= 0 && adopting) return state;
  const items = index >= 0 ? entry.items.with(index, message) : sortByTime([...entry.items, message]);
  return { ...state, messages: { ...state.messages, [message.threadId]: { ...entry, items } } };
}

function applyEvent(state: BoardState, event: BoardEvent, adopting: boolean): BoardState {
  switch (event.type) {
    case 'channel':
      return { ...state, channels: put(state.channels, event.channel, adopting) };
    case 'thread':
      return { ...state, threads: put(state.threads, event.thread, adopting) };
    case 'message':
      return putMessage(state, event.message, adopting);
    case 'agent':
      return { ...state, agents: put(state.agents, event.agent, adopting) };
    case 'guest':
      return { ...state, guests: put(state.guests, event.guest, adopting) };
    case 'settings':
      return { ...state, settings: event.settings };
    case 'loop-guard':
      return { ...state, heldDeliveries: { ...state.heldDeliveries, [event.agentId]: event.heldCount } };
  }
}

export function reducer(state: BoardState, action: Action): BoardState {
  switch (action.type) {
    case 'snapshot': {
      const { snapshot } = action;
      const channels = byId(snapshot.channels);
      const kept = state.selectedChannelId && channels[state.selectedChannelId] ? state.selectedChannelId : null;
      return {
        ...state,
        ready: true,
        channels,
        threads: byId(snapshot.threads),
        agents: byId(snapshot.agents),
        guests: byId(snapshot.guests),
        settings: snapshot.settings,
        heldDeliveries: snapshot.heldDeliveries,
        lastSeq: snapshot.seq,
        selectedChannelId: kept ?? snapshot.channels[0]?.id ?? null,
      };
    }
    case 'logged':
      return { ...applyEvent(state, action.logged.event, false), lastSeq: action.logged.seq };
    case 'adopt':
      return applyEvent(state, action.event, true);
    case 'thread-loaded': {
      const { thread, messages } = action;
      const streamed = state.messages[thread.id]?.items ?? [];
      // Messages the stream delivered while the GET was in flight are at least as new as the fetched ones.
      const streamedIds = new Set(streamed.map((m) => m.id));
      const items = sortByTime([...messages.filter((m) => !streamedIds.has(m.id)), ...streamed]);
      return {
        ...state,
        threads: put(state.threads, thread, true),
        messages: { ...state.messages, [thread.id]: { loaded: true, items } },
        selectedChannelId: state.openThreadId === thread.id ? thread.channelId : state.selectedChannelId,
      };
    }
    case 'select-channel':
      return { ...state, selectedChannelId: action.channelId, openThreadId: null };
    case 'open-thread': {
      if (action.threadId === null) return { ...state, openThreadId: null };
      const thread = state.threads[action.threadId];
      const entry = state.messages[action.threadId] ?? { loaded: false, items: [] };
      return {
        ...state,
        openThreadId: action.threadId,
        selectedChannelId: thread?.channelId ?? state.selectedChannelId,
        messages: { ...state.messages, [action.threadId]: entry },
      };
    }
    case 'connection':
      return { ...state, connection: action.connection };
  }
}

export function sortedChannels(state: BoardState): Channel[] {
  return Object.values(state.channels).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The Agent a Thread's replies go to: its current Agent. Notes have none, and Tasks are hidden from the UI. */
export function agentOfThread(thread: Thread, agents: Record<string, Agent | undefined>): Agent | undefined {
  return thread.kind === 'agent' ? agents[thread.agentId] : undefined;
}

/** The Threads whose current Agent is Working, newest activity first. */
export function activeThreads(state: BoardState): Thread[] {
  return Object.values(state.threads)
    .filter((thread) => agentOfThread(thread, state.agents)?.status === 'working')
    .toSorted((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
}

/** A Channel's Threads, newest activity first. */
export function threadsInChannel(state: BoardState, channelId: ChannelId): Thread[] {
  return Object.values(state.threads)
    .filter((thread) => thread.channelId === channelId)
    .toSorted((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
}

/** The Inbox's open items, newest first. */
export function openInboxItems(state: BoardState): InboxItem[] {
  return inboxItems(Object.values(state.threads));
}
