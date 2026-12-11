import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openBoard, type Board } from '../../src/core/board';
import { decideDelivery, deliveryTargetId, type DeliveryInput } from '../../src/core/delivery';
import type { Agent, AgentId, Author, Thread, ThreadId } from '../../src/core/model';
import { agentAuthor, newBoardWithChannel, owner } from './helpers';

const text = (markdown: string) => ({ kind: 'text' as const, markdown });

describe('delivery target (pure)', () => {
  const base = { id: 'th_1' as ThreadId, channelId: 'ch_1' as never, title: 't', labels: {}, createdBy: owner, createdAt: '', lastActivityAt: '' };
  const ada = 'ag_ada' as AgentId;

  it('sends Home thread Messages to its Agent', () => {
    expect(deliveryTargetId({ ...base, kind: 'home', agentId: ada })).toBe(ada);
  });

  it('sends Task thread Messages to the Claim holder only while claimed or blocked', () => {
    const taskThread = (status: Extract<Thread, { kind: 'task' }>['task']['status']): Thread => ({
      ...base,
      kind: 'task',
      task: { status, assignee: null, dependsOn: [] },
    });
    expect(deliveryTargetId(taskThread({ state: 'claimed', claimedBy: ada }))).toBe(ada);
    expect(deliveryTargetId(taskThread({ state: 'blocked', claimedBy: ada, reason: 'need key' }))).toBe(ada);
    for (const state of ['waiting', 'ready', 'completed', 'canceled'] as const) {
      expect(deliveryTargetId(taskThread({ state }))).toBeNull();
    }
    expect(deliveryTargetId(taskThread({ state: 'failed', reason: null }))).toBeNull();
  });

  it('sends plain Thread Messages to no one', () => {
    expect(deliveryTargetId({ ...base, kind: 'plain' })).toBeNull();
  });
});

describe('decideDelivery (pure)', () => {
  const agent = (status: Agent['status']): Agent => ({
    id: 'ag_ada' as AgentId,
    name: 'Ada',
    channelId: 'ch_1' as never,
    homeThreadId: 'th_home' as ThreadId,
    projectFolder: '.',
    model: null, effort: null,
    sessionId: null,
    backgroundTasks: 0,
    status,
    handedOffFrom: null,
    startedOnTask: null,
    createdAt: '',
  });
  const input = (over: Partial<DeliveryInput> & { status?: Agent['status'] } = {}): DeliveryInput => {
    const target = agent(over.status ?? 'idle');
    return {
      thread: { id: target.homeThreadId, channelId: target.channelId, title: 'Ada', labels: {}, createdBy: owner, createdAt: '', lastActivityAt: '', kind: 'home', agentId: target.id },
      target,
      author: owner,
      body: text('hi'),
      loopCount: 0,
      loopLimit: 20,
      ...over,
    };
  };
  const guest: Author = { kind: 'guest', guestId: 'gu_1' as never };
  const other: Author = { kind: 'agent', agentId: 'ag_other' as AgentId };

  it('delivers a text Message from the Owner as pending', () => {
    expect(decideDelivery(input())).toEqual({ deliver: true, state: 'pending', fromOwner: true });
  });

  it('delivers from other Agents and Guests, counting toward the loop guard', () => {
    expect(decideDelivery(input({ author: other }))).toEqual({ deliver: true, state: 'pending', fromOwner: false });
    expect(decideDelivery(input({ author: guest }))).toEqual({ deliver: true, state: 'pending', fromOwner: false });
  });

  it('never delivers an Agent its own Message', () => {
    expect(decideDelivery(input({ author: { kind: 'agent', agentId: 'ag_ada' as AgentId } }))).toEqual({ deliver: false });
  });

  it('delivers only text bodies', () => {
    const tool = { kind: 'tool' as const, toolUseId: 't', name: 'Read', input: {}, output: null, isError: false };
    expect(decideDelivery(input({ body: tool }))).toEqual({ deliver: false });
    expect(decideDelivery(input({ body: { kind: 'note', text: 'n' } }))).toEqual({ deliver: false });
  });

  it('delivers to an Ended Agent only from the Owner', () => {
    expect(decideDelivery(input({ status: 'ended' }))).toMatchObject({ deliver: true, fromOwner: true });
    expect(decideDelivery(input({ status: 'ended', author: other }))).toEqual({ deliver: false });
    expect(decideDelivery(input({ status: 'ended', author: guest }))).toEqual({ deliver: false });
  });

  it('holds non-Owner Deliveries once the count has reached the limit, but never the Owner', () => {
    expect(decideDelivery(input({ author: other, loopCount: 19, loopLimit: 20 }))).toMatchObject({ state: 'pending' });
    expect(decideDelivery(input({ author: other, loopCount: 20, loopLimit: 20 }))).toMatchObject({ state: 'held' });
    expect(decideDelivery(input({ loopCount: 99, loopLimit: 20 }))).toMatchObject({ state: 'pending', fromOwner: true });
  });

  it('delivers to no one when there is no target Agent', () => {
    expect(decideDelivery(input({ target: null }))).toEqual({ deliver: false });
  });
});

describe('Deliveries recorded by the Board', () => {
  it('records a pending Delivery for an Owner reply in a Home thread', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const message = board.postMessage({ threadId: agent.homeThreadId, author: owner, body: text('hello') });

    expect(board.listDeliveries(agent.id)).toEqual([{ agentId: agent.id, messageId: message.id, state: 'pending' }]);
    expect(board.pendingDeliveries(agent.id)).toMatchObject([{ message: { id: message.id } }]);
  });

  it('delivers nothing in a plain Thread', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const thread = board.createThread({ channelId: channel.id, author: owner, markdown: 'plain' });
    board.postMessage({ threadId: thread.id, author: agentAuthor(agent.id), body: text('x') });
    expect(board.listDeliveries(agent.id)).toEqual([]);
  });

  it('does not deliver an Agent its own Messages, tool calls or notes', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const me = agentAuthor(agent.id);
    board.postMessage({ threadId: agent.homeThreadId, author: me, body: text('thinking out loud') });
    board.postMessage({ threadId: agent.homeThreadId, author: me, body: { kind: 'tool', toolUseId: 't', name: 'Read', input: {}, output: null, isError: false } });
    board.postMessage({ threadId: agent.homeThreadId, author: { kind: 'janko' }, body: { kind: 'note', text: 'Idle' } });
    expect(board.listDeliveries(agent.id)).toEqual([]);
  });

  it('delivers another Agent\'s and a Guest\'s Messages to a Home thread', () => {
    const { board, channel } = newBoardWithChannel();
    const ada = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const bob = board.createAgent({ name: 'Bob', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const guest = board.registerGuest('g');
    board.postMessage({ threadId: ada.homeThreadId, author: agentAuthor(bob.id), body: text('from bob') });
    board.postMessage({ threadId: ada.homeThreadId, author: { kind: 'guest', guestId: guest.id }, body: text('from guest') });
    expect(board.listDeliveries(ada.id).map((d) => d.state)).toEqual(['pending', 'pending']);
  });

  it('wakes an Ended Agent only for the Owner', () => {
    const { board, channel } = newBoardWithChannel();
    const ada = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const bob = board.createAgent({ name: 'Bob', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    board.setAgentStatus(ada.id, 'ended');

    board.postMessage({ threadId: ada.homeThreadId, author: agentAuthor(bob.id), body: text('are you there?') });
    expect(board.listDeliveries(ada.id)).toEqual([]);

    const reply = board.postMessage({ threadId: ada.homeThreadId, author: owner, body: text('wake up') });
    expect(board.listDeliveries(ada.id)).toEqual([{ agentId: ada.id, messageId: reply.id, state: 'pending' }]);
  });

  it('marks Deliveries sent so they are no longer pending', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const one = board.postMessage({ threadId: agent.homeThreadId, author: owner, body: text('one') });
    const two = board.postMessage({ threadId: agent.homeThreadId, author: owner, body: text('two') });

    board.markDeliveriesSent(agent.id, [one.id]);

    expect(board.pendingDeliveries(agent.id).map((p) => p.message.id)).toEqual([two.id]);
    expect(board.listDeliveries(agent.id).map((d) => d.state)).toEqual(['sent', 'pending']);
  });

  it('returns pending Deliveries in the order they were recorded', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const ids = ['a', 'b', 'c'].map((t) => board.postMessage({ threadId: agent.homeThreadId, author: owner, body: text(t) }).id);
    expect(board.pendingDeliveries(agent.id).map((p) => p.message.id)).toEqual(ids);
  });
});

describe('loop guard', () => {
  function setup(loopLimit: number) {
    const { board, channel } = newBoardWithChannel();
    board.updateSettings({ loopLimit });
    const ada = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const bob = board.createAgent({ name: 'Bob', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const fromBob = (markdown: string) =>
      board.postMessage({ threadId: ada.homeThreadId, author: agentAuthor(bob.id), body: text(markdown) });
    return { board, ada, bob, fromBob };
  }

  it('holds Deliveries after the limit and announces each with a loop-guard event', () => {
    const { board, ada, fromBob } = setup(3);
    const messages = [1, 2, 3, 4, 5].map((n) => fromBob(`m${n}`));

    expect(board.listDeliveries(ada.id).map((d) => d.state)).toEqual(['pending', 'pending', 'pending', 'held', 'held']);
    expect(board.pendingDeliveries(ada.id).map((p) => p.message.id)).toEqual(messages.slice(0, 3).map((m) => m.id));
    const guardEvents = board.eventsSince(0).filter((e) => e.event.type === 'loop-guard');
    expect(guardEvents.map((e) => e.event)).toEqual([
      { type: 'loop-guard', agentId: ada.id, heldCount: 1 },
      { type: 'loop-guard', agentId: ada.id, heldCount: 2 },
    ]);
  });

  it('releases held Deliveries ahead of the Owner\'s Message and restarts the count', () => {
    const { board, ada, fromBob } = setup(2);
    const held = [fromBob('1'), fromBob('2'), fromBob('3'), fromBob('4')].slice(2);
    const reply = board.postMessage({ threadId: ada.homeThreadId, author: owner, body: text('carry on') });

    expect(board.listDeliveries(ada.id).map((d) => d.state)).toEqual(['pending', 'pending', 'pending', 'pending', 'pending']);
    const order = board.pendingDeliveries(ada.id).map((p) => p.message.id);
    expect(order.slice(-3)).toEqual([held[0]!.id, held[1]!.id, reply.id]);

    // The count restarted: two more go through, the third is held again.
    fromBob('5');
    fromBob('6');
    fromBob('7');
    expect(board.listDeliveries(ada.id).slice(-3).map((d) => d.state)).toEqual(['pending', 'pending', 'held']);
  });

  it('tells the Owner the warning is over when the Owner releases held Deliveries, and says nothing when none were held', () => {
    const { board, ada, fromBob } = setup(2);
    board.postMessage({ threadId: ada.homeThreadId, author: owner, body: text('nothing is held yet') });
    fromBob('1');
    fromBob('2');
    fromBob('3');
    expect(board.snapshot().heldDeliveries).toEqual({ [ada.id]: 1 });

    board.postMessage({ threadId: ada.homeThreadId, author: owner, body: text('carry on') });
    board.postMessage({ threadId: ada.homeThreadId, author: owner, body: text('and again') });

    expect(board.snapshot().heldDeliveries).toEqual({});
    const guardEvents = board.eventsSince(0).filter((e) => e.event.type === 'loop-guard');
    expect(guardEvents.map((e) => e.event)).toEqual([
      { type: 'loop-guard', agentId: ada.id, heldCount: 1 },
      { type: 'loop-guard', agentId: ada.id, heldCount: 0 },
    ]);
  });

  it('counts per Agent: holding Ada does not hold Bob', () => {
    const { board, ada, bob, fromBob } = setup(1);
    fromBob('1');
    fromBob('2');
    const guest = board.registerGuest('g');
    board.postMessage({ threadId: bob.homeThreadId, author: { kind: 'guest', guestId: guest.id }, body: text('hi bob') });
    expect(board.listDeliveries(ada.id).map((d) => d.state)).toEqual(['pending', 'held']);
    expect(board.listDeliveries(bob.id).map((d) => d.state)).toEqual(['pending']);
  });

  it('never holds an Owner Message, even past the limit', () => {
    const { board, ada, fromBob } = setup(1);
    fromBob('1');
    fromBob('2');
    board.postMessage({ threadId: ada.homeThreadId, author: owner, body: text('o1') });
    board.postMessage({ threadId: ada.homeThreadId, author: owner, body: text('o2') });
    expect(board.listDeliveries(ada.id).every((d) => d.state === 'pending')).toBe(true);
  });
});

describe('Task thread Deliveries', () => {
  const open: { board: Board; folder: string }[] = [];
  afterEach(() => {
    for (const { board, folder } of open.splice(0)) {
      board.close();
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  // Task operations are build step 7, so the test turns a thread into a Task straight in the database.
  function boardWithTaskThread() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-task-'));
    const file = path.join(folder, 'board.sqlite');
    const board = openBoard(file);
    open.push({ board, folder });
    const channel = board.createChannel({ name: 'build' });
    const ada = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const bob = board.createAgent({ name: 'Bob', channelId: channel.id, projectFolder: '.', model: null, effort: null });
    const thread = board.createThread({ channelId: channel.id, author: owner, markdown: 'Do the thing' });
    const setTask = (state: string, claimedBy: AgentId | null) => {
      const raw = new DatabaseSync(file);
      raw
        .prepare("update threads set kind = 'task', task_state = ?, claimed_by = ?, blocked_reason = 'need key' where id = ?")
        .run(state, claimedBy, thread.id);
      raw.close();
    };
    const post = (author: Author) => board.postMessage({ threadId: thread.id, author, body: text('update') });
    return { board, ada, bob, taskId: thread.id, setTask, post };
  }

  it('parses stored Task fields into the task thread kind', () => {
    const { board, ada, taskId, setTask } = boardWithTaskThread();
    setTask('claimed', ada.id);
    expect(board.getThread(taskId)).toMatchObject({ kind: 'task', task: { status: { state: 'claimed', claimedBy: ada.id }, assignee: null, dependsOn: [] } });
    setTask('blocked', ada.id);
    expect(board.getThread(taskId)).toMatchObject({ task: { status: { state: 'blocked', claimedBy: ada.id, reason: 'need key' } } });
  });

  it('delivers to the Agent holding the Claim, from the Owner and from others', () => {
    const { board, ada, bob, setTask, post } = boardWithTaskThread();
    setTask('claimed', ada.id);
    post(owner);
    post(agentAuthor(bob.id));
    expect(board.listDeliveries(ada.id)).toHaveLength(2);
    expect(board.listDeliveries(bob.id)).toEqual([]);
  });

  it('still delivers to the holder while the Task is blocked', () => {
    const { board, ada, setTask, post } = boardWithTaskThread();
    setTask('blocked', ada.id);
    post(owner);
    expect(board.listDeliveries(ada.id)).toHaveLength(1);
  });

  it('delivers to no one while the Task is unclaimed', () => {
    const { board, ada, bob, setTask, post } = boardWithTaskThread();
    setTask('ready', null);
    post(owner);
    expect(board.listDeliveries(ada.id)).toEqual([]);
    expect(board.listDeliveries(bob.id)).toEqual([]);
  });

  it('does not deliver the holder its own Message in the Task thread', () => {
    const { board, ada, setTask, post } = boardWithTaskThread();
    setTask('claimed', ada.id);
    post(agentAuthor(ada.id));
    expect(board.listDeliveries(ada.id)).toEqual([]);
  });
});
