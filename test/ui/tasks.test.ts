// The UI's Task helpers that hold decisions: the Tasks tab order, Label parsing and the Start Agent brief.
import { describe, expect, it } from 'vitest';
import type { AgentId, Message, TaskState, TaskStatus, ThreadId } from '../../src/core/model';
import { ownerActionsFor } from '../../src/core/tasks';
import { groupTasks, parseLabels, taskBrief, type TaskThread } from '../../src/ui/board/tasks';

const statusFor = (state: TaskState): TaskStatus => {
  switch (state) {
    case 'claimed':
      return { state, claimedBy: 'ag_1' as AgentId };
    case 'blocked':
      return { state, claimedBy: 'ag_1' as AgentId, reason: 'x' };
    case 'failed':
      return { state, reason: null };
    default:
      return { state };
  }
};

function task(title: string, state: TaskState, createdAt: string, lastActivityAt = createdAt): TaskThread {
  return {
    id: title as ThreadId,
    channelId: 'ch_1' as never,
    title,
    labels: {},
    createdBy: { kind: 'owner' },
    createdAt,
    lastActivityAt,
    kind: 'task',
    task: { status: statusFor(state), assignee: null, dependsOn: [] },
  };
}

describe('the Tasks tab', () => {
  it('groups by state in the order Blocked, Ready, Claimed, Waiting, Failed, Completed, Canceled and drops empty groups', () => {
    const groups = groupTasks([
      task('done', 'completed', '1'),
      task('gone', 'canceled', '2'),
      task('stuck', 'blocked', '3'),
      task('next', 'ready', '4'),
      task('busy', 'claimed', '5'),
      task('queued', 'waiting', '6'),
      task('broken', 'failed', '7'),
    ]);
    expect(groups.map((g) => g.state)).toEqual(['blocked', 'ready', 'claimed', 'waiting', 'failed', 'completed', 'canceled']);
    expect(groupTasks([task('only', 'ready', '1')]).map((g) => g.state)).toEqual(['ready']);
  });

  it('lists Ready Tasks oldest first, as the queue Agents take from, and other groups by latest activity', () => {
    const ready = groupTasks([task('second', 'ready', '2'), task('first', 'ready', '1')]);
    expect(ready[0]?.tasks.map((t) => t.title)).toEqual(['first', 'second']);

    const done = groupTasks([task('old', 'completed', '1', '5'), task('recent', 'completed', '2', '9')]);
    expect(done[0]?.tasks.map((t) => t.title)).toEqual(['recent', 'old']);
  });
});

describe('Owner actions come from the transition table', () => {
  it('offers exactly what the table allows from each state', () => {
    expect(ownerActionsFor('blocked').toSorted()).toEqual(['cancel', 'complete', 'unblock']);
    expect(ownerActionsFor('ready').toSorted()).toEqual(['cancel', 'complete']);
    expect(ownerActionsFor('failed').toSorted()).toEqual(['cancel', 'complete', 'reopen']);
    expect(ownerActionsFor('completed')).toEqual(['reopen']);
    expect(ownerActionsFor('canceled')).toEqual(['reopen']);
  });
});

describe('parseLabels', () => {
  it('reads key=value pairs separated by commas', () => {
    expect(parseLabels('kind=bug, area=ui')).toEqual({ kind: 'bug', area: 'ui' });
    expect(parseLabels('')).toEqual({});
  });

  it('says which part does not fit', () => {
    expect(() => parseLabels('kind=bug, oops')).toThrow('"oops" does not fit');
  });
});

describe('taskBrief', () => {
  const text = (markdown: string): Message => ({
    id: 'msg_1' as never,
    threadId: 'th_1' as never,
    author: { kind: 'owner' },
    body: { kind: 'text', markdown },
    createdAt: '1',
  });

  it('is the title followed by the first Message', () => {
    expect(taskBrief('Fix login', [text('Users cannot sign in.')])).toBe('Work on this Task: Fix login\n\nUsers cannot sign in.');
  });

  it('does not repeat a Message that is only the title', () => {
    expect(taskBrief('Fix login', [text('Fix login')])).toBe('Work on this Task: Fix login');
    expect(taskBrief('Fix login', [])).toBe('Work on this Task: Fix login');
  });
});
