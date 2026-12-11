// Launches the built Electron app against a throwaway data folder and checks that it starts.
// Usage: npm run build && node scripts/smoke.mjs
// Prints each structured log line from the main process and exits non-zero if startup fails.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'janko-smoke-'));
// Port 0 picks a free port, so the smoke run never clashes with a Janko the Owner has open.
const env = { ...process.env, JANKO_DATA_DIR: dataDir, JANKO_PORT: '0' };
// Inside another Electron app (such as the Claude desktop app) this would make Electron act as plain Node.
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, ['.'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
const seen = new Map();

const timeout = setTimeout(() => finish('timed out waiting for janko.ready'), 30_000);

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
  if (seen.has('janko.ready')) void checkApi().then(finish);
});
child.on('exit', (code) => finish(`Electron exited early with code ${code}`));

// The Board opened and the API answers: health is up and the state has the Board's collections.
async function checkApi() {
  const { url } = seen.get('janko.ready');
  try {
    const health = await (await fetch(`${url}/api/health`)).json();
    if (health.ok !== true) return `/api/health returned ${JSON.stringify(health)}`;
    const state = await (await fetch(`${url}/api/state`)).json();
    if (!Array.isArray(state.channels)) return '/api/state has no channels list';
    return null;
  } catch (error) {
    return `API request failed: ${error}`;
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
  if (failure) {
    console.error(`SMOKE FAILED: ${failure}`);
    process.exit(1);
  }
  console.log('SMOKE OK');
  process.exit(0);
}
