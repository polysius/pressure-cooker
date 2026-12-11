// The Agent routes. Processes belong to the Agent engine, which this file reaches only through AgentControl.
import fs from 'node:fs';
import { resolveAgentChoice } from '../core/agent-choice';
import { type Board, BoardError } from '../core/board';
import { filesWrittenBy } from '../core/handoff';
import type { Agent, AgentId, ChannelId } from '../core/model';
import { createAgentBody, patchAgentBody } from './schemas';
import type { Handler } from './server';

/** What the routes may ask of the Agent engine. Server tests stub it. */
export interface AgentControl {
  stop(agentId: AgentId): void;
  end(agentId: AgentId): void;
}

export interface RouteSpec {
  method: string;
  path: string;
  handler: Handler;
}

function isDirectory(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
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
      path: '/api/agents',
      handler: async (ctx) => {
        const body = await ctx.body(createAgentBody);
        const channel = board.getChannel(body.channelId as ChannelId);
        if (!channel) throw new BoardError('not-found', `No channel ${body.channelId}`);

        const projectFolder = body.projectFolder ?? channel.projectFolder;
        if (projectFolder === null) {
          throw new BoardError('invalid', 'The agent needs a project folder, and the channel has none');
        }
        if (!isDirectory(projectFolder)) throw new BoardError('invalid', `Project folder does not exist: ${projectFolder}`);

        const { model, effort } = resolveAgentChoice(body, channel.starter, board.getSettings());

        // With `startedOnTask` the Board claims the Task in the same transaction, so a Task that is not Ready,
        // or that is assigned to someone else, refuses the whole request and no Agent is created.
        const agent = board.createAgent({
          name: body.name,
          channelId: channel.id,
          projectFolder,
          model,
          effort,
          startedOnTask: body.startedOnTask,
          handedOffFrom: body.handedOffFrom,
        });
        // The engine starts the Agent when it sees this Message's Delivery.
        board.postMessage({ threadId: agent.homeThreadId, author: { kind: 'owner' }, body: { kind: 'text', markdown: body.brief } });
        return { status: 201, body: agent };
      },
    },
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
      // What the Hand off form pre-fills from: the Agent's folder and the files it wrote.
      method: 'GET',
      path: '/api/agents/:id/handoff',
      handler: (ctx) => {
        const agent = requireAgent(ctx.params.id ?? '');
        const files = filesWrittenBy(board.listMessages(agent.homeThreadId));
        return { status: 200, body: { projectFolder: agent.projectFolder, files } };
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
