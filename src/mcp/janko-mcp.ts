// The stdio entry of the Janko MCP server, started by Claude Code. Built to dist/mcp.cjs and run with plain Node.
// stdout belongs to the MCP protocol, so anything meant for a person goes to stderr.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import path from 'node:path';
import type { AgentId } from '../core/model';
import { JankoApi } from './api-client';
import { createJankoMcpServer, type Identity } from './server';

const DEFAULT_URL = 'http://127.0.0.1:4317';

/** An Agent that Janko started names itself in JANKO_AGENT_ID. Any other Claude Code session is a Guest. */
async function resolveIdentity(url: string): Promise<Identity> {
  const agentId = process.env.JANKO_AGENT_ID;
  if (agentId) return { kind: 'agent', id: agentId as AgentId };
  const name = process.env.JANKO_GUEST_NAME ?? `guest-${path.basename(process.cwd())}`;
  const guest = await JankoApi.registerGuest(url, name);
  return { kind: 'guest', id: guest.id };
}

async function main(): Promise<void> {
  const url = process.env.JANKO_URL ?? DEFAULT_URL;
  const who = await resolveIdentity(url);
  const server = createJankoMcpServer(new JankoApi(url, who.id), who);
  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  console.error('Janko MCP server failed to start:', error instanceof Error ? error.message : error);
  process.exit(1);
});
