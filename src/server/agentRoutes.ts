// The Agent routes. Processes belong to the Agent engine, which this file reaches only through AgentControl.
import { type Board, BoardError } from '../core/board';
import type { Agent, AgentId, ThreadId } from '../core/model';
import { patchAgentBody } from './schemas';
import type { Handler } from './server';

/** What the routes may ask of the Agent engine. Server tests stub it. */
export interface AgentControl {
  stop(agentId: AgentId): void;
  end(agentId: AgentId): void;
  /** Stops every process and holds Deliveries back. False, with nothing stopped, when an Agent is Working. */
  pause(): Promise<boolean>;
  resume(): void;
}

export interface RouteSpec {
  method: string;
  path: string;
  handler: Handler;
}

export function agentRoutes(board: Board, control: AgentControl): RouteSpec[] {
  function requireAgent(id: string): Agent {
    const agent = board.getAgent(id as AgentId);
    if (!agent) throw new BoardError('not-found', `No agent ${id}`);
    return agent;
  }

  return [
    {
      method: 'POST',
      path: '/api/agents/:id/stop',
      handler: (ctx) => {
        const agent = requireAgent(ctx.params.id ?? '');
        control.stop(agent.id);
        return { status: 200, body: board.getAgent(agent.id) };
      },
    },
    {
      method: 'POST',
      path: '/api/agents/:id/end',
      handler: (ctx) => {
        const agent = requireAgent(ctx.params.id ?? '');
        control.end(agent.id);
        return { status: 200, body: board.getAgent(agent.id) };
      },
    },
    {
      // The old process stops first, through the engine as End does, so none of its late output reaches the Thread.
      method: 'POST',
      path: '/api/threads/:id/fresh-session',
      handler: (ctx) => {
        if (ctx.caller.kind !== 'owner') throw new BoardError('forbidden', 'Only the Owner can start a fresh session.');
        const thread = board.getThread((ctx.params.id ?? '') as ThreadId);
        if (!thread) throw new BoardError('not-found', `No thread ${ctx.params.id}`);
        if (thread.kind !== 'agent') throw new BoardError('conflict', 'This Thread has no Agent.');
        control.end(thread.agentId);
        return { status: 200, body: board.startFreshSession(thread.id).thread };
      },
    },
    {
      method: 'PATCH',
      path: '/api/agents/:id',
      handler: async (ctx) => {
        const agent = requireAgent(ctx.params.id ?? '');
        const patch = await ctx.body(patchAgentBody);
        // The engine sees the change and applies it at the Agent's next Message.
        return { status: 200, body: board.setAgentChoice(agent.id, patch) };
      },
    },
  ];
}
