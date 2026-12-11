// The stdio entry of the `janko` MCP server, started by Claude Code. Built to dist/mcp.cjs and run with plain Node.
// stdout belongs to the MCP protocol, so anything meant for a person goes to stderr.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { AgentId } from '../core/model';
import { BoardApi } from './api-client';
import { defaultGuestName, lazyGuestId } from './guest';
import { createJankoMcpServer, type Identity } from './server';

const DEFAULT_URL = 'http://127.0.0.1:4317';

/**
 * An Agent that Pressure Cooker started names itself in PRESSURE_COOKER_AGENT_ID. Any other Claude Code session is a Guest.
 * A Guest registers on its first tool call, so a Pressure Cooker that is not running yet does not stop this process:
 * the tools answer with an error until Pressure Cooker is up, and Claude Code keeps its other tools.
 */
function createApi(url: string): { api: BoardApi; who: Identity } {
  const agentId = process.env.PRESSURE_COOKER_AGENT_ID;
  if (agentId) return { api: new BoardApi(url, agentId), who: { kind: 'agent', id: agentId as AgentId } };
  const name = process.env.PRESSURE_COOKER_GUEST_NAME ?? defaultGuestName(process.cwd());
  return { api: new BoardApi(url, lazyGuestId(url, name)), who: { kind: 'guest' } };
}

async function main(): Promise<void> {
  const { api, who } = createApi(process.env.PRESSURE_COOKER_URL ?? DEFAULT_URL);
  await createJankoMcpServer(api, who).connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  console.error('The janko MCP server failed to start:', error instanceof Error ? error.message : error);
  process.exit(1);
});
