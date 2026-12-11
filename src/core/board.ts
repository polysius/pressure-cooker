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
  Effort,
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
  TaskState,
  TaskStatus,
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
  taskStatusColumns,
  threadFromRow,
} from './rows';
import { addedColumns, deliveriesTable, schemaSql } from './schema';
import { decide, noteFor, type TaskCommand } from './tasks';

export type BoardErrorCode = 'not-found' | 'conflict' | 'invalid' | 'forbidden';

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
  effort: Effort | null;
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

/** What a new Task carries besides its Channel and author. */
export interface NewTask {
  title: string;
  markdown: string;
  labels?: Labels | undefined;
  /** Ids of existing Task threads. */
  dependsOn?: readonly ThreadId[] | undefined;
  assignee?: AgentId | null | undefined;
}

export interface CreateTaskInput extends NewTask {
  channelId: ChannelId;
  author: Author;
}

/** One Task of a batch. `dependsOn` names other keys of the batch, or ids of existing Task threads. */
export interface BatchTask extends Omit<NewTask, 'dependsOn'> {
  key: string;
  dependsOn?: readonly string[] | undefined;
}

export interface CreateTasksInput {
  channelId: ChannelId;
  author: Author;
  tasks: readonly BatchTask[];
}

export interface TaskFilter {
  channelId?: ChannelId | undefined;
  state?: TaskState | undefined;
  /** A Task matches when it has every one of these Labels. */
  labels?: Labels | undefined;
}

export type TaskThread = Extract<Thread, { kind: 'task' }>;

/** How a new thread row is stored. A Task also starts with its state, Assignee and Dependencies. */
type NewThreadKind =
  | { kind: 'plain' }
  | { kind: 'home'; agentId: AgentId }
  | { kind: 'task'; status: TaskStatus; assignee: AgentId | null; dependsOn: readonly ThreadId[] };

export type EventListener = (event: LoggedEvent) => void;

const TITLE_LIMIT = 80;

const DEFAULT_CHANNELS_SEEDED = 'default_channels_seeded';

/** The Channels of the Owner's workflow: grill an idea into docs, then Hand off to build it. */
const defaultChannels: readonly { name: string; starter: Starter | null }[] = [
  { name: 'general', starter: null },
  { name: 'grill-me', starter: { command: '/grill-with-docs', model: null, effort: null } },
  { name: 'build', starter: { command: '/pstack:poteto-mode', model: null, effort: null } },
];

function newId(prefix: 'ch' | 'th' | 'msg' | 'ag' | 'gu'): string {
  return `${prefix}_${randomBytes(8).toString('base64url')}`;
}

function defaultTitle(markdown: string): string {
  const firstLine = markdown.split('\n').find((line) => line.trim() !== '');
  return (firstLine ?? 'Untitled').trim().slice(0, TITLE_LIMIT);
}

function hasLabels(labels: Labels, wanted: Labels | undefined): boolean {
  return Object.entries(wanted ?? {}).every(([key, value]) => labels[key] === value);
}

/** Puts each Task of a batch after the batch Tasks it depends on, otherwise in the order given. Refuses cycles. */
function orderByDependencies(tasks: readonly BatchTask[]): BatchTask[] {
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  const ordered: BatchTask[] = [];
  const done = new Set<string>();
  const path: string[] = [];

  const visit = (task: BatchTask): void => {
    if (done.has(task.key)) return;
    const loopStart = path.indexOf(task.key);
    if (loopStart >= 0) {
      throw new BoardError('invalid', `Dependencies form a cycle: ${[...path.slice(loopStart), task.key].join(' -> ')}`);
    }
    path.push(task.key);
    for (const ref of task.dependsOn ?? []) {
      const dependency = byKey.get(ref);
      if (dependency) visit(dependency);
    }
    path.pop();
    done.add(task.key);
    ordered.push(task);
  };

  tasks.forEach(visit);
  return ordered;
}

function requireName(name: string, what: string): string {
  const trimmed = name.trim();
  if (trimmed === '') throw new BoardError('invalid', `${what} name must not be empty`);
  return trimmed;
}

function addMissingColumns(db: DatabaseSync): void {
  for (const { table, column, type } of addedColumns) {
    const present = db.prepare(`pragma table_info(${table})`).all().some((info) => info.name === column);
    // The names come from `addedColumns`, never from input.
    if (!present) db.exec(`alter table ${table} add column ${column} ${type}`);
  }
}

/** A database from before `dropped` has a check constraint that refuses it, and SQLite cannot change a constraint in place. */
function allowDroppedDeliveries(db: DatabaseSync): void {
  const table = db.prepare("select sql from sqlite_master where type = 'table' and name = 'deliveries'").get();
  if (typeof table?.sql !== 'string' || table.sql.includes("'dropped'")) return;
  // One transaction, so a failure leaves the old table as it was and the next open tries again.
  db.exec('begin');
  try {
    db.exec(`
      alter table deliveries rename to deliveries_old;
      ${deliveriesTable('')}
      insert into deliveries (id, agent_id, message_id, state) select id, agent_id, message_id, state from deliveries_old;
      drop table deliveries_old;
      create index if not exists deliveries_by_agent on deliveries(agent_id, state, id);
    `);
    db.exec('commit');
  } catch (error) {
    db.exec('rollback');
    throw error;
  }
}

export function openBoard(path: string): Board {
  const db = new DatabaseSync(path);
  if (path !== ':memory:') db.exec('pragma journal_mode = wal');
  db.exec('pragma foreign_keys = on');
  db.exec(schemaSql);
  addMissingColumns(db);
  allowDroppedDeliveries(db);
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
    const deps = this.db.prepare('select depends_on from task_dependencies where thread_id = ? order by rowid').all(id);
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
    for (const row of this.db.prepare('select thread_id, depends_on from task_dependencies order by rowid').all()) {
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
    return this.write(() => this.insertChannel(input));
  }

  private insertChannel(input: { name: string; projectFolder?: string | null; starter?: Starter | null }): Channel {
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
      .run(channel.id, channel.name, channel.projectFolder, channel.starter && JSON.stringify(channel.starter), channel.createdAt);
    this.append({ type: 'channel', channel });
    return channel;
  }

  /**
   * Creates the default Channels the first time it runs on this Board, and does nothing after that.
   * The flag lives in the Board, so renaming or editing a default Channel never brings it back.
   * A Channel whose name is already taken is skipped. Returns the Channels it created.
   */
  seedDefaultChannels(): Channel[] {
    return this.write(() => {
      if (this.db.prepare('select 1 from meta where key = ?').get(DEFAULT_CHANNELS_SEEDED)) return [];
      const created: Channel[] = [];
      for (const spec of defaultChannels) {
        const taken = this.db.prepare('select 1 from channels where name = ?').get(spec.name);
        if (!taken) created.push(this.insertChannel(spec));
      }
      this.db.prepare('insert into meta (key, value) values (?, ?)').run(DEFAULT_CHANNELS_SEEDED, 'true');
      return created;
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
        type: { kind: 'plain' },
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
    type: NewThreadKind;
    now: string;
  }): Thread {
    const id = newId('th') as ThreadId;
    const { type } = input;
    const status = type.kind === 'task' ? taskStatusColumns(type.status) : null;
    this.db
      .prepare(
        `insert into threads (id, channel_id, title, labels, created_by, created_at, last_activity_at, kind, agent_id,
                              task_state, claimed_by, blocked_reason, failed_reason, assignee)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.channelId,
        input.title,
        JSON.stringify(input.labels),
        JSON.stringify(input.createdBy),
        input.now,
        input.now,
        type.kind,
        type.kind === 'home' ? type.agentId : null,
        status?.taskState ?? null,
        status?.claimedBy ?? null,
        status?.blockedReason ?? null,
        status?.failedReason ?? null,
        type.kind === 'task' ? type.assignee : null,
      );
    if (type.kind === 'task') {
      const addDependency = this.db.prepare('insert into task_dependencies (thread_id, depends_on) values (?, ?)');
      for (const dependency of type.dependsOn) addDependency.run(id, dependency);
    }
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

  // ---- tasks ----
  // Public methods open the transaction. The private helpers below do not, so they compose inside one.

  listTasks(filter: TaskFilter = {}): TaskThread[] {
    return this.listThreads(filter.channelId)
      .filter((thread): thread is TaskThread => thread.kind === 'task')
      .filter((thread) => filter.state === undefined || thread.task.status.state === filter.state)
      .filter((thread) => hasLabels(thread.labels, filter.labels));
  }

  createTask(input: CreateTaskInput): TaskThread {
    return this.write(() => this.insertTask(input));
  }

  /** Creates the Tasks in dependency order, so the oldest Ready one is the first the batch can start with. */
  createTasks(input: CreateTasksInput): TaskThread[] {
    return this.write(() => {
      const { tasks } = input;
      if (tasks.length === 0) throw new BoardError('invalid', 'Give at least one Task.');
      const keys = new Set<string>();
      for (const { key } of tasks) {
        if (key.trim() === '') throw new BoardError('invalid', 'Every Task in a batch needs a key.');
        if (keys.has(key)) throw new BoardError('invalid', `The key "${key}" is used twice in this batch.`);
        keys.add(key);
      }

      const created = new Map<string, ThreadId>();
      for (const task of orderByDependencies(tasks)) {
        // A ref that is a key of the batch means that Task. Anything else must be an existing Task id.
        const dependsOn = (task.dependsOn ?? []).map((ref) => created.get(ref) ?? (ref as ThreadId));
        created.set(task.key, this.insertTask({ ...task, dependsOn, channelId: input.channelId, author: input.author }).id);
      }
      return tasks.map((task) => this.requireTask(created.get(task.key) as ThreadId));
    });
  }

  /** Turns a plain Thread into a Task. A Home thread is never a Task. */
  convertToTask(
    threadId: ThreadId,
    actor: Author,
    options: { dependsOn?: readonly ThreadId[] | undefined; assignee?: AgentId | null | undefined } = {},
  ): TaskThread {
    return this.write(() => {
      this.requireMayCreateTasks(actor);
      const thread = this.requireThread(threadId);
      if (thread.kind === 'home') throw new BoardError('invalid', "A Home thread is never a Task.");
      if (thread.kind === 'task') throw new BoardError('conflict', 'This Thread is already a Task.');

      const dependsOn = this.requireDependencies(options.dependsOn ?? []);
      const assignee = this.requireAssignee(options.assignee ?? null);
      this.db.prepare("update threads set kind = 'task', assignee = ? where id = ?").run(assignee, threadId);
      const addDependency = this.db.prepare('insert into task_dependencies (thread_id, depends_on) values (?, ?)');
      for (const dependency of dependsOn) addDependency.run(threadId, dependency);
      this.saveTaskStatus(threadId, this.initialStatus(dependsOn));
      return this.recordTaskChange(threadId, `${this.authorName(actor)} made this Thread a Task.`);
    });
  }

  claimTask(threadId: ThreadId, actor: Author): TaskThread {
    return this.runCommand(threadId, actor, { action: 'claim' });
  }

  /** Claims the oldest Ready Task that has all the given Labels and that this Agent may claim, or returns null. */
  claimNextReady(agentId: AgentId, options: { labels?: Labels | undefined } = {}): TaskThread | null {
    return this.write(() => {
      const agent = this.requireAgent(agentId);
      if (agent.status === 'ended') throw new BoardError('forbidden', `${agent.name} is Ended and cannot Claim Tasks.`);
      const next = this.listTasks({ state: 'ready', labels: options.labels }).find(
        ({ task }) => task.assignee === null || task.assignee === agentId,
      );
      return next ? this.applyCommand(next.id, { action: 'claim' }, { kind: 'agent', agentId }) : null;
    });
  }

  completeTask(threadId: ThreadId, actor: Author): TaskThread {
    return this.runCommand(threadId, actor, { action: 'complete' });
  }

  failTask(threadId: ThreadId, actor: Author, reason: string | null = null): TaskThread {
    return this.runCommand(threadId, actor, { action: 'fail', reason: reason?.trim() || null });
  }

  /** The reason is what the Owner reads to know what the Agent needs, so it is required. */
  blockTask(threadId: ThreadId, actor: Author, reason: string): TaskThread {
    const trimmed = reason.trim();
    if (trimmed === '') throw new BoardError('invalid', 'Say what you are blocked on, so the Owner knows what to do.');
    return this.runCommand(threadId, actor, { action: 'block', reason: trimmed });
  }

  releaseTask(threadId: ThreadId, actor: Author): TaskThread {
    return this.runCommand(threadId, actor, { action: 'release' });
  }

  unblockTask(threadId: ThreadId, actor: Author): TaskThread {
    return this.runCommand(threadId, actor, { action: 'unblock' });
  }

  cancelTask(threadId: ThreadId, actor: Author): TaskThread {
    return this.runCommand(threadId, actor, { action: 'cancel' });
  }

  reopenTask(threadId: ThreadId, actor: Author): TaskThread {
    return this.runCommand(threadId, actor, { action: 'reopen' });
  }

  /** Changes only who may claim next. A current Claim stays. */
  setAssignee(threadId: ThreadId, actor: Author, assignee: AgentId | null): TaskThread {
    return this.runCommand(threadId, actor, { action: 'assign', assignee });
  }

  private runCommand(threadId: ThreadId, actor: Author, command: TaskCommand): TaskThread {
    return this.write(() => this.applyCommand(threadId, command, actor));
  }

  /** Asks the transition table, stores its answer, posts the note and wakes Dependents. Runs inside a transaction. */
  private applyCommand(threadId: ThreadId, command: TaskCommand, actor: Author): TaskThread {
    const thread = this.requireTask(threadId);
    const decision = decide(command, thread.task.status, actor, {
      allDependenciesCompleted: this.allCompleted(thread.task.dependsOn),
      assignee: thread.task.assignee,
      agentName: (id) => this.agentName(id),
      isEnded: (id) => this.getAgent(id)?.status === 'ended',
    });
    if (!decision.ok) throw new BoardError(decision.code, decision.message);

    if (command.action === 'assign') {
      if (command.assignee !== null) this.requireClaimableAssignee(command.assignee);
      this.db.prepare('update threads set assignee = ? where id = ?').run(command.assignee, threadId);
    }
    this.saveTaskStatus(threadId, decision.status);

    const { status } = thread.task;
    const note = noteFor(command, {
      who: this.authorName(actor),
      byJanko: actor.kind === 'janko',
      holder: status.state === 'claimed' || status.state === 'blocked' ? this.agentName(status.claimedBy) : null,
      assignee: command.action === 'assign' && command.assignee !== null ? this.agentName(command.assignee) : null,
    });
    const updated = this.recordTaskChange(threadId, note);
    if (decision.status.state === 'completed') this.promoteDependents(threadId);
    return updated;
  }

  /** A Waiting Task whose Dependencies are now all Completed becomes Ready. */
  private promoteDependents(completedId: ThreadId): void {
    const waiting = this.db
      .prepare(
        `select t.id from task_dependencies d join threads t on t.id = d.thread_id
         where d.depends_on = ? and t.task_state = 'waiting' order by t.rowid`,
      )
      .all(completedId);
    for (const row of waiting) {
      const id = row.id as ThreadId;
      if (!this.allCompleted(this.requireTask(id).task.dependsOn)) continue;
      this.saveTaskStatus(id, { state: 'ready' });
      this.recordTaskChange(id, 'Every Dependency is Completed, so this Task is Ready.');
    }
  }

  private saveTaskStatus(threadId: ThreadId, status: TaskStatus): void {
    const columns = taskStatusColumns(status);
    this.db
      .prepare('update threads set task_state = ?, claimed_by = ?, blocked_reason = ?, failed_reason = ? where id = ?')
      .run(columns.taskState, columns.claimedBy, columns.blockedReason, columns.failedReason, threadId);
  }

  /** Posts Janko's note in the Task thread, then announces the changed thread so a client sees state and note together. */
  private recordTaskChange(threadId: ThreadId, text: string): TaskThread {
    const note = this.insertMessage(this.requireTask(threadId), { kind: 'janko' }, { kind: 'note', text });
    this.db.prepare('update threads set last_activity_at = ? where id = ?').run(note.createdAt, threadId);
    const updated = this.requireTask(threadId);
    this.append({ type: 'thread', thread: updated });
    return updated;
  }

  private insertTask(input: CreateTaskInput): TaskThread {
    this.requireChannel(input.channelId);
    this.requireMayCreateTasks(input.author);
    const title = input.title.trim();
    if (title === '') throw new BoardError('invalid', 'A Task needs a title.');
    const dependsOn = this.requireDependencies(input.dependsOn ?? []);
    const assignee = this.requireAssignee(input.assignee ?? null);

    const thread = this.insertThread({
      channelId: input.channelId,
      title,
      labels: input.labels ?? {},
      createdBy: input.author,
      type: { kind: 'task', status: this.initialStatus(dependsOn), assignee, dependsOn },
      now: new Date().toISOString(),
    });
    this.insertMessage(thread, input.author, { kind: 'text', markdown: input.markdown });
    return this.requireTask(thread.id);
  }

  /** Only the Owner and Agents make Tasks. A Guest is outside Janko's control. */
  private requireMayCreateTasks(author: Author): void {
    if (author.kind === 'guest' || author.kind === 'janko') {
      throw new BoardError('forbidden', `${author.kind === 'guest' ? 'A Guest' : 'Janko'} cannot create Tasks.`);
    }
  }

  /** Dependencies must be existing Task threads. The Board refuses unknown ids, plain Threads and Home threads. */
  private requireDependencies(ids: readonly string[]): ThreadId[] {
    return [...new Set(ids)].map((id) => {
      const thread = this.getThread(id as ThreadId);
      if (!thread) {
        throw new BoardError('invalid', `Unknown Dependency "${id}". Use another Task's key from this batch, or the id of an existing Task.`);
      }
      if (thread.kind === 'home') throw new BoardError('invalid', `Dependency ${id} is a Home thread, and a Home thread is never a Task.`);
      if (thread.kind !== 'task') throw new BoardError('invalid', `Dependency ${id} is a Thread, not a Task.`);
      return thread.id;
    });
  }

  private requireAssignee(assignee: AgentId | null): AgentId | null {
    if (assignee !== null) this.requireClaimableAssignee(assignee);
    return assignee;
  }

  /** Only the assignee may Claim, so an Ended assignee would leave the Task Ready with no one able to take it. */
  private requireClaimableAssignee(id: AgentId): void {
    const agent = this.requireAgent(id);
    if (agent.status === 'ended') {
      throw new BoardError('conflict', `${agent.name} is Ended and cannot Claim Tasks. Pick another Agent, or leave the Task open to anyone.`);
    }
  }

  private initialStatus(dependsOn: readonly ThreadId[]): TaskStatus {
    return this.allCompleted(dependsOn) ? { state: 'ready' } : { state: 'waiting' };
  }

  private allCompleted(ids: readonly ThreadId[]): boolean {
    if (ids.length === 0) return true;
    const marks = ids.map(() => '?').join(', ');
    const row = this.db
      .prepare(`select count(*) as n from threads where task_state = 'completed' and id in (${marks})`)
      .get(...ids);
    return Number(row?.n ?? 0) === ids.length;
  }

  private requireTask(id: ThreadId): TaskThread {
    const thread = this.requireThread(id);
    if (thread.kind !== 'task') throw new BoardError('invalid', `Thread ${id} is not a Task.`);
    return thread;
  }

  private agentName(id: AgentId): string {
    return this.getAgent(id)?.name ?? id;
  }

  private authorName(author: Author): string {
    switch (author.kind) {
      case 'owner':
        return 'The Owner';
      case 'janko':
        return 'Janko';
      case 'agent':
        return this.agentName(author.agentId);
      case 'guest':
        return this.getGuest(author.guestId)?.name ?? author.guestId;
    }
  }

  // ---- agents (the board side; processes belong to the Agent engine) ----

  createAgent(input: CreateAgentInput): Agent {
    return this.write(() => {
      this.requireChannel(input.channelId);
      if (input.handedOffFrom) this.requireAgent(input.handedOffFrom);
      const name = requireName(input.name, 'Agent');
      const now = new Date().toISOString();
      const id = newId('ag') as AgentId;
      const home = this.insertThread({
        channelId: input.channelId,
        title: name,
        labels: {},
        createdBy: { kind: 'owner' },
        type: { kind: 'home', agentId: id },
        now,
      });
      this.db
        .prepare(
          `insert into agents (id, name, channel_id, home_thread_id, project_folder, model, effort, status,
                               handed_off_from, started_on_task, created_at)
           values (?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?)`,
        )
        .run(
          id,
          name,
          input.channelId,
          home.id,
          input.projectFolder,
          input.model,
          input.effort,
          input.handedOffFrom ?? null,
          input.startedOnTask ?? null,
          now,
        );
      const agent = this.requireAgent(id);
      this.append({ type: 'agent', agent });
      if (agent.handedOffFrom) this.noteHandOff(home, agent.handedOffFrom);
      // The Claim is part of the same transaction, so a Task that cannot be claimed leaves no Agent behind.
      if (agent.startedOnTask) this.applyCommand(agent.startedOnTask, { action: 'claim' }, { kind: 'agent', agentId: id });
      return agent;
    });
  }

  private noteHandOff(home: Thread, from: AgentId): void {
    const source = this.requireAgent(from);
    const channel = this.getChannel(source.channelId);
    const where = channel ? ` in #${channel.name.replace(/^#+/, '')}` : '';
    const text = `Handed off from ${source.name}${where}.`;
    this.insertMessage(home, { kind: 'janko' }, { kind: 'note', text });
  }

  setAgentStatus(id: AgentId, status: AgentStatus): Agent {
    return this.updateAgent(id, 'status', status);
  }

  setAgentSession(id: AgentId, sessionId: string | null): Agent {
    return this.updateAgent(id, 'session_id', sessionId);
  }

  /** Records how many background subagents the Agent's process runs. Announces it only when the count changes. */
  setAgentBackgroundTasks(id: AgentId, count: number): Agent {
    return this.write(() => {
      const agent = this.requireAgent(id);
      if (agent.backgroundTasks === count) return agent;
      this.db.prepare('update agents set background_tasks = ? where id = ?').run(count, id);
      const updated = this.requireAgent(id);
      this.append({ type: 'agent', agent: updated });
      return updated;
    });
  }

  /** Changes the model, the effort or both, as one change the engine applies at the Agent's next Message. */
  setAgentChoice(id: AgentId, patch: { model?: string | null | undefined; effort?: Effort | null | undefined }): Agent {
    return this.write(() => {
      this.requireAgent(id);
      if (patch.model !== undefined) this.db.prepare('update agents set model = ? where id = ?').run(patch.model, id);
      if (patch.effort !== undefined) this.db.prepare('update agents set effort = ? where id = ?').run(patch.effort, id);
      const agent = this.requireAgent(id);
      this.append({ type: 'agent', agent });
      return agent;
    });
  }

  /** The Owner ends the Agent: it becomes Ended and every Claim it holds is released, in one transaction. */
  endAgent(id: AgentId): Agent {
    return this.write(() => {
      const agent = this.requireAgent(id);
      const ended = agent.status === 'ended' ? agent : this.storeAgentColumn(id, 'status', 'ended');
      const claims = this.db.prepare('select id from threads where claimed_by = ? order by rowid').all(id);
      // Janko releases only once the Agent is Ended, which the transition table checks.
      for (const claim of claims) this.applyCommand(claim.id as ThreadId, { action: 'release' }, { kind: 'janko' });
      this.clearAssignmentsOf(agent);
      return ended;
    });
  }

  /** An Ended Agent can never Claim, so the Tasks reserved for it open up to every Agent. */
  private clearAssignmentsOf(agent: Agent): void {
    const assigned = this.db
      .prepare(`select id from threads where assignee = ? and task_state not in ('completed', 'canceled') order by rowid`)
      .all(agent.id);
    for (const row of assigned) {
      const id = row.id as ThreadId;
      this.db.prepare('update threads set assignee = null where id = ?').run(id);
      this.recordTaskChange(id, `${agent.name} was Ended, so any Agent may Claim this Task now.`);
    }
  }

  private updateAgent(id: AgentId, column: 'status' | 'session_id', value: string | null): Agent {
    return this.write(() => this.storeAgentColumn(id, column, value));
  }

  private storeAgentColumn(id: AgentId, column: 'status' | 'session_id', value: string | null): Agent {
    this.requireAgent(id);
    // `column` is one of two literals above, never caller input.
    this.db.prepare(`update agents set ${column} = ? where id = ?`).run(value, id);
    const agent = this.requireAgent(id);
    this.append({ type: 'agent', agent });
    return agent;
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

  /** Stop gives up every Delivery the Agent has not been handed. Returns how many there were. */
  /** Stop gives up these Deliveries for good. Only ones still pending change, so a Message claude already read stays sent. */
  dropDeliveries(agentId: AgentId, messageIds: readonly MessageId[]): number {
    return this.write(() => {
      const drop = this.db.prepare("update deliveries set state = 'dropped' where agent_id = ? and message_id = ? and state = 'pending'");
      return messageIds.reduce((count, messageId) => count + Number(drop.run(agentId, messageId).changes), 0);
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
