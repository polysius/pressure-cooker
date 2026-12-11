import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { Board, BoardError, openBoard } from '../../src/core/board';
import { defaultSettings, type AgentId, type ChannelId, type LoggedEvent } from '../../src/core/model';
import { schemaSql } from '../../src/core/schema';
import { newBoardWithChannel, owner } from './helpers';

describe('event log', () => {
  it('appends one event per change, in order, with increasing seq', () => {
    const { board, channel } = newBoardWithChannel();
    const thread = board.createThread({ channelId: channel.id, author: owner, markdown: 'Hello' });

    const events = board.eventsSince(0);
    expect(events.map((e) => e.event.type)).toEqual(['channel', 'thread', 'message']);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(events[1]?.event).toMatchObject({ type: 'thread', thread: { id: thread.id } });
  });

  it('returns only events after the given seq', () => {
    const { board, channel } = newBoardWithChannel();
    board.createThread({ channelId: channel.id, author: owner, markdown: 'Hello' });
    expect(board.eventsSince(2).map((e) => e.seq)).toEqual([3]);
    expect(board.eventsSince(3)).toEqual([]);
  });

  it('tells subscribers about events only after the transaction committed', () => {
    const { board, channel } = newBoardWithChannel();
    const heard: LoggedEvent[] = [];
    let visibleWhenHeard: number[] = [];
    board.subscribe((event) => {
      heard.push(event);
      // Reading back from inside the listener shows everything committed.
      visibleWhenHeard = board.eventsSince(0).map((e) => e.seq);
    });

    board.createThread({ channelId: channel.id, author: owner, markdown: 'Hello' });

    expect(heard.map((e) => e.event.type)).toEqual(['thread', 'message']);
    expect(visibleWhenHeard).toEqual([1, 2, 3]);
  });

  it('announces nothing and logs nothing when a mutation fails', () => {
    const { board, channel } = newBoardWithChannel();
    const heard: LoggedEvent[] = [];
    board.subscribe((event) => heard.push(event));
    const before = board.latestSeq();

    expect(() => board.createChannel({ name: 'build' })).toThrow(BoardError);
    expect(() =>
      board.createThread({ channelId: channel.id, author: { kind: 'guest', guestId: 'gu_nobody' as never }, markdown: 'x' }),
    ).toThrow(BoardError);

    expect(heard).toEqual([]);
    expect(board.latestSeq()).toBe(before);
    expect(board.listThreads()).toEqual([]);
  });

  it('stops notifying after unsubscribe', () => {
    const { board, channel } = newBoardWithChannel();
    const heard: LoggedEvent[] = [];
    const unsubscribe = board.subscribe((event) => heard.push(event));
    unsubscribe();
    board.createThread({ channelId: channel.id, author: owner, markdown: 'Hello' });
    expect(heard).toEqual([]);
  });
});

describe('channels', () => {
  it('rejects duplicate names, on create and on rename', () => {
    const { board } = newBoardWithChannel();
    const other = board.createChannel({ name: 'general' });
    expect(() => board.createChannel({ name: 'build' })).toThrow(/already exists/);
    expect(() => board.updateChannel(other.id, { name: 'build' })).toThrow(/already exists/);
    expect(board.updateChannel(other.id, { name: 'general' }).name).toBe('general');
  });

  it('updates name, project folder and starter, and keeps untouched fields', () => {
    const { board, channel } = newBoardWithChannel();
    const starter = { command: '/pstack:poteto-mode', model: null, effort: null };
    const updated = board.updateChannel(channel.id, { projectFolder: 'C:\\code', starter });
    expect(updated).toMatchObject({ name: 'build', projectFolder: 'C:\\code', starter });
    expect(board.updateChannel(channel.id, { starter: null }).starter).toBeNull();
    expect(board.listChannels()).toHaveLength(1);
  });

  it('refuses to update an unknown channel', () => {
    const { board } = newBoardWithChannel();
    expect(() => board.updateChannel('ch_missing' as never, { name: 'x' })).toThrow(/No channel/);
  });
});

describe('threads', () => {
  it('creates a plain thread with its root text message', () => {
    const { board, channel } = newBoardWithChannel();
    const thread = board.createThread({ channelId: channel.id, author: owner, markdown: 'First **idea**', labels: { kind: 'idea' } });

    expect(thread).toMatchObject({ kind: 'plain', channelId: channel.id, labels: { kind: 'idea' }, createdBy: owner });
    expect(board.listMessages(thread.id)).toMatchObject([{ author: owner, body: { kind: 'text', markdown: 'First **idea**' } }]);
  });

  it('defaults the title to the first non-empty line, trimmed to 80 characters', () => {
    const { board, channel } = newBoardWithChannel();
    const make = (markdown: string, title?: string) =>
      board.createThread({ channelId: channel.id, author: owner, markdown, title }).title;

    expect(make('\n\n   Second line wins  \nthird')).toBe('Second line wins');
    expect(make('x'.repeat(100))).toBe('x'.repeat(80));
    expect(make('body', 'Given title')).toBe('Given title');
  });

  it('prefixes ids as the design says', () => {
    const { board, channel } = newBoardWithChannel();
    const thread = board.createThread({ channelId: channel.id, author: owner, markdown: 'x' });
    const [message] = board.listMessages(thread.id);
    expect(channel.id).toMatch(/^ch_[\w-]{8,}$/);
    expect(thread.id).toMatch(/^th_[\w-]{8,}$/);
    expect(message?.id).toMatch(/^msg_[\w-]{8,}$/);
  });

  it('lists messages in the order they were posted and moves the thread activity forward', () => {
    const { board, channel } = newBoardWithChannel();
    const thread = board.createThread({ channelId: channel.id, author: owner, markdown: 'root' });
    board.postMessage({ threadId: thread.id, author: owner, body: { kind: 'text', markdown: 'one' } });
    board.postMessage({ threadId: thread.id, author: owner, body: { kind: 'text', markdown: 'two' } });

    const texts = board.listMessages(thread.id).map((m) => (m.body.kind === 'text' ? m.body.markdown : ''));
    expect(texts).toEqual(['root', 'one', 'two']);
    const last = board.listMessages(thread.id).at(-1);
    expect(board.getThread(thread.id)?.lastActivityAt).toBe(last?.createdAt);
  });

  it('refuses to post to an unknown thread', () => {
    const { board } = newBoardWithChannel();
    expect(() =>
      board.postMessage({ threadId: 'th_missing' as never, author: owner, body: { kind: 'text', markdown: 'x' } }),
    ).toThrow(/No thread/);
  });
});

describe('labels', () => {
  it('merges new keys, overwrites existing ones and removes keys set to null', () => {
    const { board, channel } = newBoardWithChannel();
    const thread = board.createThread({ channelId: channel.id, author: owner, markdown: 'x', labels: { kind: 'bug', area: 'ui' } });

    const merged = board.setLabels(thread.id, { kind: 'feature', priority: 'high' });
    expect(merged.labels).toEqual({ kind: 'feature', area: 'ui', priority: 'high' });

    const removed = board.setLabels(thread.id, { area: null, missing: null });
    expect(removed.labels).toEqual({ kind: 'feature', priority: 'high' });
    expect(board.getThread(thread.id)?.labels).toEqual({ kind: 'feature', priority: 'high' });
  });

  it('emits a thread event carrying the new labels', () => {
    const { board, channel } = newBoardWithChannel();
    const thread = board.createThread({ channelId: channel.id, author: owner, markdown: 'x' });
    board.setLabels(thread.id, { kind: 'bug' });
    expect(board.eventsSince(0).at(-1)?.event).toMatchObject({ type: 'thread', thread: { labels: { kind: 'bug' } } });
  });
});

describe('tool calls', () => {
  it('fills in a tool message output later and emits the updated message', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null });
    const call = board.postMessage({
      threadId: agent.homeThreadId,
      author: { kind: 'agent', agentId: agent.id },
      body: { kind: 'tool', toolUseId: 'toolu_1', name: 'Read', input: { path: 'a.ts' }, output: null, isError: false },
    });

    const updated = board.updateToolCall({ messageId: call.id, output: 'file text', isError: true });

    expect(updated.body).toEqual({ kind: 'tool', toolUseId: 'toolu_1', name: 'Read', input: { path: 'a.ts' }, output: 'file text', isError: true });
    expect(board.getMessage(call.id)).toEqual(updated);
    expect(board.eventsSince(0).at(-1)?.event).toEqual({ type: 'message', message: updated });
  });

  it('lists the tool calls that have no output yet', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null });
    const post = (toolUseId: string, output: string | null) =>
      board.postMessage({
        threadId: agent.homeThreadId,
        author: { kind: 'agent', agentId: agent.id },
        body: { kind: 'tool', toolUseId, name: 'Read', input: {}, output, isError: false },
      });
    const open = post('toolu_open', null);
    post('toolu_done', 'text');
    board.postMessage({ threadId: agent.homeThreadId, author: owner, body: { kind: 'text', markdown: 'a text Message' } });

    expect(board.listOpenToolCalls().map((m) => m.id)).toEqual([open.id]);
    board.updateToolCall({ messageId: open.id, output: 'late', isError: false });
    expect(board.listOpenToolCalls()).toEqual([]);
  });

  it('refuses to update a message that is not a tool call', () => {
    const { board, channel } = newBoardWithChannel();
    const thread = board.createThread({ channelId: channel.id, author: owner, markdown: 'x' });
    const [root] = board.listMessages(thread.id);
    expect(() => board.updateToolCall({ messageId: root!.id, output: 'o', isError: false })).toThrow(/not a tool call/);
  });
});

describe('agents', () => {
  it('creates an idle Agent with a Home thread titled with its name', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: 'C:\\code', model: 'opus', effort: null });

    expect(agent).toMatchObject({ name: 'Ada', status: 'idle', model: 'opus', effort: null, sessionId: null, handedOffFrom: null, startedOnTask: null });
    expect(board.getThread(agent.homeThreadId)).toMatchObject({ kind: 'home', agentId: agent.id, title: 'Ada', channelId: channel.id });
    expect(board.listAgents()).toEqual([agent]);
  });

  it('records the status, session and model changes with agent events', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null });
    board.setAgentStatus(agent.id, 'working');
    board.setAgentSession(agent.id, 'sess-1');
    const final = board.setAgentChoice(agent.id, { model: 'sonnet' });

    expect(final).toMatchObject({ status: 'working', sessionId: 'sess-1', model: 'sonnet', effort: null });
    expect(board.getAgent(agent.id)).toEqual(final);
    expect(board.eventsSince(0).filter((e) => e.event.type === 'agent')).toHaveLength(4);
  });

  it('announces the count of background tasks only when it changes', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null });
    expect(agent.backgroundTasks).toBe(0);
    const before = board.eventsSince(0).length;

    board.setAgentBackgroundTasks(agent.id, 0);
    expect(board.eventsSince(0)).toHaveLength(before);
    board.setAgentBackgroundTasks(agent.id, 2);
    board.setAgentBackgroundTasks(agent.id, 2);
    expect(board.eventsSince(0)).toHaveLength(before + 1);
    expect(board.getAgent(agent.id)?.backgroundTasks).toBe(2);
  });

  it('notes a hand-off in the new Agent\'s Home thread', () => {
    const { board, channel } = newBoardWithChannel();
    const first = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null });
    const second = board.createAgent({ name: 'Bob', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null, handedOffFrom: first.id });
    expect(second.handedOffFrom).toBe(first.id);
    expect(board.listMessages(second.homeThreadId)).toMatchObject([{ body: { kind: 'note', text: 'Handed off from Ada in #build.' } }]);
  });

  it('refuses a hand-off from an Agent that does not exist, and creates nothing', () => {
    const { board, channel } = newBoardWithChannel();
    const hand = () =>
      board.createAgent({ name: 'Bob', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null, handedOffFrom: 'ag_nope' as AgentId });
    expect(hand).toThrow(BoardError);
    expect(board.listAgents()).toEqual([]);
  });
});

describe('default Channels', () => {
  it('creates #general, #grill-me and #build with their Starters', () => {
    const board = openBoard(':memory:');
    const created = board.seedDefaultChannels();
    expect(created.map((c) => [c.name, c.starter])).toEqual([
      ['general', null],
      ['grill-me', { command: '/grill-with-docs', model: null, effort: null }],
      ['build', { command: '/pstack:poteto-mode', model: null, effort: null }],
    ]);
    expect(board.listChannels()).toEqual(created);
  });

  it('seeds once per Board, so a renamed or deleted-by-rename Channel never comes back', () => {
    const board = openBoard(':memory:');
    const [general] = board.seedDefaultChannels();
    board.updateChannel(general!.id, { name: 'lobby' });

    expect(board.seedDefaultChannels()).toEqual([]);
    expect(board.listChannels().map((c) => c.name)).toEqual(['lobby', 'grill-me', 'build']);
  });

  it('remembers the flag across a reopen, and skips a name that is already taken', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-seed-')), 'board.sqlite');
    const first = openBoard(file);
    first.createChannel({ name: 'build', projectFolder: 'C:\\mine' });
    expect(first.seedDefaultChannels().map((c) => c.name)).toEqual(['general', 'grill-me']);
    first.close();

    const second = openBoard(file);
    expect(second.seedDefaultChannels()).toEqual([]);
    expect(second.listChannels().find((c) => c.name === 'build')?.projectFolder).toBe('C:\\mine');
    second.close();
  });
});

describe('guests', () => {
  it('registers a Guest once per name', () => {
    const { board } = newBoardWithChannel();
    const first = board.registerGuest('claude-session-a');
    const again = board.registerGuest('claude-session-a');
    expect(again).toEqual(first);
    expect(board.listGuests()).toHaveLength(1);
    expect(first.id).toMatch(/^gu_/);
    expect(board.eventsSince(0).filter((e) => e.event.type === 'guest')).toHaveLength(1);
  });
});

describe('settings', () => {
  it('starts from the defaults and merges updates', () => {
    const { board } = newBoardWithChannel();
    expect(board.getSettings()).toEqual(defaultSettings);
    expect(defaultSettings.loopLimit).toBe(20);

    const updated = board.updateSettings({ loopLimit: 5 });
    expect(updated).toEqual({ ...defaultSettings, loopLimit: 5 });
    expect(board.getSettings()).toEqual(updated);
    expect(board.eventsSince(0).at(-1)?.event).toEqual({ type: 'settings', settings: updated });
  });
});

describe('model settings and Agent rows from before effort existed', () => {
  it('defaults to opus at xhigh for Agents and sonnet at medium for coding subagents', () => {
    const { board } = newBoardWithChannel();
    expect(board.getSettings()).toMatchObject({
      defaultModel: 'opus',
      defaultEffort: 'xhigh',
      codingModel: 'sonnet',
      codingEffort: 'medium',
    });
  });

  it('reads settings stored before the model settings existed, with the defaults filled in', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(schemaSql);
    db.prepare("insert into settings (key, value) values ('loopLimit', '7')").run();
    expect(new Board(db).getSettings()).toEqual({ ...defaultSettings, loopLimit: 7 });
  });

  it('adds the effort column to an older database and reads its Agents with a null effort', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-old-board-'));
    const file = path.join(dir, 'board.db');
    try {
      const old = new DatabaseSync(file);
      // The agents table as it was before effort, with one Agent and a Starter that has no effort.
      old.exec(schemaSql.replace('  effort text,\n', ''));
      old.exec(`insert into channels (id, name, starter, created_at) values ('ch_1', 'build', '{"command":"/x","model":"opus"}', 'then');
        insert into threads (id, channel_id, title, labels, created_by, created_at, last_activity_at, kind, agent_id)
          values ('th_1', 'ch_1', 'ada', '{}', '{"kind":"owner"}', 'then', 'then', 'home', 'ag_1');
        insert into agents (id, name, channel_id, home_thread_id, project_folder, model, status, created_at)
          values ('ag_1', 'ada', 'ch_1', 'th_1', 'C:\\code', 'sonnet', 'idle', 'then');`);
      old.close();

      const board = openBoard(file);
      expect(board.getAgent('ag_1' as AgentId)).toMatchObject({ model: 'sonnet', effort: null });
      expect(board.getChannel('ch_1' as ChannelId)?.starter).toEqual({ command: '/x', model: 'opus', effort: null });
      board.close();
      openBoard(file).close(); // opening again leaves the column alone
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Deliveries in a database from before the dropped state', () => {
  it('keeps its Deliveries and can drop them', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-old-deliveries-'));
    const file = path.join(dir, 'board.db');
    try {
      const old = new DatabaseSync(file);
      old.exec(schemaSql.replace("'sent', 'dropped'", "'sent'"));
      old.exec(`insert into channels (id, name, created_at) values ('ch_1', 'build', 'then');
        insert into threads (id, channel_id, title, labels, created_by, created_at, last_activity_at, kind, agent_id)
          values ('th_1', 'ch_1', 'ada', '{}', '{"kind":"owner"}', 'then', 'then', 'home', 'ag_1');
        insert into agents (id, name, channel_id, home_thread_id, project_folder, model, status, created_at)
          values ('ag_1', 'ada', 'ch_1', 'th_1', 'C:\\code', 'sonnet', 'idle', 'then');
        insert into messages (id, thread_id, author, body, created_at)
          values ('m_1', 'th_1', '{"kind":"owner"}', '{"kind":"text","markdown":"hi"}', 'then');
        insert into deliveries (agent_id, message_id, state) values ('ag_1', 'm_1', 'pending');`);
      old.close();

      const board = openBoard(file);
      const agentId = 'ag_1' as AgentId;
      expect(board.listDeliveries(agentId).map((d) => d.state)).toEqual(['pending']);
      expect(board.dropDeliveries(agentId, board.pendingDeliveries(agentId).map((p) => p.message.id))).toBe(1);
      expect(board.listDeliveries(agentId).map((d) => d.state)).toEqual(['dropped']);
      board.close();

      const again = openBoard(file); // opening again leaves the table alone
      expect(again.listDeliveries(agentId).map((d) => d.state)).toEqual(['dropped']);
      again.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('snapshot', () => {
  it('returns everything plus the latest event seq', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = board.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null });
    const guest = board.registerGuest('g');
    const snapshot = board.snapshot();

    expect(snapshot.channels).toEqual([channel]);
    expect(snapshot.agents).toEqual([agent]);
    expect(snapshot.guests).toEqual([guest]);
    expect(snapshot.threads.map((t) => t.id)).toEqual([agent.homeThreadId]);
    expect(snapshot.settings).toEqual(defaultSettings);
    expect(snapshot.heldDeliveries).toEqual({});
    expect(snapshot.seq).toBe(board.latestSeq());
    expect(snapshot.seq).toBe(board.eventsSince(0).at(-1)?.seq);
  });
});

describe('a file database', () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
  });

  it('keeps everything, including the event log, across reopening', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-board-'));
    folders.push(folder);
    const file = path.join(folder, 'board.sqlite');

    const first = openBoard(file);
    const channel = first.createChannel({ name: 'build', starter: { command: '/x', model: 'opus', effort: null } });
    const thread = first.createThread({ channelId: channel.id, author: owner, markdown: 'Remember me', labels: { a: 'b' } });
    const agent = first.createAgent({ name: 'Ada', channelId: channel.id, projectFolder: 'C:\\code', model: null, effort: null });
    first.updateSettings({ loopLimit: 7 });
    const seq = first.latestSeq();
    first.close();

    const second = openBoard(file);
    expect(second.listChannels()).toEqual([channel]);
    expect(second.getThread(thread.id)).toEqual(thread);
    expect(second.listMessages(thread.id)).toHaveLength(1);
    expect(second.getAgent(agent.id)).toEqual(agent);
    expect(second.getSettings().loopLimit).toBe(7);
    expect(second.latestSeq()).toBe(seq);

    second.createThread({ channelId: channel.id, author: owner, markdown: 'more' });
    expect(second.latestSeq()).toBeGreaterThan(seq);
    second.close();
  });
});
