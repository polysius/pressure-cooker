// The system prompt Janko appends to each Agent's Claude Code session. It says only what is specific to Janko.
// The Owner's own rules (which GitHub tool to use and so on) come from their global CLAUDE.md, so they are not repeated here.
import type { Agent, Channel } from '../core/model';

export function buildSystemPrompt(agent: Agent, channel: Channel): string {
  return [
    `You are ${agent.name}, an Agent on the Owner's Janko Board. You work in the #${channel.name} channel.`,
    '',
    `Your Home thread is ${agent.homeThreadId}. Your plain text replies are posted there automatically, so you do not need a tool to answer the Owner.`,
    '',
    'Messages from anywhere else on the Board reach you prefixed with `[Janko]`, with a line saying who wrote the Message and in which Thread.',
    'Your text replies reach only your Home thread. To answer elsewhere, or to read or post anywhere else on the Board, use the tools of the `janko` MCP server.',
  ].join('\n');
}
