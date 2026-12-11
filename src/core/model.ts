// The Board's domain model. Every word here follows GLOSSARY.md.
// This file is the contract between the board core, the API, the Agent engine, the MCP server and the UI.

type Brand<T, B extends string> = T & { readonly __brand: B };

export type ChannelId = Brand<string, 'ChannelId'>;
export type ThreadId = Brand<string, 'ThreadId'>;
export type MessageId = Brand<string, 'MessageId'>;
export type AgentId = Brand<string, 'AgentId'>;
export type GuestId = Brand<string, 'GuestId'>;

/** A position in the Board's one ordered event log. */
export type Seq = Brand<number, 'Seq'>;

/** ISO 8601 timestamp. */
export type Timestamp = string;

/** Who wrote a Message or made a change. `janko` is Pressure Cooker itself, for plain notes such as an expired sign-in. */
export type Author =
  | { kind: 'owner' }
  | { kind: 'agent'; agentId: AgentId }
  | { kind: 'guest'; guestId: GuestId }
  | { kind: 'janko' };

/** How much thinking `claude --effort` is asked for. */
export const efforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof efforts)[number];

/** A slash command, and optionally a model and an effort, put in front of every new Agent's brief in a Channel. */
export interface Starter {
  command: string;
  model: string | null;
  effort: Effort | null;
}

export interface Channel {
  id: ChannelId;
  name: string;
  projectFolder: string | null;
  starter: Starter | null;
  createdAt: Timestamp;
}

/** `key=value` tags on a Thread. One value per key. */
export type Labels = Readonly<Record<string, string>>;

export type TaskState = 'waiting' | 'ready' | 'claimed' | 'blocked' | 'completed' | 'failed' | 'canceled';

/**
 * Where a Task stands. A Claim exists exactly while the Task is claimed or blocked,
 * so the holder lives on those two variants and nowhere else.
 */
export type TaskStatus =
  | { state: 'waiting' }
  | { state: 'ready' }
  | { state: 'claimed'; claimedBy: AgentId }
  | { state: 'blocked'; claimedBy: AgentId; reason: string }
  | { state: 'completed' }
  | { state: 'failed'; reason: string | null }
  | { state: 'canceled' };

export interface Task {
  status: TaskStatus;
  /** The one Agent the Owner allows to Claim this Task, if any. */
  assignee: AgentId | null;
  /** Tasks this Task waits on. It becomes Ready only when all of them are Completed. */
  dependsOn: readonly ThreadId[];
}

/** The kind of a Thread decides Delivery: see delivery rules in the design doc. A Home thread is never a Task. */
export type ThreadKind =
  | { kind: 'plain' }
  | { kind: 'home'; agentId: AgentId }
  | { kind: 'task'; task: Task };

export type Thread = {
  id: ThreadId;
  channelId: ChannelId;
  title: string;
  labels: Labels;
  createdBy: Author;
  createdAt: Timestamp;
  /** Time of the latest Message, for ordering the thread list. */
  lastActivityAt: Timestamp;
} & ThreadKind;

/**
 * What a Message carries. Only `text` is a Message in the glossary's sense and only `text` is ever Delivered.
 * `tool` is one tool call an Agent made, shown collapsed in its Home thread; its output arrives later.
 * `note` is a one-line notice from Pressure Cooker, such as a status change or a Hand-off.
 */
export type MessageBody =
  | { kind: 'text'; markdown: string }
  | { kind: 'tool'; toolUseId: string; name: string; input: unknown; output: string | null; isError: boolean }
  | { kind: 'note'; text: string };

export interface Message {
  id: MessageId;
  threadId: ThreadId;
  author: Author;
  body: MessageBody;
  createdAt: Timestamp;
}

export type AgentStatus = 'working' | 'idle' | 'ended';

export interface Agent {
  id: AgentId;
  name: string;
  channelId: ChannelId;
  homeThreadId: ThreadId;
  projectFolder: string;
  /** null means the Owner's Claude Code default. */
  model: string | null;
  /** null means Claude Code's own default effort. */
  effort: Effort | null;
  /** The Claude Code session id, known after the first turn starts. Resuming uses it. */
  sessionId: string | null;
  status: AgentStatus;
  /** How many background subagents its process is running. The Agent stays Working while there are any. */
  backgroundTasks: number;
  /** The Agent this one was handed off from, if any. */
  handedOffFrom: AgentId | null;
  /** The Task this Agent was started on with "Start Agent on this task", if any. */
  startedOnTask: ThreadId | null;
  createdAt: Timestamp;
}

export interface Guest {
  id: GuestId;
  name: string;
  createdAt: Timestamp;
}

export interface Settings {
  /** Loop guard: Deliveries in a row from other Agents or Guests before Pressure Cooker holds further ones. */
  loopLimit: number;
  /** Minutes an Agent may stay Idle before its process stops. */
  idleTimeoutMinutes: number;
  /** What a new Agent runs on when neither the request nor its Channel's Starter says. */
  defaultModel: string;
  defaultEffort: Effort;
  /** What an Agent is told to run its coding subagents on. Its decision-making subagents use the default pair. */
  codingModel: string;
  codingEffort: Effort;
}

export const defaultSettings: Settings = {
  loopLimit: 20,
  idleTimeoutMinutes: 30,
  defaultModel: 'opus',
  defaultEffort: 'xhigh',
  codingModel: 'sonnet',
  codingEffort: 'medium',
};

/**
 * A Delivery is a Message handed to an Agent's session. The board core decides and records Deliveries;
 * the Agent engine sends `pending` ones and marks them `sent`. The loop guard parks them as `held`.
 * Stop gives up the ones the Agent had not read as `dropped`, and a dropped Delivery is never sent.
 */
export type DeliveryState = 'pending' | 'held' | 'sent' | 'dropped';

export interface Delivery {
  agentId: AgentId;
  messageId: MessageId;
  state: DeliveryState;
}

/**
 * Every change to the Board appends one event. Events carry the whole changed entity,
 * so a client can rebuild its view by replacing entities by id, in order.
 */
export type BoardEvent =
  | { type: 'channel'; channel: Channel }
  | { type: 'thread'; thread: Thread }
  | { type: 'message'; message: Message }
  | { type: 'agent'; agent: Agent }
  | { type: 'guest'; guest: Guest }
  | { type: 'settings'; settings: Settings }
  /** The loop guard held a Delivery to this Agent; the Owner is notified. */
  | { type: 'loop-guard'; agentId: AgentId; heldCount: number };

export interface LoggedEvent {
  seq: Seq;
  at: Timestamp;
  event: BoardEvent;
}
