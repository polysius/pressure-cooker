// A board made by Pressure Cooker 1.1.1 or earlier, opened by 1.2.0.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openBoard } from '../../src/core/board';
import type { AgentId, ChannelId, MessageId, ThreadId } from '../../src/core/model';
import { schema111Sql } from './legacy-schema';
import { testRootFolder } from './helpers';

let folder: string;
let file: string;
const backup = () => `${file}.pre-1.2.0`;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-migration-'));
  file = path.join(folder, 'board.sqlite');
});
afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

const open = () => openBoard(file, { defaultRootFolder: testRootFolder });

const owner = '{"kind":"owner"}';
const oldApp = '{"kind":"janko"}';
const text = (markdown: string) => JSON.stringify({ kind: 'text', markdown });

/** A board as 1.1.1 left it, written straight into the old schema. */
function build111Board(schema = schema111Sql): void {
  const old = new DatabaseSync(file);
  old.exec('pragma journal_mode = wal');
  old.exec(schema);
  old.exec(`
    insert into channels (id, name, project_folder, starter, created_at) values
      ('ch_general', 'general', null, null, '2026-12-01T00:00:00Z'),
      ('ch_grill', 'grill-me', 'D:\\notes', '{"command":"/grill-with-docs","model":null}', '2026-12-01T00:00:01Z'),
      ('ch_build', 'build', 'D:\\build', '{"command":"/pstack:poteto-mode","model":"sonnet","effort":"high"}', '2026-12-01T00:00:02Z'),
      ('ch_clash', 'Grill Me', null, null, '2026-12-01T00:00:03Z'),
      ('ch_odd', 'CON', null, null, '2026-12-01T00:00:04Z');

    insert into agents (id, name, channel_id, home_thread_id, project_folder, model, effort, session_id, status, handed_off_from,
                        started_on_task, created_at, loop_count, background_tasks) values
      ('ag_ada', 'ada', 'ch_build', 'th_home', 'D:\\projects\\doom', 'opus', 'xhigh', 'sess-1', 'working', null, null, '2026-12-02T00:00:00Z', 3, 2),
      ('ag_bob', 'bob', 'ch_build', 'th_bobhome', 'D:\\projects\\bob', null, null, null, 'ended', 'ag_ada', 'th_task', '2026-12-02T00:00:01Z', 0, 0);

    insert into threads (id, channel_id, title, labels, created_by, created_at, last_activity_at, kind, agent_id) values
      ('th_home', 'ch_build', 'ada', '{}', '${owner}', '2026-12-02T00:00:00Z', '2026-12-02T00:00:09Z', 'home', 'ag_ada'),
      ('th_bobhome', 'ch_build', 'bob', '{}', '${owner}', '2026-12-02T00:00:01Z', '2026-12-02T00:00:01Z', 'home', 'ag_bob'),
      ('th_plain', 'ch_general', 'A plain thread', '{"kind":"idea"}', '${owner}', '2026-12-03T00:00:00Z', '2026-12-03T00:00:01Z', 'plain', null),
      ('th_appmade', 'ch_general', 'Made by the app', '{}', '${oldApp}', '2026-12-03T00:00:02Z', '2026-12-03T00:00:02Z', 'plain', null);
    insert into threads (id, channel_id, title, labels, created_by, created_at, last_activity_at, kind, task_state, claimed_by, assignee) values
      ('th_task', 'ch_build', 'Write the parser', '{}', '${owner}', '2026-12-04T00:00:00Z', '2026-12-04T00:00:03Z', 'task', 'claimed', 'ag_ada', 'ag_ada'),
      ('th_dep', 'ch_build', 'Then test it', '{}', '${owner}', '2026-12-04T00:00:01Z', '2026-12-04T00:00:01Z', 'task', 'waiting', null, null);
    insert into task_dependencies (thread_id, depends_on) values ('th_dep', 'th_task');

    insert into messages (id, thread_id, author, body, created_at) values
      ('m_home1', 'th_home', '${owner}', '${text('hello ada')}', '2026-12-02T00:00:02Z'),
      ('m_home2', 'th_home', '{"kind":"agent","agentId":"ag_ada"}', '${text('hello owner')}', '2026-12-02T00:00:03Z'),
      ('m_handoff', 'th_bobhome', '${oldApp}', '{"kind":"note","text":"Handed off from ada in #build."}', '2026-12-02T00:00:04Z'),
      ('m_plain', 'th_plain', '${owner}', '${text('an idea')}', '2026-12-03T00:00:00Z'),
      ('m_note', 'th_plain', '${oldApp}', '{"kind":"note","text":"Pressure Cooker says hi."}', '2026-12-03T00:00:01Z'),
      ('m_tool', 'th_home', '{"kind":"agent","agentId":"ag_ada"}', '{"kind":"tool","toolUseId":"t1","name":"Read","input":{},"output":null,"isError":false}', '2026-12-02T00:00:05Z'),
      ('m_task', 'th_task', '${owner}', '${text('Write it')}', '2026-12-04T00:00:00Z'),
      ('m_tasknote', 'th_task', '${oldApp}', '{"kind":"note","text":"ada claimed this Task."}', '2026-12-04T00:00:03Z');

    insert into deliveries (agent_id, message_id, state) values
      ('ag_ada', 'm_home1', 'sent'), ('ag_ada', 'm_task', 'pending'), ('ag_bob', 'm_handoff', 'dropped');

    insert into settings (key, value) values ('loopLimit', '7'), ('defaultModel', '"sonnet"');
    insert into meta (key, value) values ('default_channels_seeded', 'true');
    insert into events (at, json) values
      ('2026-12-01T00:00:00Z', '{"type":"channel","channel":{"id":"ch_grill","name":"grill-me","projectFolder":null,"starter":null}}'),
      ('2026-12-02T00:00:00Z', '{"type":"thread","thread":{"id":"th_home","kind":"home","agentId":"ag_ada"}}');
  `);
  old.close();
}

/** Every row of every table, as plain objects, for comparing a board before and after a reopen. */
function dumpOf(path: string): Record<string, unknown[]> {
  const db = new DatabaseSync(path);
  const tables = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all();
  const dump: Record<string, unknown[]> = {};
  for (const { name } of tables) dump[String(name)] = db.prepare(`select * from ${String(name)} order by rowid`).all().map((row) => ({ ...row }));
  db.close();
  return dump;
}

describe('a board from 1.1.1', () => {
  it('turns every Home thread into an Agent Thread that works in its Agent\'s old Project folder', () => {
    build111Board();
    const board = open();

    expect(board.getThread('th_home' as ThreadId)).toMatchObject({
      kind: 'agent', agentId: 'ag_ada', folder: 'D:\\projects\\doom', title: 'ada', channelId: 'ch_build', createdBy: { kind: 'owner' },
    });
    expect(board.getThread('th_bobhome' as ThreadId)).toMatchObject({ kind: 'agent', agentId: 'ag_bob', folder: 'D:\\projects\\bob' });
    expect(board.listThreads().filter((t) => t.kind === 'agent')).toHaveLength(2);
    board.close();
  });

  it('turns a Home thread with no Agent row, or no agent_id, into a Note with no folder', () => {
    build111Board();
    const old = new DatabaseSync(file);
    old.exec(`
      insert into threads (id, channel_id, title, labels, created_by, created_at, last_activity_at, kind, agent_id) values
        ('th_orphan', 'ch_build', 'orphan', '{}', '${owner}', '2026-12-05T00:00:00Z', '2026-12-05T00:00:00Z', 'home', 'ag_gone'),
        ('th_noagent', 'ch_build', 'noagent', '{}', '${owner}', '2026-12-05T00:00:01Z', '2026-12-05T00:00:01Z', 'home', null);`);
    old.close();
    const board = open();

    for (const id of ['th_orphan', 'th_noagent']) {
      const thread = board.getThread(id as ThreadId);
      expect(thread).toMatchObject({ kind: 'note' });
      expect(thread).not.toHaveProperty('folder');
      expect(thread).not.toHaveProperty('agentId');
    }
    expect(() => board.snapshot()).not.toThrow();
    expect(board.listThreads().filter((t) => t.kind === 'agent')).toHaveLength(2);
    board.close();
  });

  it('keeps each Agent whole, points it at its Thread and names every one janko', () => {
    build111Board();
    const board = open();

    expect(board.getAgent('ag_ada' as AgentId)).toEqual({
      id: 'ag_ada', name: 'janko', channelId: 'ch_build', threadId: 'th_home', model: 'opus', effort: 'xhigh', sessionId: 'sess-1',
      status: 'working', backgroundTasks: 2, startMessageId: null, startedOnTask: null, createdAt: '2026-12-02T00:00:00Z',
    });
    expect(board.getAgent('ag_bob' as AgentId)).toMatchObject({ name: 'janko', status: 'ended', threadId: 'th_bobhome', startedOnTask: 'th_task' });
    expect(board.listAgents().map((a) => a.name)).toEqual(['janko', 'janko']);
    board.close();
  });

  it('keeps a plain Thread as a Note, with its labels and Messages', () => {
    build111Board();
    const board = open();

    expect(board.getThread('th_plain' as ThreadId)).toMatchObject({ kind: 'note', title: 'A plain thread', labels: { kind: 'idea' } });
    expect(board.listMessages('th_plain' as ThreadId).map((m) => m.body.kind)).toEqual(['text', 'notice']);
    board.close();
  });

  it('keeps a Task, its Claim, its Assignee, its Dependencies and its note', () => {
    build111Board();
    const board = open();

    expect(board.getThread('th_task' as ThreadId)).toMatchObject({
      kind: 'task', task: { status: { state: 'claimed', claimedBy: 'ag_ada' }, assignee: 'ag_ada', dependsOn: [] },
    });
    expect(board.getThread('th_dep' as ThreadId)).toMatchObject({ kind: 'task', task: { status: { state: 'waiting' }, dependsOn: ['th_task'] } });
    expect(board.listMessages('th_task' as ThreadId).map((m) => m.body)).toEqual([
      { kind: 'text', markdown: 'Write it' },
      { kind: 'notice', text: 'ada claimed this Task.' },
    ]);
    // The Task still works: its holder can finish it and the Dependent becomes Ready.
    board.completeTask('th_task' as ThreadId, { kind: 'agent', agentId: 'ag_ada' as AgentId });
    expect(board.getThread('th_dep' as ThreadId)).toMatchObject({ task: { status: { state: 'ready' } } });
    board.close();
  });

  it('gives every Channel a folder name in creation order, without Starters or Project folders', () => {
    build111Board();
    const board = open();

    expect(board.listChannels()).toEqual([
      { id: 'ch_general', name: 'general', folderName: 'general', createdAt: '2026-12-01T00:00:00Z' },
      { id: 'ch_grill', name: 'grill-me', folderName: 'grill-me', createdAt: '2026-12-01T00:00:01Z' },
      { id: 'ch_build', name: 'build', folderName: 'build', createdAt: '2026-12-01T00:00:02Z' },
      // Same name without regard to case, so it counts up.
      { id: 'ch_clash', name: 'Grill Me', folderName: 'grill-me-2', createdAt: '2026-12-01T00:00:03Z' },
      // A reserved Windows name.
      { id: 'ch_odd', name: 'CON', folderName: 'con-folder', createdAt: '2026-12-01T00:00:04Z' },
    ]);
    const inspect = new DatabaseSync(file);
    const columns = (table: string) => inspect.prepare(`pragma table_info(${table})`).all().map((c) => c.name);
    expect(columns('channels')).toEqual(['id', 'name', 'folder_name', 'created_at']);
    expect(columns('agents')).not.toContain('project_folder');
    expect(columns('agents')).not.toContain('handed_off_from');
    expect(columns('agents')).toEqual(expect.arrayContaining(['thread_id', 'start_message_id']));
    expect(columns('threads')).toContain('folder');
    inspect.close();
    board.close();
  });

  it('renames the note body to notice and the janko author to app, in Messages and in who made a Thread', () => {
    build111Board();
    const board = open();

    expect(board.getMessage('m_note' as MessageId)).toMatchObject({ author: { kind: 'app' }, body: { kind: 'notice', text: 'Pressure Cooker says hi.' } });
    expect(board.getMessage('m_handoff' as MessageId)).toMatchObject({ author: { kind: 'app' }, body: { kind: 'notice' } });
    expect(board.getThread('th_appmade' as ThreadId)).toMatchObject({ createdBy: { kind: 'app' } });
    // Everything else about the Messages is as it was.
    expect(board.getMessage('m_home2' as MessageId)).toMatchObject({ author: { kind: 'agent', agentId: 'ag_ada' }, body: { kind: 'text', markdown: 'hello owner' } });
    expect(board.getMessage('m_tool' as MessageId)?.body).toMatchObject({ kind: 'tool', name: 'Read', output: null, parentToolUseId: null });
    const raw = new DatabaseSync(file);
    expect(raw.prepare("select count(*) as n from messages where author like '%janko%' or body like '%\"note\"%'").get()).toEqual({ n: 0 });
    raw.close();
    board.close();
  });

  it('keeps Deliveries, settings, the seeded flag and the event log as they were', () => {
    build111Board();
    const board = open();

    expect(board.listDeliveries('ag_ada' as AgentId).map((d) => [d.messageId, d.state])).toEqual([['m_home1', 'sent'], ['m_task', 'pending']]);
    expect(board.listDeliveries('ag_bob' as AgentId).map((d) => d.state)).toEqual(['dropped']);
    expect(board.getSettings()).toMatchObject({ loopLimit: 7, defaultModel: 'sonnet', rootFolder: testRootFolder });
    // The default Channel flag survived, so #general is not made twice.
    expect(board.seedDefaultChannels()).toEqual([]);
    // Old events keep their old JSON. Clients replay only events after their snapshot.
    expect(board.eventsSince(0)[1]?.event).toEqual({ type: 'thread', thread: { id: 'th_home', kind: 'home', agentId: 'ag_ada' } });
    board.close();
  });

  it('leaves the references in order, and the board works afterwards', () => {
    build111Board();
    const board = open();
    board.close();

    const raw = new DatabaseSync(file);
    expect(raw.prepare('pragma foreign_key_check').all()).toEqual([]);
    expect(raw.prepare('pragma foreign_keys').get()).toEqual({ foreign_keys: 1 });
    expect(raw.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' });
    // The schema is the fresh one, so every constraint is there.
    expect(String(raw.prepare("select sql from sqlite_master where name = 'threads'").get()?.sql)).toContain("'note', 'agent', 'task'");
    expect(raw.prepare("select name from sqlite_master where name = 'threads_by_channel'").all()).toHaveLength(1);
    raw.close();

    const again = open();
    const reply = again.postMessage({ threadId: 'th_home' as ThreadId, author: { kind: 'owner' }, body: { kind: 'text', markdown: 'still here' } });
    expect(again.listDeliveries('ag_ada' as AgentId).at(-1)).toEqual({ agentId: 'ag_ada', messageId: reply.id, state: 'pending' });
    const { thread } = again.createAgentThread({ channelId: 'ch_general' as ChannelId, markdown: '@janko new', folder: 'D:\\x', model: null, effort: null });
    expect(thread.kind).toBe('agent');
    again.close();
  });

  it('writes a copy of the old board first, with the old schema and data, and never writes it again', () => {
    build111Board();
    expect(fs.existsSync(backup())).toBe(false);
    open().close();

    expect(fs.existsSync(backup())).toBe(true);
    const copy = new DatabaseSync(backup(), { readOnly: true });
    expect(String(copy.prepare("select sql from sqlite_master where name = 'threads'").get()?.sql)).toContain("'home'");
    expect(copy.prepare("select kind from threads where id = 'th_home'").get()).toEqual({ kind: 'home' });
    expect(copy.prepare('select count(*) as n from channels').get()).toEqual({ n: 5 });
    copy.close();

    const before = fs.readFileSync(backup());
    open().close();
    open().close();
    expect(fs.readFileSync(backup()).equals(before)).toBe(true);
  });

  it('changes nothing when opened a second time', () => {
    build111Board();
    open().close();
    const afterFirst = dumpOf(file);

    open().close();

    expect(dumpOf(file)).toEqual(afterFirst);
  });

  it('migrates a board with no Channels, Threads or Agents at all, and does not name a folder for what is not there', () => {
    const old = new DatabaseSync(file);
    old.exec(schema111Sql);
    old.close();
    const board = open();
    expect(board.snapshot()).toMatchObject({ channels: [], threads: [], agents: [] });
    board.close();
    expect(fs.existsSync(backup())).toBe(true);
  });

  it('leaves the old board as it was when the migration cannot finish, and tries again at the next open', () => {
    build111Board();
    const broken = new DatabaseSync(file);
    broken.exec('pragma foreign_keys = off');
    // A Thread in a Channel that is not there, which the old schema's own foreign keys would have refused.
    broken.exec(`insert into threads (id, channel_id, title, labels, created_by, created_at, last_activity_at, kind)
                 values ('th_lost', 'ch_gone', 'lost', '{}', '${owner}', 'then', 'then', 'plain')`);
    broken.close();
    const before = dumpOf(file);

    expect(() => open()).toThrow(/broken references/);

    expect(dumpOf(file)).toEqual(before);
    expect(fs.existsSync(backup())).toBe(true);

    const fixed = new DatabaseSync(file);
    fixed.exec("delete from threads where id = 'th_lost'");
    fixed.close();
    const board = open();
    expect(board.getThread('th_home' as ThreadId)).toMatchObject({ kind: 'agent' });
    board.close();
  });
});

describe('a board from before effort and dropped Deliveries', () => {
  it('reads Agents with a null effort, and keeps and can drop its Deliveries', () => {
    const older = schema111Sql.replace('  effort text,\n', '').replace("'sent', 'dropped'", "'sent'");
    const old = new DatabaseSync(file);
    old.exec(older);
    old.exec(`insert into channels (id, name, created_at) values ('ch_1', 'build', 'then');
      insert into threads (id, channel_id, title, labels, created_by, created_at, last_activity_at, kind, agent_id)
        values ('th_1', 'ch_1', 'ada', '{}', '${owner}', 'then', 'then', 'home', 'ag_1');
      insert into agents (id, name, channel_id, home_thread_id, project_folder, model, status, created_at)
        values ('ag_1', 'ada', 'ch_1', 'th_1', 'C:\\code', 'sonnet', 'idle', 'then');
      insert into messages (id, thread_id, author, body, created_at)
        values ('m_1', 'th_1', '${owner}', '${text('hi')}', 'then');
      insert into deliveries (agent_id, message_id, state) values ('ag_1', 'm_1', 'pending');`);
    old.close();

    const board = open();
    const agentId = 'ag_1' as AgentId;
    expect(board.getAgent(agentId)).toMatchObject({ model: 'sonnet', effort: null, backgroundTasks: 0, name: 'janko' });
    expect(board.getThread('th_1' as ThreadId)).toMatchObject({ kind: 'agent', folder: 'C:\\code' });
    expect(board.listDeliveries(agentId).map((d) => d.state)).toEqual(['pending']);
    expect(board.dropDeliveries(agentId, board.pendingDeliveries(agentId).map((p) => p.message.id))).toBe(1);
    expect(board.listDeliveries(agentId).map((d) => d.state)).toEqual(['dropped']);
    board.close();

    const again = open();
    expect(again.listDeliveries(agentId).map((d) => d.state)).toEqual(['dropped']);
    again.close();
  });
});
