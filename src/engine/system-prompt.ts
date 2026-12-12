// The system prompt Pressure Cooker appends to each Agent's Claude Code session. It says only what is specific to Pressure Cooker.
// The Owner's own rules (which GitHub tool to use and so on) come from their global CLAUDE.md, so they are not repeated here.
import type { Agent, Channel, Settings, Thread } from '../core/model';

export function buildSystemPrompt(agent: Agent, thread: Thread, channel: Channel, settings: Settings): string {
  const folder = thread.kind === 'agent' ? ` You work in ${thread.folder}.` : '';
  return [
    `You are @${agent.name}, the Agent of the Thread "${thread.title}" (id ${thread.id}) in #${channel.name}, on the Owner's Pressure Cooker Board.${folder}`,
    '',
    'Your plain text replies are posted in your Thread automatically, so you do not need a tool to answer the Owner.',
    '',
    'Messages from anywhere else on the Board reach you prefixed with `[Pressure Cooker]`, with a line saying who wrote the Message and in which Thread.',
    'Your text replies reach only your own Thread. To answer elsewhere, or to read or post anywhere else on the Board, use the tools of the `janko` MCP server.',
    '',
    subagentParagraph(settings),
  ].join('\n');
}

function subagentParagraph(settings: Settings): string {
  return (
    'When you start a subagent, pick its model and effort by its job. ' +
    `Subagents that write, fix or refactor code, or run its tests, run on ${settings.codingModel} with effort ${settings.codingEffort}. ` +
    `Subagents that make decisions, review or check work, or judge alternatives run on ${settings.defaultModel} with effort ${settings.defaultEffort}. ` +
    // The Owner's pstack rules assign each pstack role its own model, and a pstack run keeps them.
    "When a skill you are running sets its subagents' models itself, as pstack's poteto-mode does, follow the skill instead."
  );
}
