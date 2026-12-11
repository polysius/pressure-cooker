// The board core: every Channel, Thread, Message, Agent, Guest and setting, plus the one ordered event log.
// Every mutation runs in one transaction that also appends its events. Subscribers hear about them after commit.
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { settingsSchema } from './codec';
import { decideDelivery, deliveryTargetId } from './delivery';
import type {
  Agent,
  AgentId,
  AgentStatus,
  Author,
  BoardEvent,
  Channel,
  ChannelId,
  Delivery,
  Guest,
  GuestId,
  Labels,
  LoggedEvent,
  Message,
  MessageBody,
  MessageId,
  Seq,
  Settings,
  Starter,
  Thread,
  ThreadId,
} from './model';
import { defaultSettings } from './model';
import {
  agentFromRow,
  channelFromRow,
  deliveryFromRow,
  guestFromRow,
  loggedEventFromRow,
  loopCountFromRow,
  messageFromRow,
  threadFromRow,
} from './rows';
import { schemaSql } from './schema';

export type BoardErrorCode = 'not-found' | 'conflict' | 'invalid';

/** A request the Board refuses. The API maps the code to an HTTP status. */
export class BoardError extends Error {
  readonly code: BoardErrorCode;
  constructor(code: BoardErrorCode, message: string) {
    super(message);
    this.name = 'BoardError';
    this.code = code;
  }
}

export interface Snapshot {
  channels: Channel[];
  threads: Thread[];
  agents: Agent[];
  guests: Guest[];
  settings: Settings;
  /** Deliveries the loop guard holds, by Agent id. Only Agents with some held are listed. */
  heldDeliveries: Record<AgentId, number>;
  seq: Seq;
}

/** A pending Delivery together with the Message it hands over. */
export interface PendingDelivery {
  delivery: Delivery;
  message: Message;
}

export interface CreateAgentInput {
  name: string;
  channelId: ChannelId;
  projectFolder: string;
  model: string | null;
  handedOffFrom?: AgentId | undefined;
  startedOnTask?: ThreadId | undefined;
}

export interface CreateThreadInput {
  channelId: ChannelId;
  author: Author;
  markdown: string;
  title?: string | undefined;
  labels?: Labels | undefined;
}

export type EventListener = (event: LoggedEvent) => void;

const TITLE_LIMIT = 80;

function newId(prefix: 'ch' | 'th' | 'msg' | 'ag' | 'gu'): string {
  return `${prefix}_${randomBytes(8).toString('base64url')}`;
}

function defaultTitle(markdown: string): string {
  const firstLine = markdown.split('\n').find((line) => line.trim() !== '');
  return (firstLine ?? 'Untitled').trim().slice(0, TITLE_LIMIT);
}

function requireName(name: string, what: string): string {
  const trimmed = name.trim();
  if (trimmed === '') throw new BoardError('invalid', `${what} name must not be empty`);
  return trimmed;
}

export function openBoard(path: string): Board {
  const db = new DatabaseSync(path);
  if (path !== ':memory:') db.exec('pragma journal_mode = wal');
  db.exec('pragma foreign_keys = on');
  db.exec(schemaSql);
  return new Board(db);
}

export class Board {
  private readonly db: DatabaseSync;
  private readonly listeners = new Set<EventListener>();
  /** Events appended by the transaction in progress. They are announced only after it commits. */
  private uncommitted: LoggedEvent[] = [];

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  close(): void {
    this.db.close();
  }

  // ---- event log ----

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  eventsSince(seq: number): LoggedEvent[] {
    const rows = this.db.prepare('select seq, at, json from events where seq > ? order by seq').all(seq);
    return rows.map(loggedEventFromRow);
  }

  latestSeq(): Seq {
    const row = this.db.prepare('select coalesce(max(seq), 0) as seq from events').get();
    return Number(row?.seq ?? 0) as Seq;
  }

  /** Runs `work` in one transaction, then announces the events it appended. */
  private write<T>(work: () => T): T {
    this.db.exec('begin immediate');
    let result: T;
    try {
      result = work();
      this.db.exec('commit');
    } catch (error) {
      this.db.exec('rollback');
      this.uncommitted = [];
      throw error;
    }
    const events = this.uncommitted;
    this.uncommitted = [];
    for (const event of events) this.announce(event);
    return result;
  }

  private announce(event: LoggedEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        // One broken subscriber must not stop the others from hearing the event.
        console.error('Board subscriber failed', error);
      }
    }
  }

  private append(event: BoardEvent): void {
    const at = new Date().toISOString();
    const result = this.db.prepare('insert into events (at, json) values (?, ?)').run(at, JSON.stringify(event));
    this.uncommitted.push({ seq: Number(result.lastInsertRowid) as Seq, at, event });
  }

  // ---- reads ----

  snapshot(): Snapshot {
    return {
      channels: this.listChannels(),
      threads: this.listThreads(),
      agents: this.listAgents(),
      guests: this.listGuests(),
      settings: this.getSettings(),
      heldDeliveries: this.heldDeliveries(),
      seq: this.latestSeq(),
    };
  }

  getChannel(id: ChannelId): Channel | null {
    const row = this.db.prepare('select * from channels where id = ?').get(id);
    return row ? channelFromRow(row) : null;
  }

  listChannels(): Channel[] {
    return this.db.prepare('select * from channels order by rowid').all().map(channelFromRow);
  }

  getThread(id: ThreadId): Thread | null {
    const row = this.db.prepare('select * from threads where id = ?').get(id);
    if (!row) return null;
    const deps = this.db.prepare('select depends_on from task_dependencies where thread_id = ?').all(id);
    return threadFromRow(row, deps.map((dep) => dep.depends_on as ThreadId));
  }

  listThreads(channelId?: ChannelId): Thread[] {
    const rows = channelId
      ? this.db.prepare('select * from threads where channel_id = ? order by rowid').all(channelId)
      : this.db.prepare('select * from threads order by rowid').all();
    const dependsOn = this.dependenciesByThread();
    return rows.map((row) => threadFromRow(row, dependsOn.get(String(row.id)) ?? []));
  }

  private dependenciesByThread(): Map<string, ThreadId[]> {
    const byThread = new Map<string, ThreadId[]>();
    for (const row of this.db.prepare('select thread_id, depends_on from task_dependencies').all()) {
      const list = byThread.get(String(row.thread_id)) ?? [];
      list.push(String(row.depends_on) as ThreadId);
      byThread.set(String(row.thread_id), list);
    }
    return byThread;
  }

  getMessage(id: MessageId): Message | null {
    const row = this.db.prepare('select * from messages where id = ?').get(id);
    return row ? messageFromRow(row) : null;
  }

  listMessages(threadId: ThreadId): Message[] {
    return this.db.prepare('select * from messages where thread_id = ? order by n').all(threadId).map(messageFromRow);
  }

  getAgent(id: AgentId): Agent | null {
    const row = this.db.prepare('select * from agents where id = ?').get(id);
    return row ? agentFromRow(row) : null;
  }

  listAgents(): Agent[] {
    return this.db.prepare('select * from agents order by rowid').all().map(agentFromRow);
  }

  getGuest(id: GuestId): Guest | null {
    const row = this.db.prepare('select * from guests where id = ?').get(id);
    return row ? guestFromRow(row) : null;
  }

  listGuests(): Guest[] {
    return this.db.prepare('select * from guests order by rowid').all().map(guestFromRow);
  }

  getSettings(): Settings {
    const stored: Record<string, unknown> = {};
    for (const row of this.db.prepare('select key, value from settings').all()) {
      stored[String(row.key)] = JSON.parse(String(row.value));
    }
    return settingsSchema.parse({ ...defaultSettings, ...stored });
  }

  // ---- channels ----

  createChannel(input: { name: string; projectFolder?: string | null; starter?: Starter | null }): Channel {
    return this.write(() => {
      const name = this.requireFreeChannelName(input.name, null);
      const channel: Channel = {
        id: newId('ch') as ChannelId,
        name,
        projectFolder: input.projectFolder ?? null,
        starter: input.starter ?? null,
        createdAt: new Date().toISOString(),
      };
      this.db
        .prepare('insert into channels (id, name, project_folder, starter, created_at) values (?, ?, ?, ?, ?)')
        .run(
          channel.id,
          channel.name,
          channel.projectFolder,
          channel.starter && JSON.stringify(channel.starter),
          channel.createdAt,
        );
      this.append({ type: 'channel', channel });
      return channel;
    });
  }

  updateChannel(
    id: ChannelId,
    patch: { name?: string | undefined; projectFolder?: string | null | undefined; starter?: Starter | null | undefined },
  ): Channel {
    return this.write(() => {
      const current = this.requireChannel(id);
      const channel: Channel = {
        ...current,
        name: patch.name === undefined ? current.name : this.requireFreeChannelName(patch.name, id),
        projectFolder: patch.projectFolder === undefined ? current.projectFolder : patch.projectFolder,
        starter: patch.starter === undefined ? current.starter : patch.starter,
      };
      this.db
        .prepare('update channels set name = ?, project_folder = ?, starter = ? where id = ?')
        .run(channel.name, channel.projectFolder, channel.starter && JSON.stringify(channel.starter), id);
      this.append({ type: 'channel', channel });
      return channel;
    });
  }

  private requireChannel(id: ChannelId): Channel {
    const channel = this.getChannel(id);
    if (!channel) throw new BoardError('not-found', `No channel ${id}`);
    return channel;
  }

  private requireFreeChannelName(name: string, ownId: ChannelId | null): string {
    const trimmed = requireName(name, 'Channel');
    const taken = this.db.prepare('select id from channels where name = ?').get(trimmed);
    if (taken && taken.id !== ownId) throw new BoardError('conflict', `A channel named ${trimmed} already exists`);
    return trimmed;
  }

  // ---- threads and messages ----

  createThread(input: CreateThreadInput): Thread {
    return this.write(() => {
      this.requireChannel(input.channelId);
      const now = new Date().toISOString();
      const thread = this.insertThread({
        channelId: input.channelId,
        title: input.title?.trim() || defaultTitle(input.markdown),
        labels: input.labels ?? {},
        createdBy: input.author,
        kind: 'plain',
        agentId: null,
        now,
      });
      this.insertMessage(thread, input.author, { kind: 'text', markdown: input.markdown });
      return thread;
    });
  }

  postMessage(input: { threadId: ThreadId; author: Author; body: MessageBody }): Message {
    return this.write(() => {
      const thread = this.requireThread(input.threadId);
      const message = this.insertMessage(thread, input.author, input.body);
      this.db.prepare('update threads set last_activity_at = ? where id = ?').run(message.createdAt, thread.id);
      this.append({ type: 'thread', thread: this.requireThread(thread.id) });
      return message;
    });
  }

  /** A tool call's output arrives after the call was posted. */
  updateToolCall(input: { messageId: MessageId; output: string; isError: boolean }): Message {
    return this.write(() => {
      const current = this.getMessage(input.messageId);
      if (!current) throw new BoardError('not-found', `No message ${input.messageId}`);
      if (current.body.kind !== 'tool') throw new BoardError('invalid', `Message ${current.id} is not a tool call`);
      const message: Message = { ...current, body: { ...current.body, output: input.output, isError: input.isError } };
      this.db.prepare('update messages set body = ? where id = ?').run(JSON.stringify(message.body), message.id);
      this.append({ type: 'message', message });
      return message;
    });
  }

  /** Tool Messages whose output has not come, oldest first. After a restart, none of them can still be running. */
  listOpenToolCalls(): Message[] {
    return this.db
      .prepare("select * from messages where json_extract(body, '$.kind') = 'tool' and json_extract(body, '$.output') is null order by n")
      .all()
      .map(messageFromRow);
  }

  /** `null` removes a key; any other value sets it. Keys not in the patch stay. */
  setLabels(threadId: ThreadId, patch: Record<string, string | null>): Thread {
    return this.write(() => {
      const thread = this.requireThread(threadId);
      const labels: Record<string, string> = { ...thread.labels };
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete labels[key];
        else labels[key] = value;
      }
      this.db.prepare('update threads set labels = ? where id = ?').run(JSON.stringify(labels), threadId);
      const updated = this.requireThread(threadId);
      this.append({ type: 'thread', thread: updated });
      return updated;
    });
  }

  private requireThread(id: ThreadId): Thread {
    const thread = this.getThread(id);
    if (!thread) throw new BoardError('not-found', `No thread ${id}`);
    return thread;
  }

  private insertThread(input: {
    channelId: ChannelId;
    title: string;
    labels: Labels;
    createdBy: Author;
    kind: 'plain' | 'home';
    agentId: AgentId | null;
    now: string;
  }): Thread {
    const id = newId('th') as ThreadId;
    this.db
      .prepare(
        `insert into threads (id, channel_id, title, labels, created_by, created_at, last_activity_at, kind, agent_id)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.channelId,
        input.title,
        JSON.stringify(input.labels),
        JSON.stringify(input.createdBy),
        input.now,
        input.now,
        input.kind,
        input.agentId,
      );
    const thread = this.requireThread(id);
    this.append({ type: 'thread', thread });
    return thread;
  }

  /** Inserts the Message, announces it, and records the Delivery it causes, if any. */
  private insertMessage(thread: Thread, author: Author, body: MessageBody): Message {
    this.requireAuthorExists(author);
    const message: Message = {
      id: newId('msg') as MessageId,
      threadId: thread.id,
      author,
      body,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare('insert into messages (id, thread_id, author, body, created_at) values (?, ?, ?, ?, ?)')
      .run(message.id, thread.id, JSON.stringify(author), JSON.stringify(body), message.createdAt);
    this.append({ type: 'message', message });
    this.recordDelivery(thread, message);
    return message;
  }

  private requireAuthorExists(author: Author): void {
    if (author.kind === 'agent' && !this.getAgent(author.agentId)) {
      throw new BoardError('not-found', `No agent ${author.agentId}`);
    }
    if (author.kind === 'guest' && !this.getGuest(author.guestId)) {
      throw new BoardError('not-found', `No guest ${author.guestId}`);
    }
  }

  // ---- agents (the board side; processes belong to the Agent engine) ----

  createAgent(input: CreateAgentInput): Agent {
    return this.write(() => {
      this.requireChannel(input.channelId);
      const name = requireName(input.name, 'Agent');
      const now = new Date().toISOString();
      const id = newId('ag') as AgentId;
      const home = this.insertThread({
        channelId: input.channelId,
        title: name,
        labels: {},
        createdBy: { kind: 'owner' },
        kind: 'home',
        agentId: id,
        now,
      });
      this.db
        .prepare(
          `insert into agents (id, name, channel_id, home_thread_id, project_folder, model, status,
                               handed_off_from, started_on_task, created_at)
           values (?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?)`,
        )
        .run(
          id,
          name,
          input.channelId,
          home.id,
          input.projectFolder,
          input.model,
          input.handedOffFrom ?? null,
          input.startedOnTask ?? null,
          now,
        );
      const agent = this.requireAgent(id);
      this.append({ type: 'agent', agent });
      if (agent.handedOffFrom) this.noteHandOff(home, agent.handedOffFrom);
      return agent;
    });
  }

  private noteHandOff(home: Thread, from: AgentId): void {
    const source = this.getAgent(from);
    const text = `Handed off from ${source ? source.name : from}.`;
    this.insertMessage(home, { kind: 'janko' }, { kind: 'note', text });
  }

  setAgentStatus(id: AgentId, status: AgentStatus): Agent {
    return this.updateAgent(id, 'status', status);
  }

  setAgentSession(id: AgentId, sessionId: string | null): Agent {
    return this.updateAgent(id, 'session_id', sessionId);
  }

  setAgentModel(id: AgentId, model: string | null): Agent {
    return this.updateAgent(id, 'model', model);
  }

  private updateAgent(id: AgentId, column: 'status' | 'session_id' | 'model', value: string | null): Agent {
    return this.write(() => {
      this.requireAgent(id);
      // `column` is one of three literals above, never caller input.
      this.db.prepare(`update agents set ${column} = ? where id = ?`).run(value, id);
      const agent = this.requireAgent(id);
      this.append({ type: 'agent', agent });
      return agent;
    });
  }

  private requireAgent(id: AgentId): Agent {
    const agent = this.getAgent(id);
    if (!agent) throw new BoardError('not-found', `No agent ${id}`);
    return agent;
  }

  // ---- guests and settings ----

  /** Registering the same name again returns the existing Guest. */
  registerGuest(name: string): Guest {
    return this.write(() => {
      const trimmed = requireName(name, 'Guest');
      const existing = this.db.prepare('select * from guests where name = ?').get(trimmed);
      if (existing) return guestFromRow(existing);
      const guest: Guest = { id: newId('gu') as GuestId, name: trimmed, createdAt: new Date().toISOString() };
      this.db
        .prepare('insert into guests (id, name, created_at) values (?, ?, ?)')
        .run(guest.id, guest.name, guest.createdAt);
      this.append({ type: 'guest', guest });
      return guest;
    });
  }

  updateSettings(patch: Partial<Settings>): Settings {
    return this.write(() => {
      const settings = settingsSchema.parse({ ...this.getSettings(), ...patch });
      const upsert = this.db.prepare(
        'insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value',
      );
      for (const [key, value] of Object.entries(settings)) upsert.run(key, JSON.stringify(value));
      this.append({ type: 'settings', settings });
      return settings;
    });
  }

  // ---- deliveries ----

  /** Pending Deliveries to an Agent, oldest first, each with its Message. */
  pendingDeliveries(agentId: AgentId): PendingDelivery[] {
    const rows = this.db
      .prepare("select * from deliveries where agent_id = ? and state = 'pending' order by id")
      .all(agentId);
    return rows.map((row) => {
      const delivery = deliveryFromRow(row);
      const message = this.getMessage(delivery.messageId);
      if (!message) throw new Error(`Delivery points at missing message ${delivery.messageId}`);
      return { delivery, message };
    });
  }

  /** Every Delivery to an Agent in any state, oldest first. */
  listDeliveries(agentId: AgentId): Delivery[] {
    return this.db.prepare('select * from deliveries where agent_id = ? order by id').all(agentId).map(deliveryFromRow);
  }

  markDeliveriesSent(agentId: AgentId, messageIds: readonly MessageId[]): void {
    this.write(() => {
      const mark = this.db.prepare("update deliveries set state = 'sent' where agent_id = ? and message_id = ? and state = 'pending'");
      for (const messageId of messageIds) mark.run(agentId, messageId);
    });
  }

  private recordDelivery(thread: Thread, message: Message): void {
    const targetId = deliveryTargetId(thread);
    const target = targetId === null ? null : this.getAgent(targetId);
    if (!target) return;

    const decision = decideDelivery({
      thread,
      target,
      author: message.author,
      body: message.body,
      loopCount: this.loopCount(target.id),
      loopLimit: this.getSettings().loopLimit,
    });
    if (!decision.deliver) return;

    if (decision.fromOwner) this.resetLoopGuard(target.id);
    else if (decision.state === 'pending') this.bumpLoopCount(target.id);

    this.db
      .prepare('insert into deliveries (agent_id, message_id, state) values (?, ?, ?)')
      .run(target.id, message.id, decision.state);

    if (decision.state === 'held') {
      this.append({ type: 'loop-guard', agentId: target.id, heldCount: this.heldCount(target.id) });
    }
  }

  private loopCount(agentId: AgentId): number {
    const row = this.db.prepare('select loop_count from agents where id = ?').get(agentId);
    return row ? loopCountFromRow(row) : 0;
  }

  private bumpLoopCount(agentId: AgentId): void {
    this.db.prepare('update agents set loop_count = loop_count + 1 where id = ?').run(agentId);
  }

  /** The Owner spoke: the count restarts and held Deliveries go ahead of the Owner's own Message. */
  private resetLoopGuard(agentId: AgentId): void {
    const wasHeld = this.heldCount(agentId) > 0;
    this.db.prepare('update agents set loop_count = 0 where id = ?').run(agentId);
    this.db.prepare("update deliveries set state = 'pending' where agent_id = ? and state = 'held'").run(agentId);
    // Tell the Owner's screen that the warning is over.
    if (wasHeld) this.append({ type: 'loop-guard', agentId, heldCount: 0 });
  }

  private heldDeliveries(): Record<AgentId, number> {
    const rows = this.db
      .prepare("select agent_id, count(*) as n from deliveries where state = 'held' group by agent_id")
      .all();
    return Object.fromEntries(rows.map((row) => [String(row.agent_id), Number(row.n)]));
  }

  private heldCount(agentId: AgentId): number {
    const row = this.db
      .prepare("select count(*) as n from deliveries where agent_id = ? and state = 'held'")
      .get(agentId);
    return Number(row?.n ?? 0);
  }
}
