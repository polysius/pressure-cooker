// The Task state machine as one table, from docs/v1-design.md. It is pure: the Board feeds it facts and applies its answer.
import type { AgentId, Author, TaskState, TaskStatus } from './model';

export type TaskCommand =
  | { action: 'claim' }
  | { action: 'complete' }
  | { action: 'fail'; reason: string | null }
  | { action: 'block'; reason: string }
  | { action: 'unblock' }
  | { action: 'release' }
  | { action: 'cancel' }
  | { action: 'reopen' }
  /** Changes who may claim next, not the state. The Board stores the new Assignee. */
  | { action: 'assign'; assignee: AgentId | null };

export type TaskAction = TaskCommand['action'];

/** What the table cannot know by itself. */
export interface TaskFacts {
  /** True when every Dependency is Completed, which decides between Ready and Waiting. */
  allDependenciesCompleted: boolean;
  /** The Assignee, if the Owner named one. */
  assignee: AgentId | null;
  agentName(id: AgentId): string;
  isEnded(id: AgentId): boolean;
}

export type TaskDecision =
  | { ok: true; status: TaskStatus }
  | { ok: false; code: 'conflict' | 'forbidden'; message: string };

/** Who may take a row. Each says which kinds of author it admits and, for an Agent, which Agent. */
type Who = 'owner' | 'holder' | 'holder-or-janko' | 'any-agent';

interface Transition {
  action: TaskAction;
  from: readonly TaskState[];
  who: Who;
  to(command: TaskCommand, status: TaskStatus, actor: Author, facts: TaskFacts): TaskStatus;
}

const readyOrWaiting = (_command: TaskCommand, _status: TaskStatus, _actor: Author, facts: TaskFacts): TaskStatus =>
  facts.allDependenciesCompleted ? { state: 'ready' } : { state: 'waiting' };

const keep = (_command: TaskCommand, status: TaskStatus): TaskStatus => status;

function agentIdOf(actor: Author): AgentId {
  if (actor.kind !== 'agent') throw new Error(`A ${actor.kind} is not an Agent`);
  return actor.agentId;
}

function holderOf(status: TaskStatus): AgentId {
  if (status.state !== 'claimed' && status.state !== 'blocked') throw new Error(`A ${status.state} Task has no Claim holder`);
  return status.claimedBy;
}

function reasonOf(command: TaskCommand): string | null {
  return command.action === 'fail' || command.action === 'block' ? command.reason : null;
}

export const taskStates = ['waiting', 'ready', 'claimed', 'blocked', 'completed', 'failed', 'canceled'] as const satisfies readonly TaskState[];
const unsettled: readonly TaskState[] = ['waiting', 'ready', 'claimed', 'blocked', 'failed'];

export const transitions: readonly Transition[] = [
  { action: 'claim', from: ['ready'], who: 'any-agent', to: (_c, _s, actor) => ({ state: 'claimed', claimedBy: agentIdOf(actor) }) },
  { action: 'complete', from: ['claimed', 'blocked'], who: 'holder', to: () => ({ state: 'completed' }) },
  { action: 'complete', from: unsettled, who: 'owner', to: () => ({ state: 'completed' }) },
  { action: 'fail', from: ['claimed', 'blocked'], who: 'holder', to: (command) => ({ state: 'failed', reason: reasonOf(command) }) },
  { action: 'block', from: ['claimed'], who: 'holder', to: (command, status) => ({ state: 'blocked', claimedBy: holderOf(status), reason: reasonOf(command) ?? '' }) },
  { action: 'unblock', from: ['blocked'], who: 'owner', to: (_c, status) => ({ state: 'claimed', claimedBy: holderOf(status) }) },
  { action: 'release', from: ['claimed', 'blocked'], who: 'holder-or-janko', to: readyOrWaiting },
  { action: 'cancel', from: unsettled, who: 'owner', to: () => ({ state: 'canceled' }) },
  { action: 'reopen', from: ['completed', 'failed', 'canceled'], who: 'owner', to: readyOrWaiting },
  { action: 'assign', from: taskStates, who: 'owner', to: keep },
];

/** What the Owner may do to a Task in this state, straight from the table, so the UI never offers a refused action. Assigning is always allowed and is left out. */
export function ownerActionsFor(state: TaskState): TaskAction[] {
  const rows = transitions.filter((row) => row.who === 'owner' && row.action !== 'assign' && row.from.includes(state));
  return [...new Set(rows.map((row) => row.action))];
}

const authorKindsOf: Record<Who, readonly Author['kind'][]> = {
  owner: ['owner'],
  holder: ['agent'],
  'holder-or-janko': ['agent', 'janko'],
  'any-agent': ['agent'],
};

const stateWords: Record<TaskState, string> = {
  waiting: 'Waiting for its Dependencies',
  ready: 'Ready',
  claimed: 'Claimed',
  blocked: 'Blocked',
  completed: 'Completed',
  failed: 'Failed',
  canceled: 'Canceled',
};

/** "Claimed by build-2", "Ready". Used by refusals and by the Board's notes. */
export function describeStatus(status: TaskStatus, agentName: (id: AgentId) => string): string {
  if (status.state === 'claimed' || status.state === 'blocked') {
    return `${stateWords[status.state]} by ${agentName(status.claimedBy)}`;
  }
  return stateWords[status.state];
}

/** Why this author may not take this row, or null if they may. Pressure Cooker's own release is allowed only for an Ended holder. */
function identityRefusal(who: Who, actor: Author, status: TaskStatus, command: TaskCommand, facts: TaskFacts): string | null {
  switch (who) {
    case 'owner':
      return null;
    case 'any-agent': {
      if (actor.kind !== 'agent') return null;
      if (facts.isEnded(actor.agentId)) return `${facts.agentName(actor.agentId)} is Ended and cannot Claim Tasks.`;
      if (facts.assignee !== null && facts.assignee !== actor.agentId) {
        return `This Task is assigned to ${facts.agentName(facts.assignee)}, so only that Agent can Claim it.`;
      }
      return null;
    }
    case 'holder':
    case 'holder-or-janko': {
      const holder = holderOf(status);
      if (actor.kind === 'janko') {
        return facts.isEnded(holder) ? null : 'Pressure Cooker releases a Claim only when its Agent is Ended.';
      }
      if (actor.kind === 'agent' && actor.agentId === holder) return null;
      return `Only ${facts.agentName(holder)}, who holds the Claim, can ${command.action} this Task.`;
    }
  }
}

const authorWords: Record<Author['kind'], string> = { owner: 'The Owner', agent: 'An Agent', guest: 'A Guest', janko: 'Pressure Cooker' };

/**
 * The one place that answers "may this author do this to this Task, and what does it become?".
 * Refusals follow one order: an author kind that can never do the action is forbidden,
 * then a state the action does not allow is a conflict, then the wrong identity is forbidden.
 */
export function decide(command: TaskCommand, status: TaskStatus, actor: Author, facts: TaskFacts): TaskDecision {
  const rows = transitions.filter((row) => row.action === command.action);
  const forKind = rows.filter((row) => authorKindsOf[row.who].includes(actor.kind));
  if (forKind.length === 0) return { ok: false, code: 'forbidden', message: `${authorWords[actor.kind]} cannot ${command.action} a Task.` };

  const forState = forKind.filter((row) => row.from.includes(status.state));
  if (forState.length === 0) {
    return { ok: false, code: 'conflict', message: `This Task is ${describeStatus(status, facts.agentName)}.` };
  }

  let refusal: string | null = null;
  for (const row of forState) {
    refusal = identityRefusal(row.who, actor, status, command, facts);
    if (refusal === null) return { ok: true, status: row.to(command, status, actor, facts) };
  }
  return { ok: false, code: 'forbidden', message: refusal ?? 'Not allowed.' };
}

export interface NoteNames {
  /** Who did it: "The Owner", an Agent's name or "Pressure Cooker". */
  who: string;
  /** The Agent that held the Claim before the change, if any. */
  holder: string | null;
  /** True when Pressure Cooker made the change, which only happens when an Ended Agent's Claim is released. */
  byJanko: boolean;
  /** The Agent named as Assignee by an `assign` command. */
  assignee: string | null;
}

/** The short line Pressure Cooker posts in the Task thread after a change. Notes are never Delivered. */
export function noteFor(command: TaskCommand, names: NoteNames): string {
  const { who } = names;
  switch (command.action) {
    case 'claim':
      return `${who} claimed this Task.`;
    case 'complete':
      return `${who} completed this Task.`;
    case 'fail':
      return command.reason ? `${who} failed this Task: ${command.reason}` : `${who} failed this Task.`;
    case 'block':
      return `Blocked by ${who}: ${command.reason}`;
    case 'unblock':
      return `${who} unblocked this Task.`;
    case 'release':
      return names.holder !== null && names.byJanko
        ? `${names.holder} was Ended, so this Task was released.`
        : `${who} released this Task.`;
    case 'cancel':
      return `${who} canceled this Task.`;
    case 'reopen':
      return `${who} reopened this Task.`;
    case 'assign':
      return names.assignee === null
        ? `${who} cleared this Task's Assignee.`
        : `${who} made ${names.assignee} the Assignee of this Task.`;
  }
}
