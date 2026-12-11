// Which Board events the Owner hears about. Pure, so the rules can be tested without Electron.
import { mentionsHandle } from '../core/inbox';
import type { AgentStatus, BoardEvent, Thread, ThreadId } from '../core/model';

export interface Notification {
  title: string;
  body: string;
  /** The Thread a click opens. */
  threadId: ThreadId;
}

/** What the event alone does not say. `null` means unknown, and unknown never notifies. */
export interface NotificationContext {
  /** An `agent` event: the Agent's status before the event. */
  previousAgentStatus: AgentStatus | null;
  /** An `agent` event: the Agent's latest text Message. */
  latestAgentText: string | null;
  /** The Thread of the event's Agent, for an `agent` or `loop-guard` event. */
  thread: Pick<Thread, 'id' | 'title'> | null;
  /** The Owner's Handle, which makes a Message a Mention. */
  handle: string;
}

const BODY_LIMIT = 200;

/** One line of at most BODY_LIMIT characters, which is all a Windows toast shows. */
export function toastText(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length <= BODY_LIMIT ? oneLine : `${oneLine.slice(0, BODY_LIMIT - 1).trimEnd()}…`;
}

export function notificationFor(event: BoardEvent, context: NotificationContext): Notification | null {
  const { thread } = context;
  switch (event.type) {
    case 'message': {
      const { author, body } = event.message;
      if (!thread || author.kind !== 'agent' || body.kind !== 'text' || !mentionsHandle(body.markdown, context.handle)) return null;
      return { title: thread.title, body: toastText(body.markdown), threadId: thread.id };
    }
    case 'agent': {
      // Only the step from Working to Idle: a Stop also gets here, but starting, ending and waking do not.
      if (!thread || context.previousAgentStatus !== 'working' || event.agent.status !== 'idle') return null;
      // A Mention in that text has notified already, so a second toast for the same Message would repeat it.
      if (context.latestAgentText !== null && mentionsHandle(context.latestAgentText, context.handle)) return null;
      return {
        title: thread.title,
        body: toastText(context.latestAgentText ?? '') || 'Finished working.',
        threadId: thread.id,
      };
    }
    case 'loop-guard': {
      // Later held Deliveries add to the same hold, so only the first one speaks.
      if (!thread || event.heldCount !== 1) return null;
      return {
        title: `Loop guard: ${thread.title}`,
        body: 'Other Agents keep messaging it. Reply in its thread to let Deliveries through.',
        threadId: thread.id,
      };
    }
    default:
      return null;
  }
}
