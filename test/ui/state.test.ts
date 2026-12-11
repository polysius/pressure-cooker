// The UI store's reducer, which is plain data in and out.
import { describe, expect, it } from 'vitest';
import { defaultSettings, type AgentId, type LoggedEvent, type Seq, type Settings, type ThreadId } from '../../src/core/model';
import type { Snapshot } from '../../src/ui/board/api';
import { initialState, reducer, type BoardState } from '../../src/ui/board/state';

const settings: Settings = defaultSettings;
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

describe('opening a Thread', () => {
  const thread = 'th_one' as ThreadId;

  it('counts every request, so opening the Thread that is already open can still bring its pane back', () => {
    let state: BoardState = reducer(initialState, { type: 'open-thread', threadId: thread });
    expect(state.threadOpenRequests).toBe(1);
    state = reducer(state, { type: 'open-thread', threadId: thread });
    expect(state.openThreadId).toBe(thread);
    expect(state.threadOpenRequests).toBe(2);
  });

  it('does not count closing a Thread', () => {
    const open = reducer(initialState, { type: 'open-thread', threadId: thread });
    expect(reducer(open, { type: 'open-thread', threadId: null }).threadOpenRequests).toBe(1);
  });
});
