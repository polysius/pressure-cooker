// Tasks on the Board: states, Dependencies, Claims, notes, Delivery and End.
import { describe, expect, it } from 'vitest';
import { BoardError, type Board } from '../../src/core/board';
import type { Agent, AgentId, Author, LoggedEvent, ThreadId } from '../../src/core/model';
import { agentAuthor, newBoardWithChannel, owner } from './helpers';

function setup() {
  const { board, channel } = newBoardWithChannel();
  const agent = (name: string): Agent =>
    board.createAgent({ name, channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null });
  const task = (title: string, extra: { dependsOn?: ThreadId[]; labels?: Record<string, string>; assignee?: AgentId } = {}) =>
    board.createTask({ channelId: channel.id, author: owner, title, markdown: `Do ${title}`, ...extra });
  return { board, channel, agent, task };
}

const stateOf = (board: Board, id: ThreadId) => {
  const thread = board.getThread(id);
  return thread?.kind === 'task' ? thread.task.status : null;
};

function noteTexts(board: Board, id: ThreadId): string[] {
  return board
    .listMessages(id)
    .flatMap((m) => (m.body.kind === 'note' ? [m.body.text] : []));
}

function refusal(work: () => unknown): { code: string; message: string } {
  try {
    work();
  } catch (error) {
    if (error instanceof BoardError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error('Expected the Board to refuse');
}

describe('creating Tasks', () => {
  it('starts Ready with no Dependencies, with the Owner as author and the body as first Message', () => {
    const { board, task } = setup();
    const a = task('write the parser', { labels: { kind: 'feature' } });
    expect(a).toMatchObject({ kind: 'task', title: 'write the parser', labels: { kind: 'feature' }, task: { status: { state: 'ready' }, assignee: null, dependsOn: [] } });
    expect(board.listMessages(a.id).map((m) => m.body)).toEqual([{ kind: 'text', markdown: 'Do write the parser' }]);
  });

  it('starts Waiting until every Dependency is Completed', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const a = task('A');
    const b = task('B');
    const c = task('C', { dependsOn: [a.id, b.id] });
    expect(c.task.status).toEqual({ state: 'waiting' });

    board.claimTask(a.id, agentAuthor(ada.id));
    board.completeTask(a.id, agentAuthor(ada.id));
    expect(stateOf(board, c.id)).toEqual({ state: 'waiting' });

    board.completeTask(b.id, owner);
    expect(stateOf(board, c.id)).toEqual({ state: 'ready' });
    expect(noteTexts(board, c.id)).toEqual(['Every Dependency is Completed, so this Task is Ready.']);
  });

  it('starts Ready when its Dependencies are already Completed', () => {
    const { board, task } = setup();
    const a = task('A');
    board.completeTask(a.id, owner);
    expect(task('B', { dependsOn: [a.id] }).task.status).toEqual({ state: 'ready' });
  });

  it('announces a promoted dependent as a thread event, so a client sees it turn Ready', () => {
    const { board, task } = setup();
    const a = task('A');
    const b = task('B', { dependsOn: [a.id] });
    const heard: LoggedEvent[] = [];
    board.subscribe((event) => heard.push(event));

    board.completeTask(a.id, owner);

    const promoted = heard.flatMap(({ event }) => (event.type === 'thread' && event.thread.id === b.id ? [event.thread] : []));
    expect(promoted.at(-1)).toMatchObject({ task: { status: { state: 'ready' } } });
  });

  it('keeps a dependent Waiting when its Dependency Fails or is Canceled, until the Owner steps in', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const a = task('A');
    const b = task('B', { dependsOn: [a.id] });
    board.claimTask(a.id, agentAuthor(ada.id));
    board.failTask(a.id, agentAuthor(ada.id), 'no network');
    expect(stateOf(board, b.id)).toEqual({ state: 'waiting' });

    board.cancelTask(a.id, owner);
    expect(stateOf(board, b.id)).toEqual({ state: 'waiting' });

    board.reopenTask(a.id, owner);
    expect(stateOf(board, b.id)).toEqual({ state: 'waiting' });
    board.completeTask(a.id, owner); // the Owner decides to do the Dependency by hand
    expect(stateOf(board, b.id)).toEqual({ state: 'ready' });
  });

  it('refuses Dependencies that are unknown, plain Threads or Home threads', () => {
    const { board, channel, agent, task } = setup();
    const ada = agent('ada');
    const plain = board.createThread({ channelId: channel.id, author: owner, markdown: 'just talk' });

    expect(refusal(() => task('x', { dependsOn: ['th_nope' as ThreadId] }))).toMatchObject({ code: 'invalid', message: expect.stringContaining('Unknown Dependency') });
    expect(refusal(() => task('x', { dependsOn: [plain.id] }))).toMatchObject({ code: 'invalid', message: expect.stringContaining('not a Task') });
    expect(refusal(() => task('x', { dependsOn: [ada.homeThreadId] }))).toMatchObject({ code: 'invalid', message: expect.stringContaining('Home thread') });
    expect(board.listTasks()).toEqual([]);
  });

  it('lets a Guest read but not create Tasks', () => {
    const { board, channel } = setup();
    const guest = board.registerGuest('visitor');
    const author: Author = { kind: 'guest', guestId: guest.id };
    expect(refusal(() => board.createTask({ channelId: channel.id, author, title: 't', markdown: 't' })).code).toBe('forbidden');
  });
});

describe('creating a batch', () => {
  it('resolves keys and existing Task ids, creating Dependencies first', () => {
    const { board, channel, task } = setup();
    const existing = task('existing');
    const made = board.createTasks({
      channelId: channel.id,
      author: owner,
      tasks: [
        { key: 'ship', title: 'Ship it', markdown: 'ship', dependsOn: ['test', existing.id] },
        { key: 'test', title: 'Test it', markdown: 'test', dependsOn: ['build'] },
        { key: 'build', title: 'Build it', markdown: 'build' },
      ],
    });

    const [ship, test, build] = made;
    expect(made.map((t) => t.title)).toEqual(['Ship it', 'Test it', 'Build it']);
    expect(build?.task.status).toEqual({ state: 'ready' });
    expect(test?.task).toMatchObject({ status: { state: 'waiting' }, dependsOn: [build?.id] });
    expect(ship?.task).toMatchObject({ status: { state: 'waiting' }, dependsOn: [test?.id, existing.id] });
    // The oldest Task a batch offers is one that can start.
    expect(board.listTasks({ state: 'ready' }).map((t) => t.title)).toEqual(['existing', 'Build it']);
  });

  it('refuses a cycle, an unknown ref, a repeated key and a Home thread, and creates nothing', () => {
    const { board, channel, agent } = setup();
    const ada = agent('ada');
    const batch = (tasks: { key: string; dependsOn?: string[] }[]) =>
      board.createTasks({ channelId: channel.id, author: owner, tasks: tasks.map((t) => ({ ...t, title: t.key, markdown: t.key })) });

    expect(refusal(() => batch([{ key: 'a', dependsOn: ['b'] }, { key: 'b', dependsOn: ['c'] }, { key: 'c', dependsOn: ['a'] }]))).toEqual({
      code: 'invalid',
      message: 'Dependencies form a cycle: a -> b -> c -> a',
    });
    expect(refusal(() => batch([{ key: 'a', dependsOn: ['a'] }])).message).toContain('cycle');
    expect(refusal(() => batch([{ key: 'a', dependsOn: ['ghost'] }])).message).toContain('Unknown Dependency "ghost"');
    expect(refusal(() => batch([{ key: 'a' }, { key: 'a' }])).message).toContain('used twice');
    expect(refusal(() => batch([{ key: 'a', dependsOn: [ada.homeThreadId] }])).message).toContain('Home thread');
    expect(refusal(() => batch([])).code).toBe('invalid');
    expect(board.listTasks()).toEqual([]);
  });
});

describe('turning a Thread into a Task', () => {
  it('keeps the Thread and its Messages, and starts Ready or Waiting by Dependencies', () => {
    const { board, channel, task } = setup();
    const dependency = task('first');
    const plain = board.createThread({ channelId: channel.id, author: owner, markdown: 'Fix the login bug' });

    const converted = board.convertToTask(plain.id, owner, { dependsOn: [dependency.id] });

    expect(converted).toMatchObject({ id: plain.id, kind: 'task', task: { status: { state: 'waiting' }, dependsOn: [dependency.id] } });
    expect(board.listMessages(plain.id).map((m) => m.body.kind)).toEqual(['text', 'note']);
    expect(noteTexts(board, plain.id)).toEqual(['The Owner made this Thread a Task.']);
  });

  it('never makes a Home thread a Task, and a Task is not converted twice', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    expect(refusal(() => board.convertToTask(ada.homeThreadId, owner))).toMatchObject({ code: 'invalid', message: expect.stringContaining('Home thread') });
    expect(refusal(() => board.convertToTask(task('A').id, owner)).code).toBe('conflict');
  });
});

describe('Claims', () => {
  it('claims a Ready Task for an Agent and says so in the Task thread', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const a = task('A');
    board.claimTask(a.id, agentAuthor(ada.id));
    expect(stateOf(board, a.id)).toEqual({ state: 'claimed', claimedBy: ada.id });
    expect(noteTexts(board, a.id)).toEqual(['ada claimed this Task.']);
  });

  it('refuses a second claim with a readable conflict, and the Owner or a Guest with forbidden', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const bob = agent('bob');
    const a = task('A');
    board.claimTask(a.id, agentAuthor(ada.id));

    expect(refusal(() => board.claimTask(a.id, agentAuthor(bob.id)))).toEqual({ code: 'conflict', message: 'This Task is Claimed by ada.' });
    const b = task('B');
    expect(refusal(() => board.claimTask(b.id, owner)).code).toBe('forbidden');
    const guest = board.registerGuest('visitor');
    expect(refusal(() => board.claimTask(b.id, { kind: 'guest', guestId: guest.id })).code).toBe('forbidden');
  });

  it('lets only the Assignee claim, and the Owner change the Assignee in any state', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const bob = agent('bob');
    const a = task('A', { assignee: bob.id });

    expect(refusal(() => board.claimTask(a.id, agentAuthor(ada.id))).code).toBe('forbidden');
    board.setAssignee(a.id, owner, ada.id);
    board.claimTask(a.id, agentAuthor(ada.id));
    // Changing the Assignee does not take the Claim away.
    const reassigned = board.setAssignee(a.id, owner, bob.id);
    expect(reassigned.task).toMatchObject({ status: { state: 'claimed', claimedBy: ada.id }, assignee: bob.id });
    expect(noteTexts(board, a.id).at(-1)).toBe('The Owner made bob the Assignee of this Task.');
    expect(refusal(() => board.setAssignee(a.id, agentAuthor(ada.id), null)).code).toBe('forbidden');
    expect(board.setAssignee(a.id, owner, null).task.assignee).toBeNull();
  });

  it('refuses a claim by an Ended Agent', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    board.endAgent(ada.id);
    expect(refusal(() => board.claimTask(task('A').id, agentAuthor(ada.id))).code).toBe('forbidden');
  });
});

describe('settling and steering a Task', () => {
  it('lets the holder block it, the Owner unblock it, and the holder complete it', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const a = task('A');
    board.claimTask(a.id, agentAuthor(ada.id));

    board.blockTask(a.id, agentAuthor(ada.id), 'need the API key');
    expect(stateOf(board, a.id)).toEqual({ state: 'blocked', claimedBy: ada.id, reason: 'need the API key' });
    expect(refusal(() => board.unblockTask(a.id, agentAuthor(ada.id))).code).toBe('forbidden');

    board.unblockTask(a.id, owner);
    expect(stateOf(board, a.id)).toEqual({ state: 'claimed', claimedBy: ada.id });
    board.completeTask(a.id, agentAuthor(ada.id));
    expect(stateOf(board, a.id)).toEqual({ state: 'completed' });
    expect(noteTexts(board, a.id)).toEqual([
      'ada claimed this Task.',
      'Blocked by ada: need the API key',
      'The Owner unblocked this Task.',
      'ada completed this Task.',
    ]);
  });

  it('refuses a block without a reason, and keeps the reason when failing', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const a = task('A');
    board.claimTask(a.id, agentAuthor(ada.id));
    expect(refusal(() => board.blockTask(a.id, agentAuthor(ada.id), '  ')).code).toBe('invalid');
    board.failTask(a.id, agentAuthor(ada.id), 'tests will not pass');
    expect(stateOf(board, a.id)).toEqual({ state: 'failed', reason: 'tests will not pass' });
  });

  it('lets another Agent not settle a Task it does not hold', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const bob = agent('bob');
    const a = task('A');
    board.claimTask(a.id, agentAuthor(ada.id));
    for (const act of [
      () => board.completeTask(a.id, agentAuthor(bob.id)),
      () => board.failTask(a.id, agentAuthor(bob.id), 'x'),
      () => board.releaseTask(a.id, agentAuthor(bob.id)),
    ]) {
      expect(refusal(act).code).toBe('forbidden');
    }
  });

  it('releases to Ready, or to Waiting when a Dependency was reopened meanwhile', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const a = task('A');
    const b = task('B', { dependsOn: [a.id] });
    board.completeTask(a.id, owner);
    board.claimTask(b.id, agentAuthor(ada.id));
    board.releaseTask(b.id, agentAuthor(ada.id));
    expect(stateOf(board, b.id)).toEqual({ state: 'ready' });

    board.claimTask(b.id, agentAuthor(ada.id));
    board.reopenTask(a.id, owner);
    board.releaseTask(b.id, agentAuthor(ada.id));
    expect(stateOf(board, b.id)).toEqual({ state: 'waiting' });
  });

  it('lets the Owner cancel, then reopen, and a reopened Task starts Ready or Waiting by its Dependencies', () => {
    const { board, task } = setup();
    const a = task('A');
    const b = task('B', { dependsOn: [a.id] });
    board.cancelTask(b.id, owner);
    expect(stateOf(board, b.id)).toEqual({ state: 'canceled' });
    board.reopenTask(b.id, owner);
    expect(stateOf(board, b.id)).toEqual({ state: 'waiting' });
    board.cancelTask(a.id, owner);
    board.reopenTask(a.id, owner);
    expect(stateOf(board, a.id)).toEqual({ state: 'ready' });
  });

  it('refuses a command on a Thread that is not a Task', () => {
    const { board, channel } = setup();
    const plain = board.createThread({ channelId: channel.id, author: owner, markdown: 'talk' });
    expect(refusal(() => board.completeTask(plain.id, owner)).code).toBe('invalid');
  });
});

describe('claimNextReady', () => {
  it('takes the oldest Ready Task and returns null when none is Ready', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const first = task('first');
    task('second');
    expect(board.claimNextReady(ada.id)?.id).toBe(first.id);
    expect(board.claimNextReady(ada.id)?.title).toBe('second');
    expect(board.claimNextReady(ada.id)).toBeNull();
  });

  it('matches every given Label', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    task('plain');
    task('bug only', { labels: { kind: 'bug' } });
    const both = task('urgent bug', { labels: { kind: 'bug', area: 'ui' } });
    expect(board.claimNextReady(ada.id, { labels: { kind: 'bug', area: 'ui' } })?.id).toBe(both.id);
    expect(board.claimNextReady(ada.id, { labels: { kind: 'chore' } })).toBeNull();
  });

  it('skips Tasks assigned to someone else and takes ones assigned to the caller', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const bob = agent('bob');
    task('for bob', { assignee: bob.id });
    const mine = task('for ada', { assignee: ada.id });
    const open = task('for anyone');
    expect(board.claimNextReady(ada.id)?.id).toBe(mine.id);
    expect(board.claimNextReady(ada.id)?.id).toBe(open.id);
    expect(board.claimNextReady(ada.id)).toBeNull();
    expect(board.claimNextReady(bob.id)?.title).toBe('for bob');
  });
});

describe('listTasks', () => {
  it('filters by Channel, state and Label', () => {
    const { board, channel, task } = setup();
    const other = board.createChannel({ name: 'other' });
    const a = task('A', { labels: { kind: 'bug' } });
    task('B');
    board.completeTask(a.id, owner);
    board.createTask({ channelId: other.id, author: owner, title: 'C', markdown: 'c' });
    board.createThread({ channelId: channel.id, author: owner, markdown: 'not a task' });

    expect(board.listTasks().map((t) => t.title)).toEqual(['A', 'B', 'C']);
    expect(board.listTasks({ channelId: channel.id }).map((t) => t.title)).toEqual(['A', 'B']);
    expect(board.listTasks({ state: 'ready' }).map((t) => t.title)).toEqual(['B', 'C']);
    expect(board.listTasks({ labels: { kind: 'bug' } }).map((t) => t.title)).toEqual(['A']);
  });
});

describe('End', () => {
  it('ends the Agent and releases every Claim it holds, in one transaction', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const bob = agent('bob');
    const a = task('A');
    const b = task('B');
    const c = task('C');
    const d = task('D', { dependsOn: [c.id] });
    board.claimTask(a.id, agentAuthor(ada.id));
    board.claimTask(b.id, agentAuthor(ada.id));
    board.blockTask(b.id, agentAuthor(ada.id), 'stuck');
    board.claimTask(c.id, agentAuthor(bob.id));
    const heard: LoggedEvent[] = [];
    board.subscribe((event) => heard.push(event));

    const ended = board.endAgent(ada.id);

    expect(ended.status).toBe('ended');
    expect(stateOf(board, a.id)).toEqual({ state: 'ready' });
    expect(stateOf(board, b.id)).toEqual({ state: 'ready' });
    expect(stateOf(board, c.id)).toEqual({ state: 'claimed', claimedBy: bob.id });
    expect(stateOf(board, d.id)).toEqual({ state: 'waiting' });
    expect(noteTexts(board, a.id)).toEqual(['ada claimed this Task.', 'ada was Ended, so this Task was released.']);
    expect(heard[0]?.event).toMatchObject({ type: 'agent', agent: { status: 'ended' } });
  });

  it('is safe to repeat and sends a Claim whose Dependency was reopened back to Waiting', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const a = task('A');
    const b = task('B', { dependsOn: [a.id] });
    board.completeTask(a.id, owner);
    board.claimTask(b.id, agentAuthor(ada.id));
    board.reopenTask(a.id, owner);

    board.endAgent(ada.id);
    board.endAgent(ada.id);

    expect(stateOf(board, b.id)).toEqual({ state: 'waiting' });
    expect(board.getAgent(ada.id)?.status).toBe('ended');
  });

  it('lets the next Agent claim a released Task', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const bob = agent('bob');
    const a = task('A');
    board.claimTask(a.id, agentAuthor(ada.id));
    board.endAgent(ada.id);
    expect(board.claimNextReady(bob.id)?.id).toBe(a.id);
  });
});

describe('Delivery in a Task thread', () => {
  const textFrom = (board: Board, taskId: ThreadId, author: Author, markdown: string) =>
    board.postMessage({ threadId: taskId, author, body: { kind: 'text', markdown } });

  it('goes to no one while the Task is unclaimed, and to the Claim holder once claimed', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const bob = agent('bob');
    const a = task('A');

    textFrom(board, a.id, owner, 'before the claim');
    expect(board.pendingDeliveries(ada.id)).toEqual([]);

    board.claimTask(a.id, agentAuthor(ada.id));
    const fromOwner = textFrom(board, a.id, owner, 'use the new API');
    const fromBob = textFrom(board, a.id, agentAuthor(bob.id), 'I found the endpoint');

    expect(board.pendingDeliveries(ada.id).map((p) => p.message.id)).toEqual([fromOwner.id, fromBob.id]);
    expect(board.pendingDeliveries(bob.id)).toEqual([]);
  });

  it('keeps reaching a holder whose Task is Blocked, never delivers Pressure Cooker notes, and stops at release', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const a = task('A');
    board.claimTask(a.id, agentAuthor(ada.id));
    board.blockTask(a.id, agentAuthor(ada.id), 'need a key');
    // Claim and Block each posted a note, and neither was delivered.
    expect(board.pendingDeliveries(ada.id)).toEqual([]);

    const reply = textFrom(board, a.id, owner, 'here is the key');
    expect(board.pendingDeliveries(ada.id).map((p) => p.message.id)).toEqual([reply.id]);

    board.releaseTask(a.id, agentAuthor(ada.id));
    textFrom(board, a.id, owner, 'anyone there?');
    expect(board.pendingDeliveries(ada.id)).toHaveLength(1);
  });
});

describe('starting an Agent on a Task', () => {
  it('claims the Task in the same step that creates the Agent', () => {
    const { board, channel, task } = setup();
    const a = task('A');
    const ada = board.createAgent({ name: 'ada', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null, startedOnTask: a.id });
    expect(ada.startedOnTask).toBe(a.id);
    expect(stateOf(board, a.id)).toEqual({ state: 'claimed', claimedBy: ada.id });
  });

  it('leaves no Agent behind when the Task cannot be claimed', () => {
    const { board, channel, agent, task } = setup();
    const taken = task('taken');
    board.claimTask(taken.id, agentAuthor(agent('first').id));
    const beforeAgents = board.listAgents().length;
    const beforeThreads = board.listThreads().length;

    const refused = refusal(() => board.createAgent({ name: 'late', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null, startedOnTask: taken.id }));

    expect(refused).toEqual({ code: 'conflict', message: 'This Task is Claimed by first.' });
    expect(board.listAgents()).toHaveLength(beforeAgents);
    expect(board.listThreads()).toHaveLength(beforeThreads);
  });
});

it('carries Task state and Dependencies in the snapshot', () => {
  const { board, task } = setup();
  const a = task('A');
  const b = task('B', { dependsOn: [a.id] });
  const fromSnapshot = board.snapshot().threads.find((t) => t.id === b.id);
  expect(fromSnapshot).toMatchObject({ kind: 'task', task: { status: { state: 'waiting' }, dependsOn: [a.id] } });
});

describe('an Ended Agent and the Tasks reserved for it', () => {
  it('cannot be named as assignee, because no one could then Claim the Task', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    board.endAgent(ada.id);
    const t = task('fix it');

    expect(refusal(() => board.setAssignee(t.id, owner, ada.id))).toMatchObject({ code: 'conflict' });
    expect(refusal(() => task('another', { assignee: ada.id }))).toMatchObject({ code: 'conflict' });
  });

  it('frees the Tasks assigned to it when it is Ended, so another Agent can Claim them', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    const bo = agent('bo');
    const t = task('fix it', { assignee: ada.id });

    board.endAgent(ada.id);

    expect(board.getThread(t.id)).toMatchObject({ task: { assignee: null, status: { state: 'ready' } } });
    expect(noteTexts(board, t.id)).toContain('ada was Ended, so any Agent may Claim this Task now.');
    expect(board.claimTask(t.id, agentAuthor(bo.id)).task.status).toEqual({ state: 'claimed', claimedBy: bo.id });
  });

  it('is refused by claimNextReady whether or not a Task is Ready', () => {
    const { board, agent, task } = setup();
    const ada = agent('ada');
    board.endAgent(ada.id);

    expect(refusal(() => board.claimNextReady(ada.id))).toMatchObject({ code: 'forbidden' });
    task('fix it');
    expect(refusal(() => board.claimNextReady(ada.id))).toMatchObject({ code: 'forbidden' });
  });
});
