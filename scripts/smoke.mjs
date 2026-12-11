// Launches the built Electron app against a throwaway data folder and checks that it starts.
// Usage: npm run build && node scripts/smoke.mjs
// Prints each structured log line from the main process and exits non-zero if startup fails.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import electronPath from 'electron';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-smoke-'));
// The root folder is scratch too, so the run never makes folders in the Owner's home.
const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-smoke-root-'));
// Port 0 picks a free port, so the smoke run never clashes with a Pressure Cooker the Owner has open.
const env = { ...process.env, PRESSURE_COOKER_DATA_DIR: dataDir, PRESSURE_COOKER_ROOT: rootDir, PRESSURE_COOKER_PORT: '0' };
// Inside another Electron app (such as the Claude desktop app) this would make Electron act as plain Node.
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, ['.'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
const seen = new Map();

const timeout = setTimeout(() => finish('timed out waiting for pressure-cooker.ready'), 30_000);

child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  for (const line of chunk.split('\n')) {
    if (!line.trim()) continue;
    console.log(line);
    try {
      const entry = JSON.parse(line);
      seen.set(entry.event, entry);
    } catch {
      // Electron and Chromium print plain-text lines too.
    }
  }
  if (seen.has('pressure-cooker.ready')) void checkApi().then(finish);
});
child.on('exit', (code) => finish(`Electron exited early with code ${code}`));

// The Board opened and the API answers: health is up and the state has the Board's collections.
async function checkApi() {
  const { url } = seen.get('pressure-cooker.ready');
  try {
    const health = await (await fetch(`${url}/api/health`)).json();
    if (health.ok !== true) return `/api/health returned ${JSON.stringify(health)}`;
    const state = await (await fetch(`${url}/api/state`)).json();
    if (!Array.isArray(state.channels)) return '/api/state has no channels list';
    const general = state.channels.find((channel) => channel.name === 'general');
    if (!general) return '/api/state has no #general';
    if (!fs.statSync(path.join(rootDir, general.folderName), { throwIfNoEntry: false })?.isDirectory()) {
      return `#general has no folder at ${path.join(rootDir, general.folderName)}`;
    }
    return await checkMcpBundle(url);
  } catch (error) {
    return `API request failed: ${error}`;
  }
}

// The built MCP bundle, started with plain node the way Claude Code starts it, lists the channels as a Guest.
async function checkMcpBundle(url) {
  const channelName = 'smoke-channel';
  await fetch(`${url}/api/channels`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: channelName }),
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/mcp.cjs'],
    env: { ...env, PRESSURE_COOKER_URL: url, PRESSURE_COOKER_GUEST_NAME: 'smoke-guest' },
  });
  const client = new Client({ name: 'smoke', version: '1.0.0' });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: 'list_channels', arguments: {} });
    const text = result.content.map((part) => part.text).join('\n');
    console.log(`mcp list_channels: ${text}`);
    return result.isError || !text.includes(`#${channelName}`) ? `dist/mcp.cjs did not list #${channelName}: ${text}` : null;
  } catch (error) {
    return `dist/mcp.cjs failed: ${error}`;
  } finally {
    await client.close().catch(() => {});
  }
}

let finished = false;
async function finish(failure) {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  child.removeAllListeners('exit');
  if (child.exitCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  }
  // Electron's helper processes can hold the folder for a moment after the main process exits.
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  if (failure) {
    console.error(`SMOKE FAILED: ${failure}`);
    process.exit(1);
  }
  console.log('SMOKE OK');
  process.exit(0);
}
