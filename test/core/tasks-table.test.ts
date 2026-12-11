// The Task transition table, pure. Every cell is written out by hand from the table in docs/v1-design.md,
// so the test does not ask the code what it should answer.
import { describe, expect, it } from 'vitest';
import type { AgentId, Author, TaskState, TaskStatus } from '../../src/core/model';
import { decide, noteFor, type TaskCommand, type TaskFacts } from '../../src/core/tasks';

const ada = 'ag_ada' as AgentId;
const bob = 'ag_bob' as AgentId;
const names: Record<string, string> = { ag_ada: 'ada', ag_bob: 'bob' };

const states: TaskState[] = ['waiting', 'ready', 'claimed', 'blocked', 'completed', 'failed', 'canceled'];

/** A Task in each state. Claimed and Blocked Tasks are held by ada. */
const statusOf: Record<TaskState, TaskStatus> = {
  waiting: { state: 'waiting' },
  ready: { state: 'ready' },
  claimed: { state: 'claimed', claimedBy: ada },
  blocked: { state: 'blocked', claimedBy: ada, reason: 'need a key' },
  completed: { state: 'completed' },
  failed: { state: 'failed', reason: 'broke' },
  canceled: { state: 'canceled' },
};

const actors = {
  owner: { kind: 'owner' },
  holder: { kind: 'agent', agentId: ada },
  other: { kind: 'agent', agentId: bob },
  guest: { kind: 'guest', guestId: 'gu_x' as never },
  jankoForEnded: { kind: 'janko' },
  jankoForLive: { kind: 'janko' },
} satisfies Record<string, Author>;
type ActorName = keyof typeof actors;

function facts(overrides: Partial<TaskFacts> = {}): TaskFacts {
  return {
    allDependenciesCompleted: true,
    assignee: null,
    agentName: (id) => names[id] ?? id,
    isEnded: () => false,
    ...overrides,
  };
}

const commandOf = (action: TaskCommand['action']): TaskCommand => {
  switch (action) {
    case 'fail':
      return { action, reason: 'broke' };
    case 'block':
      return { action, reason: 'need a key' };
    case 'assign':
      return { action, assignee: bob };
    default:
      return { action };
  }
};

/** One letter per state, in the order of `states`: o ok, C conflict (wrong state), F forbidden (wrong actor). */
type Row = string;
const grids: Record<TaskCommand['action'], Partial<Record<ActorName, Row>>> = {
  //            wait rdy clm blk done fail canc
  claim: {
    owner: 'FFFFFFF',
    guest: 'FFFFFFF',
    holder: 'CoCCCCC',
    other: 'CoCCCCC',
  },
  complete: {
    owner: 'ooooCoC',
    guest: 'FFFFFFF',
    holder: 'CCooCCC',
    other: 'CCFFCCC',
  },
  fail: {
    owner: 'FFFFFFF',
    guest: 'FFFFFFF',
    holder: 'CCooCCC',
    other: 'CCFFCCC',
  },
  block: {
    owner: 'FFFFFFF',
    guest: 'FFFFFFF',
    holder: 'CCoCCCC',
    other: 'CCFCCCC',
  },
  unblock: {
    owner: 'CCCoCCC',
    guest: 'FFFFFFF',
    holder: 'FFFFFFF',
    other: 'FFFFFFF',
  },
  release: {
    owner: 'FFFFFFF',
    guest: 'FFFFFFF',
    holder: 'CCooCCC',
    other: 'CCFFCCC',
    jankoForEnded: 'CCooCCC',
    jankoForLive: 'CCFFCCC',
  },
  cancel: {
    owner: 'ooooCoC',
    guest: 'FFFFFFF',
    holder: 'FFFFFFF',
    other: 'FFFFFFF',
  },
  reopen: {
    owner: 'CCCCooo',
    guest: 'FFFFFFF',
    holder: 'FFFFFFF',
    other: 'FFFFFFF',
  },
  assign: {
    owner: 'ooooooo',
    guest: 'FFFFFFF',
    holder: 'FFFFFFF',
    other: 'FFFFFFF',
  },
};

/** What an allowed command leaves behind, from the table's Result column. */
const resultOf = (action: TaskCommand['action'], from: TaskState, actorName: ActorName): TaskStatus => {
  switch (action) {
    case 'claim':
      return { state: 'claimed', claimedBy: actorName === 'other' ? bob : ada };
    case 'complete':
      return { state: 'completed' };
    case 'fail':
      return { state: 'failed', reason: 'broke' };
    case 'block':
      return { state: 'blocked', claimedBy: ada, reason: 'need a key' };
    case 'unblock':
      return { state: 'claimed', claimedBy: ada };
    case 'release':
    case 'reopen':
      return { state: 'ready' };
    case 'cancel':
      return { state: 'canceled' };
    case 'assign':
      return statusOf[from];
  }
};

describe('the Task transition table', () => {
  for (const [action, byActor] of Object.entries(grids) as [TaskCommand['action'], Partial<Record<ActorName, Row>>][]) {
    for (const [actorName, row] of Object.entries(byActor) as [ActorName, Row][]) {
      it(`${action} by ${actorName}: ${row}`, () => {
        states.forEach((state, index) => {
          const expected = row[index];
          // For claim, "holder" stands for any free Agent. ada is the one that ends up holding.
          const decision = decide(commandOf(action), statusOf[state], actors[actorName], facts({
            isEnded: (id) => actorName === 'jankoForEnded' && id === ada,
          }));
          const where = `${action} on ${state} by ${actorName}`;
          if (expected === 'o') {
            expect(decision, where).toEqual({ ok: true, status: resultOf(action, state, actorName) });
          } else {
            expect(decision, where).toMatchObject({ ok: false, code: expected === 'C' ? 'conflict' : 'forbidden' });
          }
        });
      });
    }
  }

  it('sends a released or reopened Task to Waiting while a Dependency is not Completed', () => {
    const open = facts({ allDependenciesCompleted: false });
    expect(decide({ action: 'release' }, statusOf.claimed, actors.holder, open)).toEqual({ ok: true, status: { state: 'waiting' } });
    expect(decide({ action: 'reopen' }, statusOf.failed, actors.owner, open)).toEqual({ ok: true, status: { state: 'waiting' } });
  });

  it('refuses a claim by an Ended Agent, and by an Agent the Assignee excludes', () => {
    const ended = decide({ action: 'claim' }, statusOf.ready, actors.holder, facts({ isEnded: () => true }));
    expect(ended).toEqual({ ok: false, code: 'forbidden', message: 'ada is Ended and cannot Claim Tasks.' });

    const assigned = facts({ assignee: bob });
    expect(decide({ action: 'claim' }, statusOf.ready, actors.holder, assigned)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(decide({ action: 'claim' }, statusOf.ready, actors.other, assigned)).toEqual({
      ok: true,
      status: { state: 'claimed', claimedBy: bob },
    });
  });

  it('words a refused state with the holder', () => {
    expect(decide({ action: 'claim' }, statusOf.claimed, actors.other, facts())).toEqual({
      ok: false,
      code: 'conflict',
      message: 'This Task is Claimed by ada.',
    });
  });
});

describe('the note Pressure Cooker posts', () => {
  const who = { who: 'build-2', byJanko: false, holder: 'build-2', assignee: null };
  it('says who did what', () => {
    expect(noteFor({ action: 'claim' }, who)).toBe('build-2 claimed this Task.');
    expect(noteFor({ action: 'block', reason: 'need the API key' }, who)).toBe('Blocked by build-2: need the API key');
    expect(noteFor({ action: 'fail', reason: null }, who)).toBe('build-2 failed this Task.');
    expect(noteFor({ action: 'release' }, { ...who, who: 'Pressure Cooker', byJanko: true })).toBe('build-2 was Ended, so this Task was released.');
  });
});
