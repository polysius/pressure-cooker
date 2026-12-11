// Which Board events the Owner hears about. Pure, so the rules can be tested without Electron.
import type { Agent, AgentStatus, BoardEvent, TaskState, ThreadId } from '../core/model';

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
  /** A `thread` event: the Task's state before the event. */
  previousTaskState: TaskState | null;
  /** An `agent` event: the Agent's latest text Message. */
  latestAgentText: string | null;
  /** A `loop-guard` event: the Agent whose Deliveries are held. */
  agent: Agent | null;
}

const BODY_LIMIT = 200;

/** One line of at most BODY_LIMIT characters, which is all a Windows toast shows. */
export function toastText(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length <= BODY_LIMIT ? oneLine : `${oneLine.slice(0, BODY_LIMIT - 1).trimEnd()}…`;
}

export function notificationFor(event: BoardEvent, context: NotificationContext): Notification | null {
  switch (event.type) {
    case 'agent': {
      const { agent } = event;
      // Only the step from Working to Idle: a Stop also gets here, but starting, ending and waking do not.
      if (context.previousAgentStatus !== 'working' || agent.status !== 'idle') return null;
      return {
        title: `${agent.name} is idle`,
        body: toastText(context.latestAgentText ?? '') || 'Finished working.',
        threadId: agent.homeThreadId,
      };
    }
    case 'thread': {
      const { thread } = event;
      if (thread.kind !== 'task' || thread.task.status.state !== 'blocked') return null;
      // A blocked Task is announced once, when it becomes blocked, not on each later change to its thread.
      if (context.previousTaskState === null || context.previousTaskState === 'blocked') return null;
      return {
        title: `Blocked: ${thread.title}`,
        body: toastText(thread.task.status.reason) || 'The Agent needs you.',
        threadId: thread.id,
      };
    }
    case 'loop-guard': {
      const { agent } = context;
      // Later held Deliveries add to the same hold, so only the first one speaks.
      if (!agent || event.heldCount !== 1) return null;
      return {
        title: `Loop guard holds ${agent.name}`,
        body: 'Other Agents keep messaging it. Reply in its thread to let Deliveries through.',
        threadId: agent.homeThreadId,
      };
    }
    default:
      return null;
  }
}
