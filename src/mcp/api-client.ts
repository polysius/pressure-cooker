// A typed client of the Janko HTTP API for the MCP server. Every response is parsed here, at the boundary,
// so the tools work with checked types. It imports only the codec's schemas, so the MCP bundle stays small.
import { z } from 'zod';
import {
  agentIdSchema,
  authorSchema,
  channelIdSchema,
  guestIdSchema,
  labelsSchema,
  messageBodySchema,
  messageIdSchema,
  threadIdSchema,
} from '../core/codec';
import type { ChannelId, ThreadId } from '../core/model';

const channelSchema = z.object({ id: channelIdSchema, name: z.string(), projectFolder: z.string().nullable() });

const threadSchema = z.object({
  id: threadIdSchema,
  channelId: channelIdSchema,
  title: z.string(),
  labels: labelsSchema,
  createdBy: authorSchema,
  lastActivityAt: z.string(),
  kind: z.enum(['plain', 'home', 'task']),
});

const messageSchema = z.object({
  id: messageIdSchema,
  threadId: threadIdSchema,
  author: authorSchema,
  body: messageBodySchema,
  createdAt: z.string(),
});

const agentSchema = z.object({ id: agentIdSchema, name: z.string() });
const guestSchema = z.object({ id: guestIdSchema, name: z.string() });

const stateSchema = z.object({
  channels: z.array(channelSchema),
  threads: z.array(threadSchema),
  agents: z.array(agentSchema),
  guests: z.array(guestSchema),
  seq: z.number(),
});

const threadWithMessagesSchema = z.object({ thread: threadSchema, messages: z.array(messageSchema) });

/** Only Message events matter to the MCP tools. Every other event type is read as "something else". */
const eventSchema = z.object({
  seq: z.number(),
  event: z.union([z.object({ type: z.literal('message'), message: messageSchema }), z.object({ type: z.string() })]),
});

const eventsSchema = z.object({ events: z.array(eventSchema), seq: z.number() });

export type Channel = z.infer<typeof channelSchema>;
export type Thread = z.infer<typeof threadSchema>;
export type Message = z.infer<typeof messageSchema>;
/** The Board as the MCP tools see it: enough to resolve names and ids. */
export type BoardView = z.infer<typeof stateSchema>;
export type ThreadWithMessages = z.infer<typeof threadWithMessagesSchema>;
export type EventsResult = z.infer<typeof eventsSchema>;

/** The API refused a request, or could not be reached. The message is fit to show the Agent. */
export class JankoApiError extends Error {}

const errorBodySchema = z.object({ error: z.string() });

/** Who is writing: an id, or a way to get one on the first call, which a Guest needs when Janko was not running at its start. */
export type Caller = string | (() => Promise<string>);

export class JankoApi {
  /** `caller` is the Agent's or Guest's id, sent as X-Janko-As so the Board knows who is writing. */
  constructor(
    private readonly baseUrl: string,
    private readonly caller: Caller,
  ) {}

  /** The id of whoever is using these tools. A Guest registers here, on its first call. */
  callerId(): Promise<string> {
    return typeof this.caller === 'string' ? Promise.resolve(this.caller) : this.caller();
  }

  /** Registers a Guest by name. Registering the same name again returns the same Guest. */
  static async registerGuest(baseUrl: string, name: string) {
    return new JankoApi(baseUrl, 'owner').request('POST', '/api/guests', guestSchema, { name });
  }

  board(): Promise<BoardView> {
    return this.request('GET', '/api/state', stateSchema);
  }

  thread(threadId: ThreadId): Promise<ThreadWithMessages> {
    return this.request('GET', `/api/threads/${encodeURIComponent(threadId)}`, threadWithMessagesSchema);
  }

  createThread(input: { channelId: ChannelId; markdown: string; title?: string | undefined; labels?: Record<string, string> | undefined }) {
    return this.request('POST', '/api/threads', threadWithMessagesSchema, input);
  }

  reply(threadId: ThreadId, markdown: string): Promise<Message> {
    return this.request('POST', `/api/threads/${encodeURIComponent(threadId)}/messages`, messageSchema, { markdown });
  }

  /** `null` removes a label. */
  setLabels(threadId: ThreadId, patch: Record<string, string | null>): Promise<Thread> {
    return this.request('PATCH', `/api/threads/${encodeURIComponent(threadId)}/labels`, threadSchema, patch);
  }

  /** Events after `since`. Waits up to `waitMs` (the server allows at most a minute) when there are none yet. */
  events(input: {
    since: number;
    waitMs: number;
    /** Only Message events in this Thread, so a quiet Thread is not woken by the rest of the Board. */
    threadId?: ThreadId | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<EventsResult> {
    const query = new URLSearchParams({ since: String(input.since), wait: String(input.waitMs) });
    if (input.threadId !== undefined) query.set('thread', input.threadId);
    return this.request('GET', `/api/events?${query}`, eventsSchema, undefined, input.signal);
  }

  private async request<T>(
    method: string,
    route: string,
    schema: z.ZodType<T>,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const callerId = await this.callerId();
    let response: Response;
    try {
      response = await fetch(this.baseUrl + route, {
        method,
        headers: { 'x-janko-as': callerId, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new JankoApiError(`Cannot reach Janko at ${this.baseUrl}. Is the Janko app running?`);
    }

    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const parsed = errorBodySchema.safeParse(json);
      throw new JankoApiError(parsed.success ? parsed.data.error : `Janko answered ${response.status}`);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new JankoApiError(`Janko sent an answer this tool does not understand: ${parsed.error.message}`);
    return parsed.data;
  }
}
