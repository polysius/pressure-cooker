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
const home = { kind: 'home', agentId: 'a1' } as unknown as Thread;
const taskHeldBy = (state: string) =>
  ({ kind: 'task', task: { status: { state, claimedBy: 'a1' } } }) as unknown as Thread;

describe('workingIndicatorFor', () => {
  it('follows the Home thread Agent', () => {
    expect(workingIndicatorFor(home, { a1: agent('working') })).toBe('Working… · 2 background tasks');
    expect(workingIndicatorFor(home, { a1: agent('idle') })).toBeNull();
  });

  it('follows the Claim holder of a Task thread', () => {
    expect(workingIndicatorFor(taskHeldBy('claimed'), { a1: agent('working') })).toBe('Working… · 2 background tasks');
    expect(workingIndicatorFor(taskHeldBy('claimed'), { a1: agent('ended') })).toBeNull();
  });

  it('shows nothing for a Task nobody holds or a plain Thread', () => {
    const unclaimed = { kind: 'task', task: { status: { state: 'ready' } } } as unknown as Thread;
    expect(workingIndicatorFor(unclaimed, { a1: agent('working') })).toBeNull();
    expect(workingIndicatorFor({ kind: 'plain' } as unknown as Thread, { a1: agent('working') })).toBeNull();
  });
});
