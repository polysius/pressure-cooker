// The board core's HTTP and WebSocket API (ADR 0003). v1 has no sign-in: anything on 127.0.0.1 may call it.
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import type { ZodType } from 'zod';
import { ZodError } from 'zod';
import { resolveAgentChoice } from '../core/agent-choice';
import { type Board, BoardError, type BoardErrorCode } from '../core/board';
import { type FolderStore, type MovedRoot, planRootMove, RootMoveError, type RootMove, stillInNewRoot } from '../core/folders';
import { isRunReply } from '../core/run-card';
import { startsAgentOnNewThread, startsAgentOnReply } from '../core/start-rules';
import type { AgentId, Author, Channel, ChannelId, GuestId, LoggedEvent, ThreadId } from '../core/model';
import { type AgentControl, agentRoutes } from './agentRoutes';
import {
  createChannelBody,
  createThreadBody,
  eventsQuery,
  eventsWsQuery,
  labelsPatchBody,
  moveRootBody,
  pickFolderBody,
  postMessageBody,
  registerGuestBody,
  settingsPatchBody,
  updateChannelBody,
} from './schemas';
import { runCardRoutes } from './runCardRoutes';
import { serveStatic } from './staticFiles';
import { taskRoutes } from './taskRoutes';

export interface StartServerOptions {
  board: Board;
  port: number;
  host?: string;
  /** A built UI folder to serve for non-API GET paths. */
  uiDir?: string;
  /** The Agent engine. Without it the server has no Agent routes. */
  agents?: AgentControl;
  /** Makes and lists the Channel and Thread folders under the root folder. */
  folders: FolderStore;
  /** Opens the native folder picker. It resolves to the chosen folder, or null if the Owner cancelled. */
  pickFolder?: (options: { title?: string; defaultPath?: string }) => Promise<string | null>;
}

export interface RunningServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 1_000_000;

/** An error that becomes an HTTP response with this status. */
class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Reply {
  status: number;
  body: unknown;
}

export interface RequestContext {
  params: Record<string, string>;
  query: URLSearchParams;
  /** Who is calling, from the X-Janko-As header. */
  caller: Author;
  /** Parses the JSON body with a schema; 400 if it is missing, not JSON or does not fit. */
  body<T>(schema: ZodType<T>): Promise<T>;
  /** Like `body`, but a request with no body at all is read as `{}`. For commands whose fields are all optional. */
  optionalBody<T>(schema: ZodType<T>): Promise<T>;
  /** Parses the query string with a schema; 400 if it does not fit. */
  parseQuery<T>(schema: ZodType<T>): T;
  /** Resolves when the client goes away, so long polls can stop waiting. */
  closed: Promise<void>;
}

export type Handler = (ctx: RequestContext) => Reply | Promise<Reply>;

interface Route {
  method: string;
  pattern: RegExp;
  paramNames: string[];
  handler: Handler;
}

function route(method: string, path: string, handler: Handler): Route {
  const paramNames: string[] = [];
  const source = path.replace(/:(\w+)/g, (_match, name: string) => {
    paramNames.push(name);
    return '([^/]+)';
  });
  return { method, pattern: new RegExp(`^${source}$`), paramNames, handler };
}

const ok = (body: unknown, status = 200): Reply => ({ status, body });

const statusOfBoardError: Record<BoardErrorCode, number> = {
  'not-found': 404,
  conflict: 409,
  invalid: 400,
  forbidden: 403,
};

function describeZodError(error: ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; ');
}

function matchesThread(event: LoggedEvent, threadId: string): boolean {
  return event.event.type === 'message' && event.event.message.threadId === threadId;
}

export async function startServer(options: StartServerOptions): Promise<RunningServer> {
  const { board, folders, uiDir } = options;
  const host = options.host ?? '127.0.0.1';
  let folderPickerOpen = false;

  function resolveCaller(header: string | string[] | undefined): Author {
    const value = Array.isArray(header) ? header[0] : header;
    if (value === undefined || value === 'owner') return { kind: 'owner' };
    const agent = board.getAgent(value as AgentId);
    if (agent) return { kind: 'agent', agentId: agent.id };
    const guest = board.getGuest(value as GuestId);
    if (guest) return { kind: 'guest', guestId: guest.id };
    throw new HttpError(400, `Unknown X-Janko-As identity: ${value}`);
  }

  /** Events after `since`, waiting up to `waitMs` for the first one if there are none yet. */
  async function waitForEvents(since: number, waitMs: number, threadId: string | undefined, closed: Promise<void>) {
    const collect = () => {
      const events = board.eventsSince(since).filter((e) => threadId === undefined || matchesThread(e, threadId));
      return { events, seq: board.latestSeq() };
    };
    const now = collect();
    if (now.events.length > 0 || waitMs === 0) return now;

    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, waitMs);
      const unsubscribe = board.subscribe(() => {
        if (collect().events.length > 0) done();
      });
      void closed.then(done);
      function done() {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      }
    });
    return collect();
  }

  /** The folder names the Agent Threads of a Channel use. A new Thread's folder must not clash with them. */
  function takenFolderNames(channelId: ChannelId): string[] {
    return board.listThreads(channelId).flatMap((t) => (t.kind === 'agent' ? [path.basename(t.folder)] : []));
  }

  // Path ids are only looked up, so a wrong one ends in a 404 from the Board.
  /** The folder for a Thread's Agent. A folder that cannot be made is reported in words, and the Message is not saved. */
  function makeThreadFolder(channel: Channel, text: string, taken: readonly string[], nameFrom?: string): string {
    try {
      return folders.folderForNewThread(channel, text, taken, nameFrom);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new HttpError(500, `Could not make the folder for this Thread: ${reason}`);
    }
  }

  const asChannelId = (id: string) => id as ChannelId;
  const asThreadId = (id: string) => id as ThreadId;

  let rootMoving = false;
  const runCards = runCardRoutes(board, options.agents);

  const routes: Route[] = [
    route('GET', '/api/health', () => ok({ ok: true })),
    route('GET', '/api/state', () => ok(board.snapshot())),
    route('GET', '/api/events', async (ctx) => {
      const query = ctx.parseQuery(eventsQuery);
      return ok(await waitForEvents(query.since, query.wait, query.thread, ctx.closed));
    }),

    route('POST', '/api/channels', async (ctx) => {
      const channel = board.createChannel(await ctx.body(createChannelBody));
      try {
        folders.ensureChannelFolder(channel);
      } catch (error) {
        // The Channel exists either way. The repair at the next start, or the next root change, makes the folder.
        console.error(`Could not make the folder of #${channel.name}`, error);
      }
      return ok(channel, 201);
    }),
    route('GET', '/api/channels/:id/folders', (ctx) => {
      const channel = board.getChannel(asChannelId(ctx.params.id ?? ''));
      if (!channel) throw new BoardError('not-found', `No channel ${ctx.params.id}`);
      return ok({ folders: folders.listFolders(channel) });
    }),
    route('PATCH', '/api/channels/:id', async (ctx) =>
      ok(board.updateChannel(asChannelId(ctx.params.id ?? ''), await ctx.body(updateChannelBody))),
    ),

    route('POST', '/api/threads', async (ctx) => {
      const body = await ctx.body(createThreadBody);
      const { model, effort, ...note } = body;
      if (!startsAgentOnNewThread(ctx.caller, body.markdown)) {
        const thread = board.createThread({ ...note, author: ctx.caller });
        return ok({ thread, messages: board.listMessages(thread.id) }, 201);
      }
      if (note.labels !== undefined) throw new HttpError(400, 'labels: a Thread that starts an Agent takes none');
      const channel = board.getChannel(note.channelId);
      if (!channel) throw new BoardError('not-found', `No channel ${note.channelId}`);
      const taken = takenFolderNames(channel.id);
      const folder = makeThreadFolder(channel, note.markdown, taken);
      const started = board.createAgentThread({
        channelId: channel.id,
        markdown: note.markdown,
        ...(note.title === undefined ? {} : { title: note.title }),
        folder,
        ...resolveAgentChoice({ model, effort }, board.getSettings()),
      });
      return ok({ thread: started.thread, messages: [started.message] }, 201);
    }),
    route('GET', '/api/threads/:id', (ctx) => {
      const thread = board.getThread(asThreadId(ctx.params.id ?? ''));
      if (!thread) throw new BoardError('not-found', `No thread ${ctx.params.id}`);
      return ok({ thread, messages: board.listMessages(thread.id) });
    }),
    route('POST', '/api/threads/:id/messages', async (ctx) => {
      const { markdown, runCardId } = await ctx.body(postMessageBody);
      const threadId = asThreadId(ctx.params.id ?? '');
      const thread = board.getThread(threadId);
      if (!thread) throw new BoardError('not-found', `No thread ${threadId}`);
      // The Owner's whole reply `yes` or `run` runs the waiting card with the values it holds. The reply itself is not posted.
      const waitingCard = ctx.caller.kind === 'owner' && isRunReply(markdown) ? board.waitingRunCard(threadId) : null;
      if (waitingCard) {
        // `yes` runs only the card the Owner saw. A newer card may have replaced it since.
        if (runCardId !== waitingCard.id) throw new BoardError('conflict', 'The Run card changed. Read the new card, then reply yes or click Run.');
        return ok(runCards.runCard(waitingCard.id, {}), 201);
      }
      if (!startsAgentOnReply(ctx.caller, thread, markdown)) {
        return ok(board.postMessage({ threadId, author: ctx.caller, body: { kind: 'text', markdown } }), 201);
      }
      // The reply names the folder to adopt, and the Note's first Message names a new one.
      const channel = board.getChannel(thread.channelId);
      if (!channel) throw new BoardError('not-found', `No channel ${thread.channelId}`);
      const root = board.listMessages(threadId).find((m) => m.body.kind === 'text');
      const taken = takenFolderNames(channel.id);
      const folder = makeThreadFolder(channel, markdown, taken, root?.body.kind === 'text' ? root.body.markdown : markdown);
      const started = board.startAgentInNote({ threadId, markdown, folder, ...resolveAgentChoice({}, board.getSettings()) });
      return ok(started.message, 201);
    }),
    route('POST', '/api/threads/:id/seen', (ctx) => {
      if (ctx.caller.kind !== 'owner') throw new BoardError('forbidden', 'Only the Owner can mark a Thread seen.');
      return ok(board.markSeen(asThreadId(ctx.params.id ?? '')));
    }),
    route('PATCH', '/api/threads/:id/labels', async (ctx) =>
      ok(board.setLabels(asThreadId(ctx.params.id ?? ''), await ctx.body(labelsPatchBody))),
    ),

    route('POST', '/api/guests', async (ctx) => ok(board.registerGuest((await ctx.body(registerGuestBody)).name))),

    route('GET', '/api/settings', () => ok(board.getSettings())),
    route('PATCH', '/api/settings', async (ctx) => {
      if (ctx.caller.kind !== 'owner') throw new BoardError('forbidden', 'Only the Owner can change Settings.');
      const patch = await ctx.body(settingsPatchBody);
      const rootChanged = patch.rootFolder !== undefined && patch.rootFolder !== board.getSettings().rootFolder;
      if (rootChanged && rootMoving) throw new BoardError('conflict', 'The root folder is being moved.');
      const settings = board.updateSettings(patch);
      // Nothing moves. Existing Threads keep their folders, and the new root gets the Channel folders.
      if (rootChanged) folders.repair(board);
      return ok(settings);
    }),

    route('POST', '/api/settings/root', async (ctx) => {
      if (ctx.caller.kind !== 'owner') throw new BoardError('forbidden', 'Only the Owner can change Settings.');
      const { rootFolder } = await ctx.body(moveRootBody);
      return ok(await moveRoot(rootFolder));
    }),

    route('POST', '/api/dialogs/folder', async (ctx) => {
      const { pickFolder } = options;
      if (!pickFolder) throw new HttpError(501, 'This server cannot open a folder picker.');
      const { title, defaultPath } = await ctx.optionalBody(pickFolderBody);
      // Two native pickers at once would stack on each other, and the second would hide behind the first.
      if (folderPickerOpen) throw new HttpError(409, 'A folder picker is already open.');
      folderPickerOpen = true;
      try {
        return ok({ path: await pickFolder({ title, defaultPath }) });
      } catch (error) {
        console.error('Folder picker failed', error);
        const reason = error instanceof Error ? error.message : String(error);
        throw new HttpError(500, `Could not open the folder picker: ${reason}`);
      } finally {
        folderPickerOpen = false;
      }
    }),

    ...runCards.routes.map((r) => route(r.method, r.path, r.handler)),
    ...taskRoutes(board).map((r) => route(r.method, r.path, r.handler)),
    ...(options.agents ? agentRoutes(board, options.agents).map((r) => route(r.method, r.path, r.handler)) : []),
  ];

  /**
   * Moves the Channel folders to a new root. The engine stops its processes first, so no Agent's folder is in use, and
   * starts delivering again however the move ends. A failed move leaves the folders, Settings and Threads as they were.
   */
  async function moveRoot(newRoot: string): Promise<unknown> {
    const anAgentIsWorking = () => board.listAgents().some((agent) => agent.status === 'working');
    const waitMessage = 'An Agent is Working. Wait until every Agent is Idle.';
    if (rootMoving) throw new BoardError('conflict', 'The root folder is already being moved.');
    if (anAgentIsWorking()) throw new BoardError('conflict', waitMessage);
    const early = planRootMove(board.getSettings().rootFolder, newRoot, board.listChannels());
    if ('refused' in early) throw new BoardError('invalid', early.refused);

    rootMoving = true;
    try {
      try {
        if (options.agents && !(await options.agents.pause())) {
          throw new BoardError('conflict', anAgentIsWorking() ? waitMessage : "Could not stop the Agents' processes in time. Try again.");
        }
        // A Channel may have been made while the processes stopped, so the plan is made again.
        const plan = planRootMove(board.getSettings().rootFolder, newRoot, board.listChannels());
        if ('refused' in plan) throw new BoardError('invalid', plan.refused);
        return applyMove(plan.move);
      } finally {
        resumeAgents();
      }
    } finally {
      rootMoving = false;
    }
  }

  /** The move is done or undone by now, so a failure to start an Agent must not turn it into an error. */
  function resumeAgents(): void {
    try {
      options.agents?.resume();
    } catch (error) {
      console.error('Could not resume the Agents', error);
    }
  }

  function applyMove(move: RootMove) {
    let moved: MovedRoot;
    try {
      moved = folders.moveRoot(move);
    } catch (error) {
      if (error instanceof RootMoveError) throw new HttpError(500, error.message);
      throw error;
    }
    try {
      const settings = board.applyRootMove(move);
      folders.repair(board);
      return settings;
    } catch (error) {
      // The Board did not take the move, so the folders go back to where it still says they are.
      const leftBehind = folders.putBack(moved);
      if (leftBehind.length === 0) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new HttpError(500, `${reason} ${stillInNewRoot(move.to, leftBehind)}`);
    }
  }

  /** An empty body is `undefined` when it is allowed to be empty, and a 400 otherwise. */
  async function readJson(req: http.IncomingMessage, allowEmpty = false): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body is too large');
      chunks.push(chunk);
    }
    if (size === 0) {
      if (allowEmpty) return undefined;
      throw new HttpError(400, 'Request body is required');
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new HttpError(400, 'Request body is not valid JSON');
    }
  }

  function parseWith<T>(schema: ZodType<T>, value: unknown): T {
    const result = schema.safeParse(value);
    if (!result.success) throw new HttpError(400, describeZodError(result.error));
    return result.data;
  }

  function hasBody(req: http.IncomingMessage): boolean {
    const length = req.headers['content-length'];
    return req.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0');
  }

  /** Loopback names only, which blocks cross-site requests and DNS rebinding. No Origin means a local process. */
  function isAllowedPeer(req: http.IncomingMessage): boolean {
    const { port } = server.address() as AddressInfo;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const origin = req.headers.origin;
    return hosts.includes(req.headers.host ?? '') && (origin === undefined || hosts.some((h) => origin === `http://${h}`));
  }

  function refuse(res: http.ServerResponse, status: number, message: string): void {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: message }));
  }

  async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<Reply> {
    const method = req.method ?? 'GET';
    const candidates = routes.filter((r) => r.pattern.test(url.pathname));
    if (candidates.length === 0) throw new HttpError(404, `No such endpoint: ${url.pathname}`);
    const match = candidates.find((r) => r.method === method);
    if (!match) throw new HttpError(405, `${method} is not allowed on ${url.pathname}`);

    // Bodyless commands such as Stop and End carry no content type. A browser's cross-site POST is refused by the Origin check.
    if (hasBody(req) && !/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
      throw new HttpError(415, 'Content-Type must be application/json');
    }

    const values = match.pattern.exec(url.pathname)?.slice(1) ?? [];
    let params: Record<string, string>;
    try {
      params = Object.fromEntries(match.paramNames.map((name, i) => [name, decodeURIComponent(values[i] ?? '')]));
    } catch {
      throw new HttpError(400, 'Malformed percent-encoding in the path');
    }
    const closed = new Promise<void>((resolve) => res.once('close', resolve));
    return match.handler({
      params,
      query: url.searchParams,
      caller: resolveCaller(req.headers['x-janko-as']),
      body: async (schema) => parseWith(schema, await readJson(req)),
      optionalBody: async (schema) => parseWith(schema, (await readJson(req, true)) ?? {}),
      parseQuery: (schema) => parseWith(schema, Object.fromEntries(url.searchParams)),
      closed,
    });
  }

  function toReply(error: unknown): Reply {
    if (error instanceof HttpError) return { status: error.status, body: { error: error.message } };
    if (error instanceof ZodError) return { status: 400, body: { error: describeZodError(error) } };
    if (error instanceof BoardError) {
      const status = statusOfBoardError[error.code];
      return { status, body: { error: error.message } };
    }
    console.error('Unhandled API error', error);
    return { status: 500, body: { error: 'Internal error' } };
  }

  const server = http.createServer((req, res) => {
    if (!isAllowedPeer(req)) {
      refuse(res, 403, 'Host or Origin is not allowed');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      handleApi(req, res, url)
        .catch(toReply)
        .then((reply) => {
          if (!res.writableEnded) res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
        });
      return;
    }
    if (uiDir && req.method === 'GET') {
      serveStatic(uiDir, url.pathname, res);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Not found' }));
  });

  // WebSocket: every event after `since`, then each new one as it is committed.
  const sockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!isAllowedPeer(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const query = eventsWsQuery.safeParse(Object.fromEntries(url.searchParams));
    if (url.pathname !== '/api/events/ws' || !query.success) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => streamEvents(ws, query.data.since));
  });

  function streamEvents(ws: WebSocket, since: number): void {
    let lastSent = since;
    const send = (event: LoggedEvent) => {
      if (event.seq <= lastSent || ws.readyState !== WebSocket.OPEN) return;
      lastSent = event.seq;
      ws.send(JSON.stringify(event));
    };
    // Everything below runs synchronously, so no event can slip between the backlog and the live feed.
    board.eventsSince(since).forEach(send);
    const unsubscribe = board.subscribe(send);
    ws.on('close', unsubscribe);
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, host, resolve);
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://${host}:${port}`,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of sockets.clients) client.terminate();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
