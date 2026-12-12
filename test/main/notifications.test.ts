// Which Board events notify the Owner, and that starting Pressure Cooker stays quiet.
import { afterEach, describe, expect, it } from 'vitest';
import type { Agent, AgentId, BoardEvent, ChannelId, Message, ThreadId } from '../../src/core/model';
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

const none: NotificationContext = { previousAgentStatus: null, latestAgentText: null, thread: null, handle: '@owner' };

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

  it('does not notify idle when the Agent\'s latest text mentions the Handle, since the Mention notified already', () => {
    const event: BoardEvent = { type: 'agent', agent: agent('idle') };
    const context = { ...none, thread, previousAgentStatus: 'working' as const };
    expect(notificationFor(event, { ...context, latestAgentText: 'Need you, @owner.' })).toBeNull();
    expect(notificationFor(event, { ...context, latestAgentText: 'Need you, @someone.' })).not.toBeNull();
    expect(notificationFor(event, { ...context, latestAgentText: 'Need you, @boss.', handle: '@boss' })).toBeNull();
  });

  it('notifies a Mention with the Thread title and the Message text, and no other Message', () => {
    const message = (author: Message['author'], body: Message['body']): BoardEvent => ({
      type: 'message',
      message: { id: 'msg_1' as never, threadId: 'th_1' as ThreadId, author, body, createdAt: '' },
    });
    const byAgent = { kind: 'agent', agentId: 'ag_1' as AgentId } as const;
    const text = (markdown: string) => ({ kind: 'text', markdown }) as const;
    expect(notificationFor(message(byAgent, text('Which one,\n@owner?')), { ...none, thread })).toEqual({
      title: 'Fix the login bug',
      body: 'Which one, @owner?',
      threadId: 'th_1',
    });
    expect(notificationFor(message(byAgent, text('No Handle')), { ...none, thread })).toBeNull();
    expect(notificationFor(message({ kind: 'owner' }, text('@owner')), { ...none, thread })).toBeNull();
    expect(notificationFor(message({ kind: 'guest', guestId: 'gu_1' as never }, text('@owner')), { ...none, thread })).toBeNull();
    expect(notificationFor(message(byAgent, { kind: 'notice', text: '@owner' }), { ...none, thread })).toBeNull();
    expect(notificationFor(message(byAgent, text('@owner')), none)).toBeNull();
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
      ownerSeenAt: null,
      mentionAt: null,
      yourTurnAt: null,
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

  it('shows one notification for a Mention and none for the idle that follows it, and keeps Your turn for the rest', () => {
    const { board, agent, shown } = setup();
    const stop = watchBoard(board, (n) => shown.push(n));
    const say = (markdown: string) =>
      board.postMessage({ threadId: agent.threadId, author: { kind: 'agent', agentId: agent.id }, body: { kind: 'text', markdown } });

    board.setAgentStatus(agent.id, 'working');
    say('Pick one, @owner');
    board.setAgentStatus(agent.id, 'idle');
    expect(shown.map((n) => n.body)).toEqual(['Pick one, @owner']);

    board.setAgentStatus(agent.id, 'working');
    say('Done.');
    board.setAgentStatus(agent.id, 'idle');
    expect(shown.map((n) => n.body)).toEqual(['Pick one, @owner', 'Done.']);
    expect(shown.every((n) => n.title === '@janko ada' && n.threadId === agent.threadId)).toBe(true);
    stop();
  });

  it('lets only this turn\'s text silence the idle notification, so an earlier Mention never hides a later turn', () => {
    const { board, agent, shown } = setup();
    const stop = watchBoard(board, (n) => shown.push(n));
    board.setAgentStatus(agent.id, 'working');
    board.postMessage({ threadId: agent.threadId, author: { kind: 'agent', agentId: agent.id }, body: { kind: 'text', markdown: 'Which one, @owner?' } });
    board.setAgentStatus(agent.id, 'idle');

    // The Owner answers, and the next turn ends with no text from the Agent, such as when claude fails to start.
    board.postMessage({ threadId: agent.threadId, author: { kind: 'owner' }, body: { kind: 'text', markdown: 'The first.' } });
    board.setAgentStatus(agent.id, 'working');
    board.postMessage({ threadId: agent.threadId, author: { kind: 'app' }, body: { kind: 'notice', text: 'Could not start claude.' } });
    board.setAgentStatus(agent.id, 'idle');

    expect(shown.map((n) => n.body)).toEqual(['Which one, @owner?', 'Finished working.']);
    stop();
  });

  it('notifies a Mention an Agent writes in another Thread under that Thread\'s title', () => {
    const { board, channel, agent, shown } = setup();
    const other = board.createThread({ channelId: channel.id, author: { kind: 'owner' }, markdown: 'A plain Note' });
    watchBoard(board, (n) => shown.push(n));
    board.postMessage({ threadId: other.id, author: { kind: 'agent', agentId: agent.id }, body: { kind: 'text', markdown: '@owner look' } });
    expect(shown).toEqual([{ title: other.title, body: '@owner look', threadId: other.id }]);
  });

  it('uses the Handle from Settings', () => {
    const { board, agent, shown } = setup();
    watchBoard(board, (n) => shown.push(n));
    board.updateSettings({ handle: '@boss' });
    board.postMessage({ threadId: agent.threadId, author: { kind: 'agent', agentId: agent.id }, body: { kind: 'text', markdown: '@owner' } });
    board.postMessage({ threadId: agent.threadId, author: { kind: 'agent', agentId: agent.id }, body: { kind: 'text', markdown: '@boss' } });
    expect(shown.map((n) => n.body)).toEqual(['@boss']);
  });
});
