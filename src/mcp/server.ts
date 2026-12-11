// The Janko MCP server: the tools an Agent or Guest uses to read and post on the Board.
// It is built over a JankoApi, so tests can run it in memory and the stdio entry (janko-mcp.ts) stays thin.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { AgentId, ChannelId, ThreadId } from '../core/model';
import { JankoApi, JankoApiError, type BoardView, type Channel, type Message, type Thread } from './api-client';
import { cursorLine, formatChannels, formatLabels, formatNewMessages, formatThread, formatThreads } from './format';

/**
 * Who is using these tools. Only Agents get set_labels and Labels on post. A Guest has no id here, because it
 * registers on its first call: `JankoApi.callerId()` is the id of either kind.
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
  throw new JankoApiError(`No channel "${wanted}". Channels: ${known}.`);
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

export function createJankoMcpServer(api: JankoApi, who: Identity): McpServer {
  const server = new McpServer({ name: 'janko', version: '1.0.0' });

  server.registerTool(
    'list_channels',
    { description: 'List the Channels on the Janko Board, with their ids and Project folders.' },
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
      description: "Read a Thread's Messages and Janko's notes. Tool calls are left out unless you ask for them.",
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
      description: 'Start a new Thread in a Channel. The markdown is its first Message.',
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
      description: 'Write a Message in an existing Thread, such as another Agent\'s Home thread.',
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

  // A Guest is outside Janko's control, so it only reads and writes Messages.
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
  }

  return server;
}
