// The Task routes. The Board decides who may do what, so these only parse, call it and shape the answer.
import { type Board, BoardError, type TaskThread } from '../core/board';
import type { AgentId, Author, ChannelId, Labels, ThreadId } from '../core/model';
import type { RouteSpec } from './agentRoutes';
import {
  assigneePatchBody,
  claimNextBody,
  convertToTaskBody,
  createTaskBody,
  createTasksBody,
  taskCommandBody,
  tasksQuery,
} from './schemas';

const asThreadId = (id: string | undefined) => (id ?? '') as ThreadId;

/** `label=key=value` in the query string. Every one must match. */
function parseLabelFilters(values: string[]): Labels {
  const labels: Record<string, string> = {};
  for (const value of values) {
    const at = value.indexOf('=');
    if (at <= 0) throw new BoardError('invalid', `label must look like key=value, not "${value}"`);
    labels[value.slice(0, at)] = value.slice(at + 1);
  }
  return labels;
}

function requireAgent(caller: Author): AgentId {
  if (caller.kind !== 'agent') throw new BoardError('forbidden', 'Only an Agent can claim Tasks.');
  return caller.agentId;
}

/** Resolves on the next Board event, after the Board has finished announcing it, or when `timeoutMs` passes or the client leaves. */
function nextBoardEvent(board: Board, timeoutMs: number, closed: Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, timeoutMs);
    // A claim is a write. Doing it inside the listener would announce its events ahead of the one still being announced.
    const unsubscribe = board.subscribe(() => setImmediate(done));
    void closed.then(done);
    function done() {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    }
  });
}

export function taskRoutes(board: Board): RouteSpec[] {
  /** The Task commands that move one Task, each with the reason it may carry. */
  const commands: Record<string, (id: ThreadId, actor: Author, reason: string | undefined) => TaskThread> = {
    complete: (id, actor) => board.completeTask(id, actor),
    fail: (id, actor, reason) => board.failTask(id, actor, reason ?? null),
    block: (id, actor, reason) => board.blockTask(id, actor, reason ?? ''),
    release: (id, actor) => board.releaseTask(id, actor),
    unblock: (id, actor) => board.unblockTask(id, actor),
    cancel: (id, actor) => board.cancelTask(id, actor),
    reopen: (id, actor) => board.reopenTask(id, actor),
  };

  const commandRoutes = Object.entries(commands).map(
    ([name, run]): RouteSpec => ({
      method: 'POST',
      path: `/api/tasks/:id/${name}`,
      handler: async (ctx) => {
        const { reason } = await ctx.optionalBody(taskCommandBody);
        return { status: 200, body: run(asThreadId(ctx.params.id), ctx.caller, reason) };
      },
    }),
  );

  return [
    {
      method: 'POST',
      path: '/api/tasks',
      handler: async (ctx) => {
        const { markdown, ...body } = await ctx.body(createTaskBody);
        const thread = board.createTask({ ...body, markdown: markdown ?? body.title, author: ctx.caller });
        return { status: 201, body: { thread, messages: board.listMessages(thread.id) } };
      },
    },
    {
      method: 'POST',
      path: '/api/tasks/batch',
      handler: async (ctx) => {
        const body = await ctx.body(createTasksBody);
        const tasks = board.createTasks({
          channelId: body.channelId,
          author: ctx.caller,
          tasks: body.tasks.map((task) => ({ ...task, markdown: task.markdown ?? task.title })),
        });
        return { status: 201, body: { tasks } };
      },
    },
    {
      method: 'POST',
      path: '/api/threads/:id/task',
      handler: async (ctx) => {
        const body = await ctx.body(convertToTaskBody);
        const thread = board.convertToTask(asThreadId(ctx.params.id), ctx.caller, body);
        return { status: 200, body: { thread, messages: board.listMessages(thread.id) } };
      },
    },
    {
      method: 'GET',
      path: '/api/tasks',
      handler: (ctx) => {
        const query = ctx.parseQuery(tasksQuery);
        const labels = parseLabelFilters(ctx.query.getAll('label'));
        const tasks = board.listTasks({ channelId: query.channel as ChannelId | undefined, state: query.state, labels });
        return { status: 200, body: { tasks } };
      },
    },
    {
      method: 'POST',
      path: '/api/tasks/claim-next',
      handler: async (ctx) => {
        const { labels, waitSeconds } = await ctx.body(claimNextBody);
        const agentId = requireAgent(ctx.caller);
        const deadline = Date.now() + waitSeconds * 1000;

        let gone = false;
        void ctx.closed.then(() => {
          gone = true;
        });
        // No await sits between a failed claim and the wait's subscription, so no Board event can slip between them.
        for (;;) {
          // A client that already left would never see the Task, and the Claim would strand it.
          if (gone) return { status: 200, body: { task: null } };
          const task = board.claimNextReady(agentId, { labels });
          const remaining = deadline - Date.now();
          if (task || remaining <= 0) return { status: 200, body: { task } };
          await nextBoardEvent(board, remaining, ctx.closed);
        }
      },
    },
    {
      method: 'POST',
      path: '/api/tasks/:id/claim',
      handler: (ctx) => ({ status: 200, body: board.claimTask(asThreadId(ctx.params.id), ctx.caller) }),
    },
    ...commandRoutes,
    {
      method: 'PATCH',
      path: '/api/tasks/:id',
      handler: async (ctx) => {
        const { assignee } = await ctx.body(assigneePatchBody);
        return { status: 200, body: board.setAssignee(asThreadId(ctx.params.id), ctx.caller, assignee) };
      },
    },
  ];
}
