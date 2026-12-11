/** Also used to rebuild the table of a database from before `dropped`, so the two stay the same. */
export const deliveriesTable = (ifNotExists: '' | 'if not exists '): string => `
create table ${ifNotExists}deliveries (
  id integer primary key autoincrement,
  agent_id text not null references agents(id),
  message_id text not null references messages(id),
  state text not null check (state in ('pending', 'held', 'sent', 'dropped'))
);`;

// Created on every open; `if not exists` keeps it idempotent.
export const schemaSql = `
create table if not exists channels (
  id text primary key,
  name text not null unique,
  folder_name text not null,
  created_at text not null
);

create table if not exists threads (
  id text primary key,
  channel_id text not null references channels(id),
  title text not null,
  labels text not null,
  created_by text not null,
  created_at text not null,
  last_activity_at text not null,
  kind text not null check (kind in ('note', 'agent', 'task')),
  folder text,
  agent_id text,
  task_state text,
  claimed_by text,
  blocked_reason text,
  failed_reason text,
  assignee text,
  owner_seen_at text,
  mention_at text,
  your_turn_at text
);
create index if not exists threads_by_channel on threads(channel_id);

create table if not exists task_dependencies (
  thread_id text not null references threads(id),
  depends_on text not null references threads(id),
  primary key (thread_id, depends_on)
);

create table if not exists messages (
  n integer primary key autoincrement,
  id text not null unique,
  thread_id text not null references threads(id),
  author text not null,
  body text not null,
  created_at text not null
);
create index if not exists messages_by_thread on messages(thread_id, n);

create table if not exists agents (
  id text primary key,
  name text not null,
  channel_id text not null references channels(id),
  thread_id text not null,
  model text,
  effort text,
  session_id text,
  status text not null check (status in ('working', 'idle', 'ended')),
  start_message_id text,
  started_on_task text,
  created_at text not null,
  loop_count integer not null default 0,
  background_tasks integer not null default 0
);

create table if not exists guests (
  id text primary key,
  name text not null unique,
  created_at text not null
);

-- One-time facts about the Board itself, such as whether the default Channels were created.
create table if not exists meta (
  key text primary key,
  value text not null
);

create table if not exists settings (
  key text primary key,
  value text not null
);

${deliveriesTable('if not exists ')}
create index if not exists deliveries_by_agent on deliveries(agent_id, state, id);

create table if not exists events (
  seq integer primary key autoincrement,
  at text not null,
  json text not null
);
`;

// Columns added after the first release. `create table if not exists` leaves an older table as it was,
// so each one is added here when the table lacks it.
export const addedColumns: readonly { table: string; column: string; type: string }[] = [
  { table: 'agents', column: 'effort', type: 'text' },
  { table: 'agents', column: 'background_tasks', type: 'integer not null default 0' },
  { table: 'threads', column: 'owner_seen_at', type: 'text' },
  { table: 'threads', column: 'mention_at', type: 'text' },
  { table: 'threads', column: 'your_turn_at', type: 'text' },
];
