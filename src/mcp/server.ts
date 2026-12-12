// The `janko` MCP server: the tools an Agent or Guest uses to read and post on the Board.
// It is built over a BoardApi, so tests can run it in memory and the stdio entry (janko-mcp.ts) stays thin.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { taskStates } from '../core/tasks';
import type { AgentId, ChannelId, ThreadId } from '../core/model';
import { BoardApi, BoardApiError, type BoardView, type Channel, type Message, type Thread } from './api-client';
import {
  cursorLine,
  formatChannels,
  formatLabels,
  formatNewMessages,
  formatTaskLine,
  formatTasks,
  formatThread,
  formatThreads,
} from './format';

/**
 * Who is using these tools. Only Agents get set_labels and Labels on post. A Guest has no id here, because it
 * registers on its first call: `BoardApi.callerId()` is the id of either kind.
 */
export type Identity = { kind: 'agent'; id: AgentId } | { kind: 'guest' };

const DEFAULT_WAIT_SECONDS = 120;
const MAX_WAIT_SECONDS = 600;
/** The API holds a long poll for at most a minute, so a longer wait is several polls. */
const MAX_POLL_MS = 60_000;
const DEFAULT_READ_LIMIT = 50;

async function reply(work: () => Promise<string>): Promise<CallToolResult> {
  try {
    return { content: [{ type: 'text', text: await work() }] };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: 'text', text }] };
  }
}

/** A Channel by id or by name, with or without the leading #. */
function findChannel(board: BoardView, wanted: string): Channel {
  const name = wanted.replace(/^#/, '');
  const channel = board.channels.find((c) => c.id === wanted || c.name === name);
  if (channel) return channel;
  const known = board.channels.map((c) => `#${c.name}`).join(', ') || 'none yet';
  throw new BoardApiError(`No channel "${wanted}". Channels: ${known}.`);
}

/** A label filter is `key=value`, or just `key` for any value. */
function matchesLabel(thread: Thread, filter: string): boolean {
  const [key = '', ...rest] = filter.split('=');
  const value = thread.labels[key];
  return rest.length === 0 ? value !== undefined : value === rest.join('=');
}

function isNewTextFromOthers(message: Message, selfId: string, threadId: ThreadId | undefined): boolean {
  if (message.body.kind !== 'text') return false;
  if (threadId !== undefined && message.threadId !== threadId) return false;
  const { author } = message;
  const isSelf = (author.kind === 'agent' && author.agentId === selfId) || (author.kind === 'guest' && author.guestId === selfId);
  return !isSelf;
}

export interface McpServerOptions {
  /**
   * Offer the Task tools to Agents. They are off since 1.2.0, because the UI no longer makes Tasks.
   * The code stays so the later PR automation can turn it back on.
   */
  taskTools?: boolean;
}

export function createJankoMcpServer(api: BoardApi, who: Identity, { taskTools = false }: McpServerOptions = {}): McpServer {
  const server = new McpServer({ name: 'janko', version: '1.0.0' });

  server.registerTool(
    'list_channels',
    { description: 'List the Channels on the Pressure Cooker Board, with their ids.' },
    () => reply(async () => formatChannels((await api.board()).channels)),
  );

  server.registerTool(
    'list_threads',
    {
      description: 'List the Threads in a Channel, oldest first, optionally only those with a Label.',
      inputSchema: {
        channel: z.string().describe('The Channel name, such as "build", or its id.'),
        label: z.string().optional().describe('A Label filter: "key=value", or "key" for any value.'),
      },
    },
    ({ channel, label }) =>
      reply(async () => {
        const board = await api.board();
        const found = findChannel(board, channel);
        const threads = board.threads.filter((t) => t.channelId === found.id && (label === undefined || matchesLabel(t, label)));
        return formatThreads(threads, found, board);
      }),
  );

  server.registerTool(
    'read_messages',
    {
      description: "Read a Thread's Messages and Pressure Cooker's notices. Tool calls are left out unless you ask for them.",
      inputSchema: {
        thread_id: z.string().describe('The Thread id, such as th_abc.'),
        include_tool_calls: z.boolean().optional().describe('Also show the tool calls Agents made. Default false.'),
        limit: z.number().int().min(1).optional().describe(`Show only the latest N entries. Default ${DEFAULT_READ_LIMIT}.`),
      },
    },
    ({ thread_id, include_tool_calls, limit }) =>
      reply(async () => {
        const [{ thread, messages }, board] = await Promise.all([api.thread(thread_id as ThreadId), api.board()]);
        return formatThread(thread, messages, board, {
          includeToolCalls: include_tool_calls ?? false,
          limit: limit ?? DEFAULT_READ_LIMIT,
        });
      }),
  );

  server.registerTool(
    'wait_for_messages',
    {
      description:
        'Wait for new text Messages written by others, on the whole Board or in one Thread. Returns as soon as there are some, ' +
        'or when the timeout passes. Pass the returned cursor as `after` next time so nothing is missed in between.',
      inputSchema: {
        thread_id: z.string().optional().describe('Only wait for this Thread.'),
        timeout_seconds: z.number().int().min(1).optional().describe(`Default ${DEFAULT_WAIT_SECONDS}, at most ${MAX_WAIT_SECONDS}.`),
        after: z.number().int().min(0).optional().describe('A cursor from an earlier call. Default: now.'),
      },
    },
    ({ thread_id, timeout_seconds, after }, extra) =>
      reply(async () => {
        const timeoutMs = Math.min(timeout_seconds ?? DEFAULT_WAIT_SECONDS, MAX_WAIT_SECONDS) * 1000;
        const deadline = Date.now() + timeoutMs;
        let cursor = after ?? (await api.board()).seq;
        const selfId = await api.callerId();

        for (;;) {
          const waitMs = Math.max(0, Math.min(deadline - Date.now(), MAX_POLL_MS));
          const result = await api.events({ since: cursor, waitMs, threadId: thread_id as ThreadId | undefined, signal: extra.signal });
          cursor = result.seq;
          const fresh = result.events.flatMap(({ event }) => (event.type === 'message' && 'message' in event ? [event.message] : []));
          const wanted = fresh.filter((m) => isNewTextFromOthers(m, selfId, thread_id as ThreadId | undefined));
          if (wanted.length > 0) {
            const board = await api.board();
            return formatNewMessages(wanted, board.threads, board, cursor);
          }
          if (Date.now() >= deadline) return `No new messages in ${timeoutMs / 1000} seconds.\n${cursorLine(cursor)}`;
        }
      }),
  );

  server.registerTool(
    'post',
    {
      description: 'Start a new Thread in a Channel. The markdown is its first Message. It is a Note: only the Owner starts an Agent in a Thread.',
      inputSchema: {
        channel: z.string().describe('The Channel name, such as "build", or its id.'),
        markdown: z.string().min(1).describe('The first Message.'),
        title: z.string().optional().describe("The Thread's title. Default: the first line of the Message."),
        // A Guest cannot set Labels, so it is not offered this parameter, the same as it is not offered set_labels.
        ...(who.kind === 'agent' ? { labels: z.record(z.string(), z.string()).optional().describe('Labels as key=value pairs.') } : {}),
      },
    },
    ({ channel, markdown, title, labels }) =>
      reply(async () => {
        const found = findChannel(await api.board(), channel);
        const allowedLabels = who.kind === 'agent' ? labels : undefined;
        const { thread } = await api.createThread({ channelId: found.id as ChannelId, markdown, title, labels: allowedLabels });
        return `Posted a new thread ${thread.id} "${thread.title}" in #${found.name}.`;
      }),
  );

  server.registerTool(
    'reply',
    {
      description: 'Write a Message in an existing Thread, such as another Agent\'s Thread.',
      inputSchema: {
        thread_id: z.string().describe('The Thread id, such as th_abc.'),
        markdown: z.string().min(1).describe('The Message.'),
      },
    },
    ({ thread_id, markdown }) =>
      reply(async () => {
        await api.reply(thread_id as ThreadId, markdown);
        return `Replied in thread ${thread_id}.`;
      }),
  );

  // A Guest is outside Pressure Cooker's control, so it only reads and writes Messages.
  if (who.kind === 'agent') {
    server.registerTool(
      'set_labels',
      {
        description: 'Add, change or remove Labels on a Thread. A null value removes a Label. Other Labels stay.',
        inputSchema: {
          thread_id: z.string().describe('The Thread id, such as th_abc.'),
          labels: z.record(z.string(), z.string().nullable()).describe('Label keys with their new values, or null to remove.'),
        },
      },
      ({ thread_id, labels }) => reply(async () => formatLabels(await api.setLabels(thread_id as ThreadId, labels))),
    );
    server.registerTool(
      'post_run_card',
      {
        description:
          'Propose a skill that only the Owner may start, such as /pstack:poteto-mode, in a Run card in your own Thread. ' +
          'The Owner reads the card, may edit the brief, and runs it with a click or by replying yes. You cannot start such a skill yourself. ' +
          'Write the brief from the grilling, with the paths of the docs it produced, then stop and wait. ' +
          'A newer card replaces an older one that is still waiting.',
        inputSchema: {
          command: z.string().describe('The slash command with no arguments, such as /pstack:poteto-mode.'),
          brief: z.string().min(1).describe('What the skill should do, with the paths of the docs. It becomes the command\'s arguments.'),
          fresh_session: z
            .boolean()
            .optional()
            .describe('Start the run in a Fresh session in the same Thread folder, so it begins with the brief and not this conversation. Default true.'),
        },
      },
      ({ command, brief, fresh_session }) =>
        reply(async () => {
          const selfId = await api.callerId();
          const me = (await api.board()).agents.find((agent) => agent.id === selfId);
          if (!me) throw new BoardApiError('This Agent is not on the Board.');
          const card = await api.postRunCard(me.threadId, { command, brief, freshSession: fresh_session ?? true });
          return `Posted a Run card for ${command} in your Thread (message ${card.id}). The Owner decides whether it runs. Stop here and wait.`;
        }),
    );
    if (taskTools) registerTaskTools(server, api);
  }

  return server;
}

/** An Agent by name or id, as it appears on the Board. */
function findAgentId(board: BoardView, wanted: string): string {
  const agent = board.agents.find((a) => a.id === wanted || a.name === wanted);
  if (!agent) {
    const known = board.agents.map((a) => a.name).join(', ') || 'none yet';
    throw new BoardApiError(`No agent "${wanted}". Agents: ${known}.`);
  }
  return agent.id;
}

/** Claims run on the API's long poll, a minute at a time, so one tool call can wait far longer than one request may. */
async function claimNextReady(api: BoardApi, labels: Record<string, string> | undefined, waitSeconds: number, signal: AbortSignal) {
  const deadline = Date.now() + waitSeconds * 1000;
  for (;;) {
    const remainingSeconds = Math.max(0, (deadline - Date.now()) / 1000);
    const task = await api.claimNext({ labels, waitSeconds: Math.min(remainingSeconds, MAX_POLL_MS / 1000), signal });
    if (task || Date.now() >= deadline) return task;
  }
}

/** Tasks are for Agents. A Guest cannot Claim, so none of these are registered for one. */
function registerTaskTools(server: McpServer, api: BoardApi): void {
  const taskId = z.string().describe('The Task id, such as th_abc.');

  /** Runs a Task command and answers with the Task's new state, so the Agent sees what changed. */
  const settle = (verb: string, run: () => Promise<Thread>) =>
    reply(async () => {
      const task = await run();
      return `${verb} ${formatTaskLine(task, await api.board())}`;
    });

  server.registerTool(
    'create_tasks',
    {
      description:
        'Create one or more Tasks in a Channel. Give each a key, and list Dependencies in depends_on as keys of this call or ids of existing Tasks. ' +
        'A Task starts Ready, or Waiting until its Dependencies are Completed. One Task is a batch of one.',
      inputSchema: {
        channel: z.string().describe('The Channel name, such as "build", or its id.'),
        tasks: z
          .array(
            z.object({
              key: z.string().describe('A short name for this Task, used by depends_on within this call.'),
              title: z.string().describe('What the Task is, in a line.'),
              markdown: z.string().optional().describe("The Task's first Message: what to do and how to tell it is done. Default: the title."),
              labels: z.record(z.string(), z.string()).optional().describe('Labels as key=value pairs.'),
              depends_on: z.array(z.string()).optional().describe('Keys of other Tasks in this call, or ids of existing Tasks.'),
              assignee: z.string().optional().describe('An Agent (name or id) that is the only one allowed to claim it.'),
            }),
          )
          .min(1),
      },
    },
    ({ channel, tasks }) =>
      reply(async () => {
        const board = await api.board();
        const found = findChannel(board, channel);
        const created = await api.createTasks({
          channelId: found.id as ChannelId,
          tasks: tasks.map(({ depends_on, assignee, ...rest }) => ({
            ...rest,
            dependsOn: depends_on,
            assignee: assignee === undefined ? undefined : findAgentId(board, assignee),
          })),
        });
        const fresh = await api.board();
        const lines = created.map((task, index) => `${tasks[index]?.key}: ${formatTaskLine(task, fresh)}`);
        return [`Created ${created.length} Task${created.length === 1 ? '' : 's'} in #${found.name}:`, ...lines].join('\n');
      }),
  );

  server.registerTool(
    'list_tasks',
    {
      description: 'List Tasks with their ids, states, Labels and Dependencies, oldest first. Filter by Channel, state or Label.',
      inputSchema: {
        channel: z.string().optional().describe('Only this Channel: its name, such as "build", or its id.'),
        state: z.enum(taskStates).optional().describe('Only Tasks in this state.'),
        label: z.string().optional().describe('Only Tasks with this Label, written "key=value".'),
      },
    },
    ({ channel, state, label }) =>
      reply(async () => {
        const board = await api.board();
        const channelId = channel === undefined ? undefined : (findChannel(board, channel).id as ChannelId);
        return formatTasks(await api.listTasks({ channelId, state, label }), board);
      }),
  );

  server.registerTool(
    'claim_task',
    {
      description:
        'Claim a Task so no one else works on it, and read what it asks. Give task_id for one Task, or labels and wait_seconds to take the next Ready Task, ' +
        'waiting for one if none is Ready yet. Your Claim lasts until you complete, fail, block or release the Task.',
      inputSchema: {
        task_id: z.string().optional().describe('A Ready Task to claim. Leave out to take the next Ready Task.'),
        labels: z.record(z.string(), z.string()).optional().describe('With no task_id: only Tasks that have all these Labels.'),
        wait_seconds: z
          .number()
          .min(0)
          .optional()
          .describe(`With no task_id: how long to wait for a Ready Task. Default 0, at most ${MAX_WAIT_SECONDS}.`),
      },
    },
    ({ task_id, labels, wait_seconds }, extra) =>
      reply(async () => {
        const claimed =
          task_id === undefined
            ? await claimNextReady(api, labels, Math.min(wait_seconds ?? 0, MAX_WAIT_SECONDS), extra.signal)
            : await api.claimTask(task_id as ThreadId);
        if (!claimed) return 'No Ready Task matched.';
        const [{ thread, messages }, board] = await Promise.all([api.thread(claimed.id), api.board()]);
        return [`You claimed ${formatTaskLine(thread, board)}`, formatThread(thread, messages, board, { includeToolCalls: false, limit: DEFAULT_READ_LIMIT })].join('\n\n');
      }),
  );

  server.registerTool(
    'complete_task',
    { description: 'Mark a Task you hold as Completed. Use it when the work is done. Tasks waiting on it may become Ready.', inputSchema: { task_id: taskId } },
    ({ task_id }) => settle('Completed:', () => api.command(task_id as ThreadId, 'complete')),
  );

  server.registerTool(
    'fail_task',
    {
      description: 'Mark a Task you hold as Failed, with the reason. Use it when you cannot do the work. The Owner decides what happens next.',
      inputSchema: { task_id: taskId, reason: z.string().min(1).describe('Why the Task could not be done.') },
    },
    ({ task_id, reason }) => settle('Failed:', () => api.command(task_id as ThreadId, 'fail', reason)),
  );

  server.registerTool(
    'block_task',
    {
      description:
        'Mark a Task you hold as Blocked, with the reason. Use it when you need the Owner, such as for a decision or a key. You keep the Claim, and the Owner is told.',
      inputSchema: { task_id: taskId, reason: z.string().min(1).describe('What you need from the Owner.') },
    },
    ({ task_id, reason }) => settle('Blocked:', () => api.command(task_id as ThreadId, 'block', reason)),
  );

  server.registerTool(
    'release_task',
    {
      description: 'Give up a Task you hold without finishing it, so another Agent can claim it. It goes back to Ready.',
      inputSchema: { task_id: taskId },
    },
    ({ task_id }) => settle('Released:', () => api.command(task_id as ThreadId, 'release')),
  );
}
