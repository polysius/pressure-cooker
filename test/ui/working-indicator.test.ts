// The line under the last Message while an Agent is Working.
import { describe, expect, it } from 'vitest';
import type { Agent, Thread } from '../../src/core/model';
import { workingIndicatorFor, workingIndicatorText } from '../../src/ui/board/workingIndicator';

describe('workingIndicatorText', () => {
  it('says only Working… with no background tasks', () => {
    expect(workingIndicatorText({ backgroundTasks: 0 })).toBe('Working…');
  });

  it('counts background tasks, singular and plural', () => {
    expect(workingIndicatorText({ backgroundTasks: 1 })).toBe('Working… · 1 background task');
    expect(workingIndicatorText({ backgroundTasks: 3 })).toBe('Working… · 3 background tasks');
  });
});

const agent = (status: Agent['status']): Agent => ({ id: 'a1', status, backgroundTasks: 2 }) as unknown as Agent;
const agentThread = { kind: 'agent', agentId: 'a1' } as unknown as Thread;

describe('workingIndicatorFor', () => {
  it('follows the current Agent', () => {
    expect(workingIndicatorFor(agentThread, { a1: agent('working') })).toBe('Working… · 2 background tasks');
    expect(workingIndicatorFor(agentThread, { a1: agent('idle') })).toBeNull();
    expect(workingIndicatorFor(agentThread, { a1: agent('ended') })).toBeNull();
  });

  it('moves to the new Agent after a Fresh session', () => {
    const fresh = { kind: 'agent', agentId: 'a2' } as unknown as Thread;
    const agents = { a1: agent('working'), a2: agent('idle') };
    expect(workingIndicatorFor(fresh, agents)).toBeNull();
  });

  it('shows nothing for a Note or a Task thread', () => {
    expect(workingIndicatorFor({ kind: 'note' } as unknown as Thread, { a1: agent('working') })).toBeNull();
    const task = { kind: 'task', task: { status: { state: 'claimed', claimedBy: 'a1' } } } as unknown as Thread;
    expect(workingIndicatorFor(task, { a1: agent('working') })).toBeNull();
  });
});
