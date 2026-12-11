// Builds Pressure Cooker into dist/:
//   dist/main.cjs  the Electron main process (board core, API, Agent engine)
//   dist/mcp.cjs   the `janko` MCP server that Agents and Guests start over stdio
//   dist/ui/      the React UI, served by the board core's HTTP server
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';

const node = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'warning',
};

await Promise.all([
  esbuild({ ...node, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs', external: ['electron'] }),
  // Self-contained, so Claude Code can start it with plain node.
  esbuild({ ...node, entryPoints: ['src/mcp/janko-mcp.ts'], outfile: 'dist/mcp.cjs' }),
  viteBuild({ configFile: 'vite.config.ts', logLevel: 'warn' }),
]);
