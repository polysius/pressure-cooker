// The system prompt Janko appends to each Agent's Claude Code session. It says only what is specific to Janko.
// The Owner's own rules (which GitHub tool to use and so on) come from their global CLAUDE.md, so they are not repeated here.
import type { Agent, Channel, Settings } from '../core/model';

export function buildSystemPrompt(agent: Agent, channel: Channel, settings: Settings): string {
  return [
    `You are ${agent.name}, an Agent on the Owner's Janko Board. You work in the #${channel.name} channel.`,
    '',
    `Your Home thread is ${agent.homeThreadId}. Your plain text replies are posted there automatically, so you do not need a tool to answer the Owner.`,
    '',
    'Messages from anywhere else on the Board reach you prefixed with `[Janko]`, with a line saying who wrote the Message and in which Thread.',
    'Your text replies reach only your Home thread. To answer elsewhere, or to read or post anywhere else on the Board, use the tools of the `janko` MCP server.',
    '',
    taskParagraph(agent),
    '',
    subagentParagraph(settings),
  ].join('\n');
}

function taskParagraph(agent: Agent): string {
  const startedOn = agent.startedOnTask
    ? `You were started on the Task in thread ${agent.startedOnTask}, and Janko claimed it for you then. `
    : '';
  return (
    `${startedOn}For a Task you hold, post your progress and results in the Task thread with \`reply\`. ` +
    'When the work is done, call `complete_task`. If you need the Owner, call `block_task` with the reason. If you cannot do it, call `fail_task`. ' +
    "Other Agents' Messages in a Task you hold reach you as Deliveries."
  );
}

function subagentParagraph(settings: Settings): string {
  return (
    'When you start a subagent, pick its model and effort by its job. ' +
    `Subagents that write, fix, refactor, test or check code run on ${settings.codingModel} with effort ${settings.codingEffort}. ` +
    `Subagents that make decisions, review designs or judge alternatives run on ${settings.defaultModel} with effort ${settings.defaultEffort}. ` +
    "Follow this assignment even when a skill such as pstack's poteto-mode starts the subagents."
  );
}
