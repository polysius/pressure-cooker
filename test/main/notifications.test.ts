// Which Board events notify the Owner, and that starting Pressure Cooker stays quiet.
import { describe, expect, it } from 'vitest';
import { openBoard } from '../../src/core/board';
import type { Agent, AgentId, BoardEvent, ChannelId, Thread, ThreadId } from '../../src/core/model';
import { notificationFor, toastText, type Notification, type NotificationContext } from '../../src/main/notifications';
import { watchBoard } from '../../src/main/notifier';

const agent = (status: Agent['status']): Agent => ({
  id: 'ag_1' as AgentId,
  name: 'build-1',
  channelId: 'ch_1' as ChannelId,
  homeThreadId: 'th_home' as ThreadId,
  projectFolder: 'C:\\code',
  model: null, effort: null,
  sessionId: null,
  backgroundTasks: 0,
  status,
  handedOffFrom: null,
  startedOnTask: null,
  createdAt: '2026-01-01T00:00:00Z',
});

const task = (state: 'ready' | 'blocked'): Thread => ({
  id: 'th_task' as ThreadId,
  channelId: 'ch_1' as ChannelId,
  title: 'Ship it',
  labels: {},
  createdBy: { kind: 'owner' },
  createdAt: '2026-01-01T00:00:00Z',
  lastActivityAt: '2026-01-01T00:00:00Z',
  kind: 'task',
  task: {
    status: state === 'blocked' ? { state, claimedBy: 'ag_1' as AgentId, reason: 'Need the API key' } : { state },
    assignee: null,
    dependsOn: [],
  },
});

const none: NotificationContext = { previousAgentStatus: null, previousTaskState: null, latestAgentText: null, agent: null };

describe('notificationFor', () => {
  it('notifies when an Agent goes from Working to Idle, with its latest text as the body', () => {
    const event: BoardEvent = { type: 'agent', agent: agent('idle') };
    expect(notificationFor(event, { ...none, previousAgentStatus: 'working', latestAgentText: '  All done.\n\nTests pass.  ' })).toEqual({
      title: 'build-1 is idle',
      body: 'All done. Tests pass.',
      threadId: 'th_home',
    });
    expect(notificationFor(event, { ...none, previousAgentStatus: 'working' })?.body).toBe('Finished working.');
  });

  it('stays quiet for every other status change, and when the earlier status is unknown', () => {
    const idle: BoardEvent = { type: 'agent', agent: agent('idle') };
    expect(notificationFor(idle, { ...none, previousAgentStatus: null })).toBeNull();
    expect(notificationFor(idle, { ...none, previousAgentStatus: 'ended' })).toBeNull();
    expect(notificationFor({ type: 'agent', agent: agent('working') }, { ...none, previousAgentStatus: 'idle' })).toBeNull();
    expect(notificationFor({ type: 'agent', agent: agent('ended') }, { ...none, previousAgentStatus: 'working' })).toBeNull();
  });

  it('notifies when a Task becomes Blocked, with the reason as the body', () => {
    const event: BoardEvent = { type: 'thread', thread: task('blocked') };
    expect(notificationFor(event, { ...none, previousTaskState: 'claimed' })).toEqual({
      title: 'Blocked: Ship it',
      body: 'Need the API key',
      threadId: 'th_task',
    });
  });

  it('does not repeat for a Task that was already Blocked, and ignores other Task changes', () => {
    expect(notificationFor({ type: 'thread', thread: task('blocked') }, { ...none, previousTaskState: 'blocked' })).toBeNull();
    expect(notificationFor({ type: 'thread', thread: task('blocked') }, none)).toBeNull();
    expect(notificationFor({ type: 'thread', thread: task('ready') }, { ...none, previousTaskState: 'claimed' })).toBeNull();
  });

  it('notifies when the loop guard first holds a Delivery, not on each one after', () => {
    const held = (heldCount: number): BoardEvent => ({ type: 'loop-guard', agentId: 'ag_1' as AgentId, heldCount });
    const context = { ...none, agent: agent('idle') };
    expect(notificationFor(held(1), context)).toMatchObject({ title: 'Loop guard holds build-1', threadId: 'th_home' });
    expect(notificationFor(held(2), context)).toBeNull();
  });

  it('ignores events the Owner does not need to hear about', () => {
    expect(notificationFor({ type: 'guest', guest: { id: 'gu_1' as never, name: 'g', createdAt: '' } }, none)).toBeNull();
  });
});

describe('toastText', () => {
  it('keeps one short line', () => {
    expect(toastText('a'.repeat(500))).toHaveLength(200);
    expect(toastText('  two\n lines ')).toBe('two lines');
  });
});

describe('watchBoard', () => {
  function setup() {
    const board = openBoard(':memory:');
    const channel = board.createChannel({ name: 'build' });
    const shown: Notification[] = [];
    const agent = board.createAgent({ name: 'ada', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null });
    return { board, channel, agent, shown };
  }

  it('announces Working to Idle with the latest text', () => {
    const { board, agent, shown } = setup();
    const stop = watchBoard(board, (n) => shown.push(n));
    board.setAgentStatus(agent.id, 'working');
    board.setAgentStatus(agent.id, 'idle');

    board.postMessage({ threadId: agent.homeThreadId, author: { kind: 'agent', agentId: agent.id }, body: { kind: 'text', markdown: 'Done.' } });
    board.setAgentStatus(agent.id, 'working');
    board.setAgentStatus(agent.id, 'idle');
    expect(shown.map((n) => n.body)).toEqual(['Finished working.', 'Done.']);
    stop();
  });

  it('stays silent about what happened before it started watching', () => {
    const { board, agent, shown } = setup();
    board.setAgentStatus(agent.id, 'working');
    board.setAgentStatus(agent.id, 'idle');
    watchBoard(board, (n) => shown.push(n));
    expect(shown).toEqual([]);
  });

  it('knows an Agent that was Working when it started, so its later Idle is announced', () => {
    const { board, agent, shown } = setup();
    board.setAgentStatus(agent.id, 'working');
    watchBoard(board, (n) => shown.push(n));
    board.setAgentStatus(agent.id, 'idle');
    expect(shown).toHaveLength(1);
  });

  it('announces a Task once when an Agent blocks it', () => {
    const { board, channel, agent, shown } = setup();
    const claimed = board.createTask({ channelId: channel.id, author: { kind: 'owner' }, title: 'Deploy', markdown: 'x' });
    board.claimTask(claimed.id, { kind: 'agent', agentId: agent.id });
    watchBoard(board, (n) => shown.push(n));

    board.blockTask(claimed.id, { kind: 'agent', agentId: agent.id }, 'Need a token');
    board.setLabels(claimed.id, { note: 'still blocked' });
    expect(shown).toEqual([{ title: 'Blocked: Deploy', body: 'Need a token', threadId: claimed.id }]);
  });
});
