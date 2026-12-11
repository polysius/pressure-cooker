// Which Board events notify the Owner, and that starting Pressure Cooker stays quiet.
import { afterEach, describe, expect, it } from 'vitest';
import type { Agent, AgentId, BoardEvent, ChannelId, ThreadId } from '../../src/core/model';
import { notificationFor, toastText, type Notification, type NotificationContext } from '../../src/main/notifications';
import { watchBoard } from '../../src/main/notifier';
import { newAgent } from '../core/helpers';
import { scratchBoard } from '../server/helpers';

const agent = (status: Agent['status']): Agent => ({
  id: 'ag_1' as AgentId,
  name: 'janko',
  channelId: 'ch_1' as ChannelId,
  threadId: 'th_1' as ThreadId,
  model: null,
  effort: null,
  sessionId: null,
  backgroundTasks: 0,
  status,
  startMessageId: null,
  startedOnTask: null,
  createdAt: '2026-01-01T00:00:00Z',
});

const thread = { id: 'th_1' as ThreadId, title: 'Fix the login bug' };

const none: NotificationContext = { previousAgentStatus: null, latestAgentText: null, thread: null };

describe('notificationFor', () => {
  it('notifies when an Agent goes from Working to Idle, with its latest text as the body', () => {
    const event: BoardEvent = { type: 'agent', agent: agent('idle') };
    const context = { ...none, thread, previousAgentStatus: 'working' as const };
    expect(notificationFor(event, { ...context, latestAgentText: '  All done.\n\nTests pass.  ' })).toEqual({
      title: 'Fix the login bug',
      body: 'All done. Tests pass.',
      threadId: 'th_1',
    });
    expect(notificationFor(event, context)?.body).toBe('Finished working.');
  });

  it('stays quiet for every other status change, and when the earlier status is unknown', () => {
    const idle: BoardEvent = { type: 'agent', agent: agent('idle') };
    expect(notificationFor(idle, { ...none, thread, previousAgentStatus: null })).toBeNull();
    expect(notificationFor(idle, { ...none, thread, previousAgentStatus: 'ended' })).toBeNull();
    expect(notificationFor({ type: 'agent', agent: agent('working') }, { ...none, thread, previousAgentStatus: 'idle' })).toBeNull();
    expect(notificationFor({ type: 'agent', agent: agent('ended') }, { ...none, thread, previousAgentStatus: 'working' })).toBeNull();
  });

  it('does not notify for a Task that becomes Blocked', () => {
    const blocked = {
      id: 'th_task' as ThreadId,
      channelId: 'ch_1' as ChannelId,
      title: 'Ship it',
      labels: {},
      createdBy: { kind: 'owner' },
      createdAt: '2026-01-01T00:00:00Z',
      lastActivityAt: '2026-01-01T00:00:00Z',
      kind: 'task',
      task: { status: { state: 'blocked', claimedBy: 'ag_1' as AgentId, reason: 'Need the API key' }, assignee: null, dependsOn: [] },
    } as const;
    expect(notificationFor({ type: 'thread', thread: blocked }, none)).toBeNull();
  });

  it('notifies when the loop guard first holds a Delivery, not on each one after', () => {
    const held = (heldCount: number): BoardEvent => ({ type: 'loop-guard', agentId: 'ag_1' as AgentId, heldCount });
    const context = { ...none, thread };
    expect(notificationFor(held(1), context)).toMatchObject({ title: 'Loop guard: Fix the login bug', threadId: 'th_1' });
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

const toClean: (() => void)[] = [];
afterEach(() => toClean.splice(0).forEach((dispose) => dispose()));

describe('watchBoard', () => {
  function setup() {
    const { board, dispose } = scratchBoard();
    toClean.push(dispose);
    const channel = board.createChannel({ name: 'build' });
    const shown: Notification[] = [];
    const agent = newAgent(board, channel.id);
    return { board, channel, agent, shown };
  }

  it('announces Working to Idle with the Thread title and the latest text', () => {
    const { board, agent, shown } = setup();
    const stop = watchBoard(board, (n) => shown.push(n));
    board.setAgentStatus(agent.id, 'working');
    board.setAgentStatus(agent.id, 'idle');

    board.postMessage({ threadId: agent.threadId, author: { kind: 'agent', agentId: agent.id }, body: { kind: 'text', markdown: 'Done.' } });
    board.setAgentStatus(agent.id, 'working');
    board.setAgentStatus(agent.id, 'idle');
    expect(shown.map((n) => n.body)).toEqual(['Finished working.', 'Done.']);
    expect(shown.map((n) => [n.title, n.threadId])).toEqual([
      ['@janko ada', agent.threadId],
      ['@janko ada', agent.threadId],
    ]);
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
});
