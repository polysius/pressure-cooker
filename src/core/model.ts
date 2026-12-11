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

/**
 * Who wrote a Message or made a change. `app` is Pressure Cooker itself, for Notices such as an expired sign-in.
 * It is not called `janko`, because every Agent is called @janko.
 */
export type Author =
  | { kind: 'owner' }
  | { kind: 'agent'; agentId: AgentId }
  | { kind: 'guest'; guestId: GuestId }
  | { kind: 'app' };

/** How much thinking `claude --effort` is asked for. */
export const efforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof efforts)[number];

/** The name every Agent has. The Owner writes @janko to start one, and Agents are told apart by their Thread. */
export const AGENT_NAME = 'janko';

export interface Channel {
  id: ChannelId;
  name: string;
  /** The Channel folder's name inside the root folder. Fixed when the Channel is created, so renaming changes only the label. */
  folderName: string;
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

/**
 * The kind of a Thread decides Delivery.
 * - `note`: a Thread with no Agent. Nothing is delivered from it.
 * - `agent`: a Thread with an Agent. `agentId` is its current Agent, which every reply goes to. A Fresh session
 *   replaces it. `folder` is the absolute path of the Thread folder the Agent works in.
 * - `task`: a Task, delivered to the Agent holding its Claim. Hidden from the UI since 1.2.0, kept for the later PR automation.
 */
export type ThreadKind =
  | { kind: 'note' }
  | { kind: 'agent'; agentId: AgentId; folder: string }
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
  /** When the Owner last had this Thread in view. Null until they first do. The Inbox compares the two times below with it. */
  ownerSeenAt: Timestamp | null;
  /** When an Agent last wrote the Owner's Handle in a Message here: a Mention. */
  mentionAt: Timestamp | null;
  /** When this Thread's current Agent last went from Working to Idle: Your turn. */
  yourTurnAt: Timestamp | null;
} & ThreadKind;

/**
 * What a Message carries. Only `text` is a Message in the glossary's sense and only `text` is ever Delivered.
 * `tool` is one tool call an Agent made, shown collapsed in its Thread; its output arrives later.
 * `notice` is a one-line Notice from Pressure Cooker, such as a status change. It is not called `note`, because a Note is a Thread.
 * `run-card` is a Run card: @janko proposes a skill only the Owner may start, and it runs only on the Owner's word (ADR 0007).
 */
export type MessageBody =
  | { kind: 'text'; markdown: string }
  | {
      kind: 'tool';
      toolUseId: string;
      name: string;
      input: unknown;
      output: string | null;
      isError: boolean;
      /** For a tool call a subagent made: the tool call that started that subagent. Null for the Agent's own. */
      parentToolUseId: string | null;
    }
  | { kind: 'notice'; text: string }
  | RunCard;

/**
 * Where a Run card stands. Only a `waiting` card can be run, edited or dismissed, and a Thread has at most one.
 * `replaced` means a newer card from the same Thread took its place.
 * `expired` means the session that posted it ended with a Fresh session.
 */
export type RunCardState = 'waiting' | 'ran' | 'dismissed' | 'replaced' | 'expired';

export interface RunCard {
  kind: 'run-card';
  /** The slash command, such as `/pstack:poteto-mode`. One line, starting with `/`. */
  command: string;
  /** The brief @janko wrote, with the paths of the docs it produced. The Owner can edit it while the card waits. */
  brief: string;
  /** Run it as the first Message of a Fresh session in the same Thread folder, rather than in the current session. */
  freshSession: boolean;
  state: RunCardState;
  /** The Owner Message the card posted when it ran. Null until then. */
  ranMessageId: MessageId | null;
}

export interface Message {
  id: MessageId;
  threadId: ThreadId;
  author: Author;
  body: MessageBody;
  createdAt: Timestamp;
}

export type AgentStatus = 'working' | 'idle' | 'ended';

/** An Agent works in its Thread's folder, which lives on the Thread so a Fresh session keeps it. */
export interface Agent {
  id: AgentId;
  /** AGENT_NAME for every Agent. Shown as @janko. */
  name: string;
  channelId: ChannelId;
  /** The Thread this Agent belongs to. It is that Thread's current Agent until a Fresh session replaces it. */
  threadId: ThreadId;
  /** null means the Owner's Claude Code default. */
  model: string | null;
  /** null means Claude Code's own default effort. */
  effort: Effort | null;
  /** The Claude Code session id, known after the first turn starts. Resuming uses it. */
  sessionId: string | null;
  status: AgentStatus;
  /** How many background subagents its process is running. The Agent stays Working while there are any. */
  backgroundTasks: number;
  /**
   * The Owner's Message that started this Agent. When it was started in a Note, the Agent reads the Note's earlier
   * Messages before it. null for a Fresh session, which waits for the Owner's next reply.
   */
  startMessageId: MessageId | null;
  /** The Task this Agent was started on with "Start Agent on this task", if any. Kept for the Task code. */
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
  /** What a new Agent runs on when the Owner's Message does not choose. */
  defaultModel: string;
  defaultEffort: Effort;
  /** What an Agent is told to run its coding subagents on. Its decision-making subagents use the default pair. */
  codingModel: string;
  codingEffort: Effort;
  /**
   * The root folder that holds every Channel folder. Its default depends on the machine, so it is not in
   * `defaultSettings`: the Board is opened with it.
   */
  rootFolder: string;
  /** The Owner's Handle: what Agents write, such as `@owner`, to put a Mention in the Owner's Inbox. */
  handle: string;
  /** The tint of an Agent's Messages in each Mode, as `#rrggbb`. Talking is neutral and has none. */
  modeColors: ModeColors;
}

/**
 * What a Thread's Agent is doing, worked out from the last skill run in the Thread (see the glossary). A Thread starts
 * Talking. Grilling starts when the grilling skills load, Building when poteto-mode runs, and nothing turns it back.
 */
export type Mode = 'talking' | 'grilling' | 'building';

export interface ModeColors {
  grilling: string;
  building: string;
  /** The tool lines of poteto-mode's helpers while Building, a lighter shade of `building`. */
  buildingSubagent: string;
}

export const defaultSettings: Omit<Settings, 'rootFolder'> = {
  loopLimit: 20,
  idleTimeoutMinutes: 30,
  defaultModel: 'opus',
  defaultEffort: 'xhigh',
  codingModel: 'sonnet',
  codingEffort: 'medium',
  handle: '@owner',
  modeColors: { grilling: '#3b82c4', building: '#c0392b', buildingSubagent: '#e08a80' },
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
