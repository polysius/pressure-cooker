// The UI store's reducer, which is plain data in and out.
import { describe, expect, it } from 'vitest';
import { defaultSettings, type Agent, type AgentId, type Thread, type LoggedEvent, type Seq, type Settings } from '../../src/core/model';
import type { Snapshot } from '../../src/ui/board/api';
import { activeThreads, initialState, reducer, type BoardState } from '../../src/ui/board/state';

const settings: Settings = { ...defaultSettings, rootFolder: 'C:\\Pressure Cooker' };
const ada = 'ag_ada' as AgentId;

function snapshot(heldDeliveries: Record<string, number>): Snapshot {
  return { channels: [], threads: [], agents: [], guests: [], settings, heldDeliveries, seq: 5 as Seq };
}

function loopGuard(heldCount: number, seq: number): LoggedEvent {
  return { seq: seq as Seq, at: '2026-01-01T00:00:00.000Z', event: { type: 'loop-guard', agentId: ada, heldCount } };
}

describe('the loop-guard warning', () => {
  it('is shown after a reload, because the snapshot carries the held counts', () => {
    const state = reducer(initialState, { type: 'snapshot', snapshot: snapshot({ [ada]: 3 }) });
    expect(state.heldDeliveries).toEqual({ [ada]: 3 });
  });

  it('follows the events: it appears when Deliveries are held and clears when the Owner releases them', () => {
    let state: BoardState = reducer(initialState, { type: 'snapshot', snapshot: snapshot({}) });
    state = reducer(state, { type: 'logged', logged: loopGuard(2, 6) });
    expect(state.heldDeliveries[ada]).toBe(2);

    state = reducer(state, { type: 'logged', logged: loopGuard(0, 7) });
    expect(state.heldDeliveries[ada]).toBe(0);
  });

  it('is replaced by a newer snapshot, so a warning cleared while the screen was away does not come back', () => {
    let state = reducer(initialState, { type: 'snapshot', snapshot: snapshot({ [ada]: 3 }) });
    state = reducer(state, { type: 'snapshot', snapshot: snapshot({}) });
    expect(state.heldDeliveries).toEqual({});
  });
});

describe('activeThreads', () => {
  const agentThread = (id: string, agentId: string, lastActivityAt: string) =>
    ({ id, kind: 'agent', agentId, lastActivityAt }) as unknown as Thread;
  const agent = (id: string, status: Agent['status']) => ({ id, status }) as unknown as Agent;

  it('lists the Threads whose current Agent is Working, newest activity first', () => {
    const state: BoardState = {
      ...initialState,
      threads: {
        a: agentThread('a', 'ag1', '2026-01-01T10:00:00Z'),
        b: agentThread('b', 'ag2', '2026-01-01T12:00:00Z'),
        c: agentThread('c', 'ag3', '2026-01-01T11:00:00Z'),
        n: { id: 'n', kind: 'note', lastActivityAt: '2026-01-01T13:00:00Z' } as unknown as Thread,
      },
      agents: { ag1: agent('ag1', 'working'), ag2: agent('ag2', 'working'), ag3: agent('ag3', 'idle') },
    };
    expect(activeThreads(state).map((thread) => thread.id)).toEqual(['b', 'a']);
  });

  it('follows a Fresh session: the Thread leaves the list when its new Agent is not Working', () => {
    const state: BoardState = {
      ...initialState,
      threads: { a: agentThread('a', 'ag2', '2026-01-01T10:00:00Z') },
      agents: { ag1: agent('ag1', 'working'), ag2: agent('ag2', 'idle') },
    };
    expect(activeThreads(state)).toEqual([]);
  });
});
