import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { Board, BoardError, openBoard } from '../../src/core/board';
import { defaultSettings, type ChannelId, type LoggedEvent, type ThreadId } from '../../src/core/model';
import { inboxItems } from '../../src/core/inbox';
import { schemaSql } from '../../src/core/schema';
import { agentAuthor, newAgent, newBoard, newBoardWithChannel, owner, testRootFolder } from './helpers';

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

  it('chooses a folder name when the Channel is made, and renaming leaves it alone', () => {
    const { board, channel } = newBoardWithChannel();
    expect(channel.folderName).toBe('build');
    const renamed = board.updateChannel(channel.id, { name: 'Release Work' });
    expect(renamed).toMatchObject({ name: 'Release Work', folderName: 'build' });
    // The old name's folder is still taken, and the new name's is free.
    expect(board.createChannel({ name: 'Build' }).folderName).toBe('build-2');
    expect(board.createChannel({ name: 'Release Notes' }).folderName).toBe('release-notes');
  });

  it('refuses to update an unknown channel', () => {
    const { board } = newBoardWithChannel();
    expect(() => board.updateChannel('ch_missing' as never, { name: 'x' })).toThrow(/No channel/);
  });
});

describe('threads', () => {
  it('creates a Note with its root text message', () => {
    const { board, channel } = newBoardWithChannel();
    const thread = board.createThread({ channelId: channel.id, author: owner, markdown: 'First **idea**', labels: { kind: 'idea' } });

    expect(thread).toMatchObject({ kind: 'note', channelId: channel.id, labels: { kind: 'idea' }, createdBy: owner });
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
    const agent = newAgent(board, channel.id, 'Ada');
    const call = board.postMessage({
      threadId: agent.threadId,
      author: { kind: 'agent', agentId: agent.id },
      body: { kind: 'tool', toolUseId: 'toolu_1', name: 'Read', input: { path: 'a.ts' }, output: null, isError: false, parentToolUseId: null },
    });

    const updated = board.updateToolCall({ messageId: call.id, output: 'file text', isError: true });

    expect(updated.body).toEqual({ kind: 'tool', toolUseId: 'toolu_1', name: 'Read', input: { path: 'a.ts' }, output: 'file text', isError: true, parentToolUseId: null });
    expect(board.getMessage(call.id)).toEqual(updated);
    expect(board.eventsSince(0).at(-1)?.event).toEqual({ type: 'message', message: updated });
  });

  it('lists the tool calls that have no output yet', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id, 'Ada');
    const post = (toolUseId: string, output: string | null) =>
      board.postMessage({
        threadId: agent.threadId,
        author: { kind: 'agent', agentId: agent.id },
        body: { kind: 'tool', toolUseId, name: 'Read', input: {}, output, isError: false, parentToolUseId: null },
      });
    const open = post('toolu_open', null);
    post('toolu_done', 'text');
    board.postMessage({ threadId: agent.threadId, author: owner, body: { kind: 'text', markdown: 'a text Message' } });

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

describe('Agent Threads', () => {
  const start = (board: Board, channelId: ChannelId, markdown = '@janko hello') =>
    board.createAgentThread({ channelId, markdown, folder: 'C:\\root\\build\\hello', model: 'opus', effort: 'high' });

  it('makes the Thread, its Agent and the Owner\'s start Message in one step', () => {
    const { board, channel } = newBoardWithChannel();
    const { thread, agent, message } = start(board, channel.id);

    expect(thread).toMatchObject({ kind: 'agent', agentId: agent.id, folder: 'C:\\root\\build\\hello', title: '@janko hello', createdBy: owner });
    expect(agent).toMatchObject({ name: 'janko', status: 'idle', threadId: thread.id, startMessageId: message.id, model: 'opus', effort: 'high', startedOnTask: null });
    expect(board.listMessages(thread.id)).toMatchObject([{ id: message.id, author: owner, body: { kind: 'text', markdown: '@janko hello' } }]);
    expect(board.pendingDeliveries(agent.id).map((p) => p.message.id)).toEqual([message.id]);
    expect(board.eventsSince(0).map((e) => e.event.type)).toEqual(['channel', 'thread', 'agent', 'message']);
  });

  it('makes nothing when the Channel does not exist', () => {
    const board = newBoard();
    expect(() => start(board, 'ch_nope' as ChannelId)).toThrow(BoardError);
    expect(board.listThreads()).toEqual([]);
    expect(board.listAgents()).toEqual([]);
  });

  it('turns a Note into an Agent Thread, with the reply as the start Message after the earlier Messages', () => {
    const { board, channel } = newBoardWithChannel();
    const note = board.createThread({ channelId: channel.id, author: owner, markdown: 'an idea' });
    const guest = board.registerGuest('g');
    board.postMessage({ threadId: note.id, author: { kind: 'guest', guestId: guest.id }, body: { kind: 'text', markdown: 'a thought' } });
    const before = board.eventsSince(0).length;

    const { thread, agent, message } = board.startAgentInNote({
      threadId: note.id, markdown: '@janko take it', folder: 'C:\\root\\build\\idea', model: null, effort: null,
    });

    expect(thread).toMatchObject({ id: note.id, kind: 'agent', agentId: agent.id, folder: 'C:\\root\\build\\idea', title: 'an idea' });
    expect(agent).toMatchObject({ threadId: note.id, channelId: channel.id, startMessageId: message.id, model: null, effort: null });
    expect(board.listMessages(note.id).map((m) => m.id).at(-1)).toBe(message.id);
    expect(board.listMessages(note.id)).toHaveLength(3);
    // The earlier Messages were never delivered. Only the start Message was.
    expect(board.listDeliveries(agent.id).map((d) => d.messageId)).toEqual([message.id]);
    expect(thread.lastActivityAt).toBe(message.createdAt);
    expect(board.eventsSince(before).map((e) => e.event.type)).toEqual(['agent', 'message', 'thread']);
  });

  it('refuses to start an Agent in a Thread that is not a Note, and changes nothing', () => {
    const { board, channel } = newBoardWithChannel();
    const { thread } = start(board, channel.id);
    const seq = board.latestSeq();
    const again = () => board.startAgentInNote({ threadId: thread.id, markdown: '@janko', folder: 'C:\\x', model: null, effort: null });
    expect(again).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(board.latestSeq()).toBe(seq);
    expect(board.listAgents()).toHaveLength(1);
  });

  describe('a Fresh session', () => {
    it('Ends the current Agent, makes a new one on the same model, effort and folder, and posts a Notice', () => {
      const { board, channel } = newBoardWithChannel();
      const { thread, agent: first } = start(board, channel.id);
      board.setAgentSession(first.id, 'sess-1');

      const { thread: after, agent: second } = board.startFreshSession(thread.id);

      expect(board.getAgent(first.id)).toMatchObject({ status: 'ended', sessionId: 'sess-1' });
      expect(second).toMatchObject({ name: 'janko', status: 'idle', threadId: thread.id, model: 'opus', effort: 'high', sessionId: null, startMessageId: null });
      expect(after).toMatchObject({ kind: 'agent', agentId: second.id, folder: thread.folder });
      expect(board.getThread(thread.id)).toEqual(after);
      const last = board.listMessages(thread.id).at(-1);
      expect(last).toMatchObject({ author: { kind: 'app' }, body: { kind: 'notice', text: 'Started a fresh session.' } });
      expect(after.lastActivityAt).toBe(last?.createdAt);
      expect(board.listMessages(thread.id)).toHaveLength(2);
    });

    it('accepts a current Agent that is Ended already, as the route Ends it through the engine first', () => {
      const { board, channel } = newBoardWithChannel();
      const { thread, agent: first } = start(board, channel.id);
      board.endAgent(first.id);
      const { agent: second } = board.startFreshSession(thread.id);
      expect(board.getAgent(first.id)?.status).toBe('ended');
      expect(second.status).toBe('idle');
    });

    it('sends the next Owner reply to the new Agent and nothing to the old one', () => {
      const { board, channel } = newBoardWithChannel();
      const { thread, agent: first } = start(board, channel.id);
      const { agent: second } = board.startFreshSession(thread.id);
      const reply = board.postMessage({ threadId: thread.id, author: owner, body: { kind: 'text', markdown: 'go on' } });

      expect(board.listDeliveries(second.id)).toEqual([{ agentId: second.id, messageId: reply.id, state: 'pending' }]);
      expect(board.listDeliveries(first.id).map((d) => d.messageId)).not.toContain(reply.id);
    });

    it('releases the Claims of the Agent it Ends', () => {
      const { board, channel } = newBoardWithChannel();
      const { thread, agent } = start(board, channel.id);
      const task = board.createTask({ channelId: channel.id, author: owner, title: 'T', markdown: 'do it' });
      board.claimTask(task.id, agentAuthor(agent.id));

      board.startFreshSession(thread.id);

      expect(board.getThread(task.id)).toMatchObject({ task: { status: { state: 'ready' } } });
    });

    it('refuses a Note and an unknown Thread', () => {
      const { board, channel } = newBoardWithChannel();
      const note = board.createThread({ channelId: channel.id, author: owner, markdown: 'x' });
      expect(() => board.startFreshSession(note.id)).toThrow(expect.objectContaining({ code: 'conflict' }));
      expect(() => board.startFreshSession('th_nope' as ThreadId)).toThrow(expect.objectContaining({ code: 'not-found' }));
    });
  });
});

describe('agents', () => {
  it('records the status, session and model changes with agent events', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id, 'Ada');
    const before = board.eventsSince(0).filter((e) => e.event.type === 'agent').length;
    board.setAgentStatus(agent.id, 'working');
    board.setAgentSession(agent.id, 'sess-1');
    const final = board.setAgentChoice(agent.id, { model: 'sonnet' });

    expect(final).toMatchObject({ status: 'working', sessionId: 'sess-1', model: 'sonnet', effort: null });
    expect(board.getAgent(agent.id)).toEqual(final);
    expect(board.eventsSince(0).filter((e) => e.event.type === 'agent')).toHaveLength(before + 3);
  });

  it('announces the count of background tasks only when it changes', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id, 'Ada');
    expect(agent.backgroundTasks).toBe(0);
    const before = board.eventsSince(0).length;

    board.setAgentBackgroundTasks(agent.id, 0);
    expect(board.eventsSince(0)).toHaveLength(before);
    board.setAgentBackgroundTasks(agent.id, 2);
    board.setAgentBackgroundTasks(agent.id, 2);
    expect(board.eventsSince(0)).toHaveLength(before + 1);
    expect(board.getAgent(agent.id)?.backgroundTasks).toBe(2);
  });
});

describe('default Channels', () => {
  it('creates #general only', () => {
    const board = newBoard();
    const created = board.seedDefaultChannels();
    expect(created.map((c) => [c.name, c.folderName])).toEqual([['general', 'general']]);
    expect(board.listChannels()).toEqual(created);
  });

  it('seeds once per Board, so a renamed Channel never comes back', () => {
    const board = newBoard();
    const [general] = board.seedDefaultChannels();
    board.updateChannel(general!.id, { name: 'lobby' });

    expect(board.seedDefaultChannels()).toEqual([]);
    expect(board.listChannels().map((c) => c.name)).toEqual(['lobby']);
  });

  it('remembers the flag across a reopen, and skips a name that is already taken', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-seed-')), 'board.sqlite');
    const first = openBoard(file, { defaultRootFolder: testRootFolder });
    first.createChannel({ name: 'general' });
    expect(first.seedDefaultChannels()).toEqual([]);
    first.close();

    const second = openBoard(file, { defaultRootFolder: testRootFolder });
    expect(second.seedDefaultChannels()).toEqual([]);
    expect(second.listChannels().map((c) => c.name)).toEqual(['general']);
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
    const stored = { ...defaultSettings, rootFolder: testRootFolder };
    expect(board.getSettings()).toEqual(stored);
    expect(defaultSettings.loopLimit).toBe(20);

    const updated = board.updateSettings({ loopLimit: 5 });
    expect(updated).toEqual({ ...stored, loopLimit: 5 });
    expect(board.getSettings()).toEqual(updated);
    expect(board.eventsSince(0).at(-1)?.event).toEqual({ type: 'settings', settings: updated });
  });

  it('fills in the root folder from the Board\'s default until the Owner chooses one', () => {
    const { board } = newBoardWithChannel();
    expect(board.getSettings().rootFolder).toBe(testRootFolder);
    board.updateSettings({ loopLimit: 5 });
    // An unrelated change must not freeze the default as the Owner's choice.
    expect(board.updateSettings({}).rootFolder).toBe(testRootFolder);

    const chosen = path.resolve(os.tmpdir(), 'chosen-root');
    expect(board.updateSettings({ rootFolder: chosen }).rootFolder).toBe(chosen);
    expect(board.getSettings().rootFolder).toBe(chosen);
  });

  it('keeps the chosen root folder across a reopen, whatever default the next open is given', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-root-setting-'));
    try {
      const file = path.join(folder, 'board.sqlite');
      const chosen = path.join(folder, 'mine');
      const first = openBoard(file, { defaultRootFolder: testRootFolder });
      first.updateSettings({ rootFolder: chosen });
      first.close();
      const second = openBoard(file, { defaultRootFolder: path.join(folder, 'other') });
      expect(second.getSettings().rootFolder).toBe(chosen);
      second.close();
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('refuses a root folder that is empty or not an absolute path', () => {
    const { board } = newBoardWithChannel();
    for (const rootFolder of ['', '   ', 'relative\\folder', './here', '\\foo', '\\foo\\bar', '\\\\server', '\\\\.\\PhysicalDrive0', '\\\\.\\pipe\\x', '\\\\?\\C:\\x']) {
      expect(() => board.updateSettings({ rootFolder }), rootFolder).toThrow();
    }
    expect(board.getSettings().rootFolder).toBe(testRootFolder);
  });

  it('accepts a drive path and a UNC share', () => {
    const { board } = newBoardWithChannel();
    for (const rootFolder of ['D:\\work', 'D:/work', '\\\\server\\share']) {
      expect(board.updateSettings({ rootFolder }).rootFolder).toBe(rootFolder);
    }
  });
});

describe('applyRootMove', () => {
  const folderOf = (board: Board, threadId: ThreadId) => {
    const thread = board.getThread(threadId);
    return thread?.kind === 'agent' ? thread.folder : null;
  };

  it('sets the root and moves the Thread folders inside a moved Channel folder, leaving the others', () => {
    const { board, channel } = newBoardWithChannel();
    const inside = newAgent(board, channel.id, 'ada');
    const outside = newAgent(board, channel.id, 'bo');
    const sameName = newAgent(board, channel.id, 'cy');
    const loose = newAgent(board, channel.id, 'di');
    const atChannel = newAgent(board, channel.id, 'ed');
    // newAgent gives every Thread C:\code, so each is put in place by writing its folder.
    const set = (agent: typeof inside, folder: string) => {
      const db = (board as unknown as { db: DatabaseSync }).db;
      db.prepare('update threads set folder = ? where id = ?').run(folder, agent.threadId);
    };
    set(inside, `${testRootFolder}\\build\\fix`);
    set(outside, 'C:\\elsewhere\\fix');
    set(sameName, `${testRootFolder.toUpperCase()}-more\\fix`);
    // A v1 project folder under the old root, outside every Channel folder.
    set(loose, `${testRootFolder}\\loose\\proj`);
    set(atChannel, `${testRootFolder.toUpperCase()}/build`);
    const seen: LoggedEvent[] = [];
    board.subscribe((event) => seen.push(event));
    const move = {
      from: testRootFolder,
      to: 'D:\\new root',
      folders: [{ from: `${testRootFolder}\\build`, to: 'D:\\new root\\build' }],
    };

    const settings = board.applyRootMove(move);

    expect(settings.rootFolder).toBe('D:\\new root');
    expect(board.getSettings().rootFolder).toBe('D:\\new root');
    expect(folderOf(board, inside.threadId)).toBe('D:\\new root\\build\\fix');
    expect(folderOf(board, outside.threadId)).toBe('C:\\elsewhere\\fix');
    expect(folderOf(board, sameName.threadId)).toBe(`${testRootFolder.toUpperCase()}-more\\fix`);
    expect(folderOf(board, loose.threadId)).toBe(`${testRootFolder}\\loose\\proj`);
    expect(folderOf(board, atChannel.threadId)).toBe('D:\\new root\\build');
    expect(seen.map((logged) => logged.event.type)).toEqual(['settings', 'thread', 'thread']);
  });

  it('refuses a root that is not a full path, and changes nothing', () => {
    const { board } = newBoardWithChannel();
    expect(() => board.applyRootMove({ from: testRootFolder, to: 'relative', folders: [] })).toThrow(BoardError);
    expect(board.getSettings().rootFolder).toBe(testRootFolder);
  });
});

describe('model settings', () => {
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
    expect(new Board(db, testRootFolder).getSettings()).toEqual({ ...defaultSettings, rootFolder: testRootFolder, loopLimit: 7 });
  });
});


describe('snapshot', () => {
  it('returns everything plus the latest event seq', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id, 'Ada');
    const guest = board.registerGuest('g');
    const snapshot = board.snapshot();

    expect(snapshot.channels).toEqual([channel]);
    expect(snapshot.agents).toEqual([agent]);
    expect(snapshot.guests).toEqual([guest]);
    expect(snapshot.threads.map((t) => t.id)).toEqual([agent.threadId]);
    expect(snapshot.settings).toEqual({ ...defaultSettings, rootFolder: testRootFolder });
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

  it('keeps everything, including the event log, across reopening, and writes no backup', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-board-'));
    folders.push(folder);
    const file = path.join(folder, 'board.sqlite');

    const first = openBoard(file, { defaultRootFolder: testRootFolder });
    const channel = first.createChannel({ name: 'build' });
    const thread = first.createThread({ channelId: channel.id, author: owner, markdown: 'Remember me', labels: { a: 'b' } });
    const { agent } = first.createAgentThread({ channelId: channel.id, markdown: '@janko hi', folder: 'C:\\code', model: null, effort: null });
    first.updateSettings({ loopLimit: 7 });
    const seq = first.latestSeq();
    first.close();

    const second = openBoard(file, { defaultRootFolder: testRootFolder });
    expect(second.listChannels()).toEqual([channel]);
    expect(second.getThread(thread.id)).toEqual(thread);
    expect(second.listMessages(thread.id)).toHaveLength(1);
    expect(second.getAgent(agent.id)).toEqual(agent);
    expect(second.getSettings().loopLimit).toBe(7);
    expect(second.latestSeq()).toBe(seq);

    second.createThread({ channelId: channel.id, author: owner, markdown: 'more' });
    expect(second.latestSeq()).toBeGreaterThan(seq);
    second.close();
    expect(fs.existsSync(`${file}.pre-1.2.0`)).toBe(false);
  });
});

describe('the Inbox', () => {
  const text = (markdown: string) => ({ kind: 'text' as const, markdown });

  it('an Agent writing the Handle is a Mention that announces the Thread; a Guest or the Owner doing it is not', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id);
    const guest = board.registerGuest('visitor');
    board.postMessage({ threadId: agent.threadId, author: owner, body: text('@owner I am here') });
    board.postMessage({ threadId: agent.threadId, author: { kind: 'guest', guestId: guest.id }, body: text('@owner psst') });
    board.postMessage({ threadId: agent.threadId, author: agentAuthor(agent.id), body: text('no mention here') });
    expect(board.getThread(agent.threadId)?.mentionAt).toBeNull();

    const seq = board.latestSeq();
    const message = board.postMessage({ threadId: agent.threadId, author: agentAuthor(agent.id), body: text('Need a call, @Owner.') });
    expect(board.getThread(agent.threadId)?.mentionAt).toBe(message.createdAt);
    expect(board.eventsSince(seq).some((e) => e.event.type === 'thread' && e.event.thread.mentionAt === message.createdAt)).toBe(true);
  });

  it('a tool call or a notice that holds the Handle is not a Mention', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id);
    board.postMessage({ threadId: agent.threadId, author: agentAuthor(agent.id), body: { kind: 'notice', text: '@owner' } });
    expect(board.getThread(agent.threadId)?.mentionAt).toBeNull();
  });

  it('follows the Handle in Settings', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id);
    board.updateSettings({ handle: '@boss' });
    board.postMessage({ threadId: agent.threadId, author: agentAuthor(agent.id), body: text('@owner?') });
    expect(board.getThread(agent.threadId)?.mentionAt).toBeNull();
    board.postMessage({ threadId: agent.threadId, author: agentAuthor(agent.id), body: text('@boss?') });
    expect(board.getThread(agent.threadId)?.mentionAt).not.toBeNull();
  });

  it('Working to Idle of the current Agent is Your turn, and nothing else is', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id);
    board.setAgentStatus(agent.id, 'idle');
    expect(board.getThread(agent.threadId)?.yourTurnAt).toBeNull();
    board.setAgentStatus(agent.id, 'working');
    expect(board.getThread(agent.threadId)?.yourTurnAt).toBeNull();
    const seq = board.latestSeq();
    board.setAgentStatus(agent.id, 'idle');
    expect(board.getThread(agent.threadId)?.yourTurnAt).not.toBeNull();
    expect(board.eventsSince(seq).some((e) => e.event.type === 'thread' && e.event.thread.yourTurnAt !== null)).toBe(true);
  });

  it('Working to Ended is not Your turn, and neither is a replaced Agent going Idle', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id);
    board.setAgentStatus(agent.id, 'working');
    board.endAgent(agent.id);
    expect(board.getThread(agent.threadId)?.yourTurnAt).toBeNull();

    const old = newAgent(board, channel.id, 'bob');
    board.setAgentStatus(old.id, 'working');
    const { agent: fresh } = board.startFreshSession(old.threadId);
    expect(board.getThread(old.threadId)?.yourTurnAt).toBeNull();
    // The Fresh session's new Agent starting is not Your turn, and the old one finishing late is not either.
    board.setAgentStatus(old.id, 'idle');
    expect(board.getThread(old.threadId)?.yourTurnAt).toBeNull();
    board.setAgentStatus(fresh.id, 'working');
    expect(board.getThread(old.threadId)?.yourTurnAt).toBeNull();
    board.setAgentStatus(fresh.id, 'idle');
    expect(board.getThread(old.threadId)?.yourTurnAt).not.toBeNull();
  });

  it('markSeen sets the Owner\'s time from the server clock, announces the Thread, and clears both items', async () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id);
    board.postMessage({ threadId: agent.threadId, author: agentAuthor(agent.id), body: text('@owner?') });
    board.setAgentStatus(agent.id, 'working');
    board.setAgentStatus(agent.id, 'idle');
    expect(inboxItems([board.getThread(agent.threadId)!])).toHaveLength(2);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const seq = board.latestSeq();
    const seen = board.markSeen(agent.threadId);
    expect(seen.ownerSeenAt).not.toBeNull();
    expect(inboxItems([seen])).toEqual([]);
    expect(board.eventsSince(seq).map((e) => e.event.type)).toEqual(['thread']);
    expect(() => board.markSeen('th_missing' as ThreadId)).toThrow(BoardError);
  });

  it('a new Thread has the three times empty, in the Thread and in the snapshot', () => {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id);
    expect(board.getThread(agent.threadId)).toMatchObject({ ownerSeenAt: null, mentionAt: null, yourTurnAt: null });
    expect(board.snapshot().threads[0]).toMatchObject({ ownerSeenAt: null, mentionAt: null, yourTurnAt: null });
  });

  it('accepts a Handle that starts with @ and has no spaces, and refuses the rest', () => {
    const board = newBoard();
    expect(board.getSettings().handle).toBe('@owner');
    for (const bad of ['owner', '@', '@two words', '@own!er', '', ' @owner', '@.', '@-', '@...', '@owner.', '@-owner']) {
      expect(() => board.updateSettings({ handle: bad }), bad).toThrow();
    }
    expect(board.updateSettings({ handle: '@the.boss-1_x' }).handle).toBe('@the.boss-1_x');
  });

  it('stores the Mode colors as one value, from the defaults, and refuses a color that is not #rrggbb', () => {
    const board = newBoard();
    expect(board.getSettings().modeColors).toEqual({ grilling: '#3b82c4', building: '#c0392b', buildingSubagent: '#e08a80' });
    for (const bad of ['red', '#fff', '#12345g', '3b82c4', '#3b82c4ff']) {
      expect(() => board.updateSettings({ modeColors: { grilling: bad, building: '#c0392b', buildingSubagent: '#e08a80' } }), bad).toThrow();
    }
    const colors = { grilling: '#112233', building: '#AABBCC', buildingSubagent: '#445566' };
    expect(board.updateSettings({ modeColors: colors }).modeColors).toEqual(colors);
    expect(board.getSettings().modeColors).toEqual(colors);
  });
});
