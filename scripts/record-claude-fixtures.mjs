// Records real headless `claude -p` stream-json sessions into test/fixtures/claude/.
// The fixtures are the oracle for src/engine/protocol.ts and for test/fake-claude.mjs (see ADR 0002:
// the stdin format is documented only through the Agent SDK, so re-record after a Claude Code update).
//
// Usage: node scripts/record-claude-fixtures.mjs [background-subagent]
// With a scenario name it records only that scenario, so one fixture can be refreshed without rewriting the others.
// It runs on the Owner's own login with haiku and sonnet and costs a few cents of plan usage.
// Recordings keep only the lines and fields the engine reads, because the raw output holds local paths,
// plugin and MCP server lists, usage data and hook output.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scrubLocalPaths } from './scrub-local-paths.mjs';

const claudeCommand = process.env.PRESSURE_COOKER_CLAUDE_COMMAND ?? 'claude';
const fixturesDir = path.resolve('test/fixtures/claude');
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-record-'));
fs.mkdirSync(fixturesDir, { recursive: true });

function cleanEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(CLAUDE|ANTHROPIC)/.test(key)) continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

const pick = (object, keys) => Object.fromEntries(keys.filter((k) => k in object).map((k) => [k, object[k]]));

const keepers = {
  system: (m) => {
    if (m.subtype === 'init') return pick(m, ['type', 'subtype', 'session_id', 'model', 'permissionMode']);
    // The list of running background tasks. Only the ids and descriptions are kept, as the raw lines hold local details.
    if (m.subtype === 'background_tasks_changed') {
      return { type: m.type, subtype: m.subtype, tasks: m.tasks.map((task) => pick(task, ['task_id', 'description'])) };
    }
    return null;
  },
  assistant: (m) => ({ ...pick(m, ['type', 'session_id', 'parent_tool_use_id', 'error']), message: pick(m.message, ['role', 'content']) }),
  // isReplay marks the echo of a message read from stdin (--replay-user-messages): claude's acknowledgment.
  user: (m) => ({ ...pick(m, ['type', 'session_id', 'parent_tool_use_id', 'isReplay']), message: m.message }),
  result: (m) => pick(m, ['type', 'subtype', 'is_error', 'result', 'session_id', 'num_turns', 'api_error']),
  control_response: (m) => m,
};

function startSession({ name, model, effort, resume, env }) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages', '--model', model, '--permission-mode', 'bypassPermissions'];
  if (effort) args.push('--effort', effort);
  if (resume) args.push('--resume', resume);
  const child = spawn(claudeCommand, args, { cwd: workDir, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = [];
  const waiters = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const raw = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!raw) continue;
      const message = JSON.parse(raw);
      const kept = keepers[message.type]?.(message);
      if (kept) lines.push({ dir: 'out', message: kept });
      for (const waiter of [...waiters]) {
        if (waiter.matches(message)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(message);
        }
      }
    }
  });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));

  return {
    send(message) {
      lines.push({ dir: 'in', message });
      child.stdin.write(JSON.stringify(message) + '\n');
    },
    say(text) {
      this.send({ type: 'user', message: { role: 'user', content: text } });
    },
    waitFor(matches, ms = 120_000) {
      return new Promise((resolve, reject) => {
        waiters.push({ matches, resolve });
        setTimeout(() => reject(new Error(`${name}: timed out`)), ms).unref();
      });
    },
    /** Like waitFor, but gives null instead of failing: for asking "does anything more come?". */
    waitForOrNull(matches, ms) {
      return new Promise((resolve) => {
        waiters.push({ matches, resolve });
        setTimeout(() => resolve(null), ms).unref();
      });
    },
    async finish() {
      child.stdin.end();
      const code = await exited;
      lines.push({ dir: 'exit', code });
      const file = path.join(fixturesDir, `${name}.jsonl`);
      fs.writeFileSync(file, scrubLocalPaths(lines.map((l) => JSON.stringify(l)).join('\n') + '\n'));
      console.log(`wrote ${lines.length} lines to ${path.relative(process.cwd(), file)}`);
    },
  };
}

const isResult = (m) => m.type === 'result';
const isToolUse = (m) => m.type === 'assistant' && m.message.content.some((c) => c.type === 'tool_use');

// A background subagent: the turn ends while it runs, and claude starts a turn of its own when it finishes.
async function recordBackgroundSubagent() {
  const session = startSession({ name: 'background-subagent', model: 'sonnet', effort: 'low', env: cleanEnv() });
  session.say(
    'Start one background subagent with the Agent tool (subagent_type general-purpose, run_in_background true) whose whole job is to run the Bash command `sleep 20` and then reply SUBDONE. As soon as it is launched, reply STARTED and end your turn. When it finishes, reply FINISHED.',
  );
  await session.waitFor(isResult, 120_000);
  // The turn that claude starts on its own when the subagent is done.
  await session.waitForOrNull(isResult, 120_000);
  await session.finish();
}

if (process.argv[2] === 'background-subagent') {
  await recordBackgroundSubagent();
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  process.exit(0);
}

// One turn, a message written mid-turn, an interrupt that keeps the process alive.
const basic = startSession({ name: 'basic', model: 'haiku', env: cleanEnv() });
basic.say('Reply with exactly: PONG');
const first = await basic.waitFor(isResult);
basic.say('Use the Bash tool to run `sleep 6 && echo done`, then tell me what it printed.');
await basic.waitFor(isToolUse);
basic.say('Also, after that, say BANANA.');
await basic.waitFor(isResult);
basic.say('Use the Bash tool to run `sleep 30 && echo late`, then report.');
await basic.waitFor(isToolUse);
basic.send({ type: 'control_request', request_id: 'req_interrupt_1', request: { subtype: 'interrupt' } });
await basic.waitFor(isResult, 30_000);
basic.say('Reply with exactly: ALIVE');
await basic.waitFor(isResult);
await basic.finish();

// Two messages written back to back while the first is still being answered: do they become two turns?
const backToBack = startSession({ name: 'back-to-back', model: 'haiku', env: cleanEnv() });
backToBack.say('Reply with exactly: ONE');
backToBack.say('Reply with exactly: TWO');
await backToBack.waitFor(isResult);
await backToBack.waitForOrNull(isResult, 20_000);
await backToBack.finish();

// A message written during a tool step, and then an interrupt: is the unread message answered, echoed or dropped?
const queuedThenInterrupted = startSession({ name: 'interrupt-with-queued', model: 'haiku', env: cleanEnv() });
queuedThenInterrupted.say('Use the Bash tool to run `sleep 30 && echo late`, then report.');
await queuedThenInterrupted.waitFor(isToolUse);
queuedThenInterrupted.say('Also say QUEUED.');
queuedThenInterrupted.send({ type: 'control_request', request_id: 'req_interrupt_2', request: { subtype: 'interrupt' } });
await queuedThenInterrupted.waitFor(isResult, 30_000);
await queuedThenInterrupted.waitForOrNull(isResult, 20_000);
await queuedThenInterrupted.finish();

// The same session resumed on another model.
const resumed = startSession({ name: 'resume-other-model', model: 'sonnet', resume: first.session_id, env: cleanEnv() });
resumed.say('In one short line: what was the first thing I asked you to reply with in this session?');
await resumed.waitFor(isResult);
await resumed.finish();

// No sign-in: an empty config folder stands in for an expired login.
const emptyConfig = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-signed-out-'));
const signedOut = startSession({ name: 'signed-out', model: 'haiku', env: cleanEnv({ CLAUDE_CONFIG_DIR: emptyConfig }) });
signedOut.say('hi');
await signedOut.waitFor(isResult, 30_000);
await signedOut.finish();

await recordBackgroundSubagent();

fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
fs.rmSync(emptyConfig, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
