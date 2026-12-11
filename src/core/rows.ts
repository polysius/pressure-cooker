// The one place database rows become model types. Everything read from SQLite passes through here.
import type { SQLOutputValue } from 'node:sqlite';
import {
  agentIdSchema,
  authorSchema,
  channelIdSchema,
  effortSchema,
  guestIdSchema,
  labelsSchema,
  messageBodySchema,
  messageIdSchema,
  starterSchema,
  threadIdSchema,
} from './codec';
import type {
  Agent,
  AgentStatus,
  BoardEvent,
  Channel,
  Delivery,
  DeliveryState,
  Guest,
  LoggedEvent,
  Message,
  Seq,
  TaskStatus,
  Thread,
  ThreadId,
} from './model';

export type Row = Record<string, SQLOutputValue>;

function text(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') throw new Error(`Corrupt row: column ${column} should be text`);
  return value;
}

function textOrNull(row: Row, column: string): string | null {
  const value = row[column];
  if (value === null || value === undefined) return null;
  return text(row, column);
}

function int(row: Row, column: string): number {
  const value = row[column];
  if (typeof value !== 'number' && typeof value !== 'bigint') {
    throw new Error(`Corrupt row: column ${column} should be a number`);
  }
  return Number(value);
}

function json(row: Row, column: string): unknown {
  return JSON.parse(text(row, column));
}

export function channelFromRow(row: Row): Channel {
  const starterJson = textOrNull(row, 'starter');
  return {
    id: channelIdSchema.parse(text(row, 'id')),
    name: text(row, 'name'),
    projectFolder: textOrNull(row, 'project_folder'),
    starter: starterJson === null ? null : starterSchema.parse(JSON.parse(starterJson)),
    createdAt: text(row, 'created_at'),
  };
}

function taskStatusFromRow(row: Row): TaskStatus {
  const state = text(row, 'task_state');
  const claimedBy = () => agentIdSchema.parse(requireText(row, 'claimed_by'));
  switch (state) {
    case 'waiting':
    case 'ready':
    case 'completed':
    case 'canceled':
      return { state };
    case 'claimed':
      return { state, claimedBy: claimedBy() };
    case 'blocked':
      return { state, claimedBy: claimedBy(), reason: textOrNull(row, 'blocked_reason') ?? '' };
    case 'failed':
      return { state, reason: textOrNull(row, 'failed_reason') };
    default:
      throw new Error(`Corrupt row: unknown task state ${state}`);
  }
}

function requireText(row: Row, column: string): string {
  const value = textOrNull(row, column);
  if (value === null) throw new Error(`Corrupt row: column ${column} should not be null`);
  return value;
}

/** The task columns of a thread row for a status. Writing all four at once means no stale holder or reason survives a change. */
export function taskStatusColumns(status: TaskStatus): {
  taskState: string;
  claimedBy: string | null;
  blockedReason: string | null;
  failedReason: string | null;
} {
  return {
    taskState: status.state,
    claimedBy: status.state === 'claimed' || status.state === 'blocked' ? status.claimedBy : null,
    blockedReason: status.state === 'blocked' ? status.reason : null,
    failedReason: status.state === 'failed' ? status.reason : null,
  };
}

export function threadFromRow(row: Row, dependsOn: readonly ThreadId[]): Thread {
  const base = {
    id: threadIdSchema.parse(text(row, 'id')),
    channelId: channelIdSchema.parse(text(row, 'channel_id')),
    title: text(row, 'title'),
    labels: labelsSchema.parse(json(row, 'labels')),
    createdBy: authorSchema.parse(json(row, 'created_by')),
    createdAt: text(row, 'created_at'),
    lastActivityAt: text(row, 'last_activity_at'),
  };
  const kind = text(row, 'kind');
  switch (kind) {
    case 'plain':
      return { ...base, kind };
    case 'home':
      return { ...base, kind, agentId: agentIdSchema.parse(requireText(row, 'agent_id')) };
    case 'task': {
      const assignee = textOrNull(row, 'assignee');
      return {
        ...base,
        kind,
        task: {
          status: taskStatusFromRow(row),
          assignee: assignee === null ? null : agentIdSchema.parse(assignee),
          dependsOn,
        },
      };
    }
    default:
      throw new Error(`Corrupt row: unknown thread kind ${kind}`);
  }
}

export function messageFromRow(row: Row): Message {
  return {
    id: messageIdSchema.parse(text(row, 'id')),
    threadId: threadIdSchema.parse(text(row, 'thread_id')),
    author: authorSchema.parse(json(row, 'author')),
    body: messageBodySchema.parse(json(row, 'body')),
    createdAt: text(row, 'created_at'),
  };
}

function agentStatusFromRow(row: Row): AgentStatus {
  const status = text(row, 'status');
  if (status === 'working' || status === 'idle' || status === 'ended') return status;
  throw new Error(`Corrupt row: unknown agent status ${status}`);
}

export function agentFromRow(row: Row): Agent {
  const handedOffFrom = textOrNull(row, 'handed_off_from');
  const startedOnTask = textOrNull(row, 'started_on_task');
  const effort = textOrNull(row, 'effort');
  return {
    id: agentIdSchema.parse(text(row, 'id')),
    name: text(row, 'name'),
    channelId: channelIdSchema.parse(text(row, 'channel_id')),
    homeThreadId: threadIdSchema.parse(text(row, 'home_thread_id')),
    projectFolder: text(row, 'project_folder'),
    model: textOrNull(row, 'model'),
    effort: effort === null ? null : effortSchema.parse(effort),
    sessionId: textOrNull(row, 'session_id'),
    status: agentStatusFromRow(row),
    backgroundTasks: int(row, 'background_tasks'),
    handedOffFrom: handedOffFrom === null ? null : agentIdSchema.parse(handedOffFrom),
    startedOnTask: startedOnTask === null ? null : threadIdSchema.parse(startedOnTask),
    createdAt: text(row, 'created_at'),
  };
}

export function guestFromRow(row: Row): Guest {
  return {
    id: guestIdSchema.parse(text(row, 'id')),
    name: text(row, 'name'),
    createdAt: text(row, 'created_at'),
  };
}

export function deliveryFromRow(row: Row): Delivery {
  const state = text(row, 'state');
  if (state !== 'pending' && state !== 'held' && state !== 'sent' && state !== 'dropped') {
    throw new Error(`Corrupt row: unknown delivery state ${state}`);
  }
  const deliveryState: DeliveryState = state;
  return {
    agentId: agentIdSchema.parse(text(row, 'agent_id')),
    messageId: messageIdSchema.parse(text(row, 'message_id')),
    state: deliveryState,
  };
}

export function loopCountFromRow(row: Row): number {
  return int(row, 'loop_count');
}

/** The events table is written only by the Board, from BoardEvent values, so its JSON is trusted. */
export function loggedEventFromRow(row: Row): LoggedEvent {
  return {
    seq: int(row, 'seq') as Seq,
    at: text(row, 'at'),
    event: JSON.parse(text(row, 'json')) as BoardEvent,
  };
}
