// A stand-in for `claude -p` in stream-json mode, so the Agent engine can be tested without using the Owner's plan.
// Its stdout lines have the same shapes as the real recordings in test/fixtures/claude/,
// and test/engine/fake-claude.test.ts holds it to them.
//
// Each user message is a turn. Directives in the message script the turn:
//   [tool <ms>]      a Bash step that takes <ms>; messages written meanwhile are read after it and answered in the same turn
//   [bg <ms>]        (may repeat) launch a background subagent that finishes after <ms>. The turn replies and ends while it runs. When it
//                    finishes, claude starts a turn of its own, with no message from stdin, that says "background task finished"
//   [wake-delay <ms>] with [bg]: the finished task's own turn starts <ms> later, which holds the waking window open
//   [write <path>]   a Write tool call for <path>
//   [edit <path>]    an Edit tool call for <path>
//   [helper-open]    a subagent that starts a Bash call and returns before that call has a result
//   [signed-out]     answer like a claude with no sign-in
//   [exit <code>]    exit at once with <code>
//   [deaf]           ignore an interrupt during this turn, to test Stop's fallback of killing the process
//   [solo]           messages written during this turn's tool step wait and become turns of their own, and the
//                    next turn starts only after a short pause, as it would behind a slow model
//   [drop]           messages written during this turn's tool step are never read, as if claude had lost them
//   [odd-echo]       echo this message in a shape the runner does not know, as a claude update might
//   [swallow]        read this message and do nothing with it: no echo, no turn
//   [stderr <text>]  write <text> to stderr
//   [stderr-lines N] write N lines to stderr, "line 1" to "line N"
// The reply is "ok: <message>", plus " | also: <message>" for each message written mid-turn.
//
// Like `claude -p --replay-user-messages`, it echoes each message on stdout when it reads it: right after the
// turn's init for the message that starts a turn, and after the tool step for messages written during one.
// A message that is not written during a tool step starts its own turn once the current one has replied.
// An interrupt ends the turn at once, and messages written during its tool step then start their own turns.
//
// FAKE_CLAUDE_LOG=<file> appends one JSON line when the process starts (argv, cwd, the names of
// CLAUDE*, ANTHROPIC* and PRESSURE_COOKER* variables it was given) and one per stdin line.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import readline from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const argv = process.argv.slice(2);
const flag = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};

const sessionId = flag('--resume') ?? randomUUID();
const model = flag('--model') ?? 'fake-default-model';
const permissionMode = flag('--permission-mode') ?? 'default';

const logFile = process.env.FAKE_CLAUDE_LOG;
function log(entry) {
  if (logFile) fs.appendFileSync(logFile, JSON.stringify({ pid: process.pid, ...entry }) + '\n');
}
log({
  kind: 'start',
  argv,
  cwd: process.cwd(),
  envNames: Object.keys(process.env).filter((name) => /^(CLAUDE|ANTHROPIC|PRESSURE_COOKER)/.test(name)),
});

const emit = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const conversation = (type, content, extra = {}) =>
  emit({ type, session_id: sessionId, parent_tool_use_id: null, ...extra, message: { role: type, content } });
const result = ({ isError, text, subtype = 'success', apiError }) =>
  emit({ type: 'result', subtype, is_error: isError, result: text, session_id: sessionId, num_turns: 1, ...(apiError ? { api_error: apiError } : {}) });

let toolCounter = 0;
const nextToolId = () => `toolu_fake_${++toolCounter}`;

/** The background tasks still running. Claude prints the whole list each time it changes. */
const backgroundTasks = [];
const emitBackgroundTasks = () =>
  emit({ type: 'system', subtype: 'background_tasks_changed', tasks: backgroundTasks.map(({ task_id, description }) => ({ task_id, description })) });

/** What claude prints when it reads a message from stdin. */
// Real claude echoes a slash command as markup, not as written (recorded with claude 2.1.341).
function echoText(text) {
  if (text.includes('[odd-echo]')) return `<unknown-shape>${text}</unknown-shape>`;
  const command = text.trim().match(/^(\/\S+)\s*([\s\S]*)$/);
  if (!command) return text;
  const [, name, args] = command;
  return `<command-message>${name.slice(1)}</command-message>\n<command-name>${name}</command-name>\n<command-args>${args}</command-args>`;
}
const echo = (text) => conversation('user', echoText(text), { isReplay: true });

let currentTurn = null;
/** Messages from stdin, and WAKE for a turn that claude starts by itself. */
const inbox = [];
const WAKE = Symbol('wake');

async function runTurn(text) {
  const turn = {
    midTurn: [],
    abort: new AbortController(),
    deaf: text.includes('[deaf]'),
    solo: text.includes('[solo]'),
    drop: text.includes('[drop]'),
    inToolStep: false,
  };
  currentTurn = turn;
  emit({ type: 'system', subtype: 'init', session_id: sessionId, model, permissionMode });
  echo(text);

  for (const [, stderrText] of text.matchAll(/\[stderr ([^\]]+)\]/g)) fs.writeSync(2, stderrText + '\n');
  const stderrLines = text.match(/\[stderr-lines (\d+)\]/);
  for (let n = 1; n <= Number(stderrLines?.[1] ?? 0); n += 1) fs.writeSync(2, `line ${n}\n`);

  const exit = text.match(/\[exit (\d+)\]/);
  if (exit) process.exit(Number(exit[1]));

  if (text.includes('[signed-out]')) {
    const notice = 'Not logged in · Please run /login';
    conversation('assistant', [{ type: 'text', text: notice }], { error: 'authentication_failed' });
    result({ isError: true, text: notice, apiError: 'no_credential' });
    return;
  }

  for (const [, verb, filePath] of text.matchAll(/\[(write|edit) ([^\]]+)\]/g)) {
    const id = nextToolId();
    const input = verb === 'write' ? { file_path: filePath, content: 'fake' } : { file_path: filePath, old_string: 'a', new_string: 'b' };
    conversation('assistant', [{ type: 'tool_use', id, name: verb === 'write' ? 'Write' : 'Edit', input }]);
    conversation('user', [{ tool_use_id: id, type: 'tool_result', content: `updated ${filePath}`, is_error: false }]);
  }

  if (text.includes('[helper-open]')) {
    const parentId = nextToolId();
    conversation('assistant', [{ type: 'tool_use', id: parentId, name: 'Agent', input: { description: 'helper', subagent_type: 'general-purpose', prompt: 'look' } }]);
    const childId = nextToolId();
    conversation('assistant', [{ type: 'tool_use', id: childId, name: 'Bash', input: { command: 'echo hi' } }], { parent_tool_use_id: parentId });
    conversation('user', [{ tool_use_id: parentId, type: 'tool_result', content: 'helper stopped', is_error: true }]);
  }

  const tool = text.match(/\[tool (\d+)\]/);
  if (tool) {
    const id = nextToolId();
    conversation('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: `sleep ${tool[1]}ms` } }]);
    turn.inToolStep = true;
    try {
      await sleep(Number(tool[1]), undefined, { signal: turn.abort.signal });
    } catch {
      turn.inToolStep = false;
      conversation('user', [{ type: 'tool_result', content: "The user doesn't want to proceed with this tool use.", is_error: true, tool_use_id: id }]);
      conversation('user', [{ type: 'text', text: '[Request interrupted by user]' }]);
      result({ isError: true, text: '', subtype: 'error_during_execution' });
      // Messages written during the step were never read, so they start turns of their own.
      if (!turn.drop) inbox.unshift(...turn.midTurn);
      return;
    }
    turn.inToolStep = false;
    conversation('user', [{ tool_use_id: id, type: 'tool_result', content: 'done', is_error: false }]);
    if (turn.drop) turn.midTurn.length = 0;
    for (const message of turn.midTurn) echo(message);
  }

  const wakeDelayMs = Number(text.match(/\[wake-delay (\d+)\]/)?.[1] ?? 0);
  for (const [, ms] of text.matchAll(/\[bg (\d+)\]/g)) launchBackgroundTask(Number(ms), wakeDelayMs);

  const reply = [`ok: ${text}`, ...turn.midTurn.map((message) => `also: ${message}`)].join(' | ');
  conversation('assistant', [{ type: 'text', text: reply }]);
  result({ isError: false, text: reply });
}

/** Claude's own Agent tool call, the task it starts, and the moment the task is done. The turn goes on without waiting for it. */
function launchBackgroundTask(ms, wakeDelayMs) {
  const toolUseId = nextToolId();
  const taskId = `task_fake_${toolUseId}`;
  const description = `background task ${ms}ms`;
  conversation('assistant', [
    { type: 'tool_use', id: toolUseId, name: 'Agent', input: { description, subagent_type: 'general-purpose', run_in_background: true, prompt: 'wait' } },
  ]);
  emit({ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId, task_type: 'local_agent', is_backgrounded: true, description });
  backgroundTasks.push({ task_id: taskId, description });
  emitBackgroundTasks();
  conversation('user', [{ tool_use_id: toolUseId, type: 'tool_result', content: [{ type: 'text', text: 'Async agent launched successfully.' }], is_error: false }]);

  setTimeout(() => {
    // The subagent's own steps, which claude prints with the id of the call that started it. Its text is printed too.
    const subagentToolId = nextToolId();
    const subagentLine = (type, content) => conversation(type, content, { parent_tool_use_id: toolUseId });
    subagentLine('assistant', [{ type: 'tool_use', id: subagentToolId, name: 'Bash', input: { command: `sleep ${ms}` } }]);
    subagentLine('user', [{ tool_use_id: subagentToolId, type: 'tool_result', content: '(Bash completed with no output)', is_error: false }]);
    subagentLine('assistant', [{ type: 'text', text: 'SUBDONE' }]);
    emit({ type: 'system', subtype: 'task_notification', task_id: taskId, tool_use_id: toolUseId, status: 'completed', summary: description });
    backgroundTasks.splice(0, backgroundTasks.length, ...backgroundTasks.filter((task) => task.task_id !== taskId));
    emitBackgroundTasks();
    // The finished task wakes claude: it starts a turn by itself, after any turn that is running now.
    setTimeout(() => {
      inbox.push(WAKE);
      pump();
    }, wakeDelayMs);
  }, ms);
}

/** The turn claude starts on its own when a background task finishes. Nothing was written to stdin for it. */
async function runWakeTurn() {
  currentTurn = { midTurn: [], abort: new AbortController(), deaf: false, solo: false, drop: false, inToolStep: false };
  emit({ type: 'system', subtype: 'init', session_id: sessionId, model, permissionMode });
  conversation('assistant', [{ type: 'text', text: 'background task finished' }]);
  result({ isError: false, text: 'background task finished' });
}

const SOLO_GAP_MS = 2000;

let running = Promise.resolve();
function pump() {
  if (currentTurn || inbox.length === 0) return;
  const next = inbox.shift();
  const turn = next === WAKE ? runWakeTurn() : runTurn(next);
  running = turn.finally(async () => {
    if (next !== WAKE && next.includes('[solo]')) await sleep(SOLO_GAP_MS);
    currentTurn = null;
    pump();
  });
}

// Only a tool step is a place where claude reads another message. Anywhere else the message waits for its own turn.
function accept(text) {
  if (currentTurn?.inToolStep && !currentTurn.solo) {
    currentTurn.midTurn.push(text);
    return;
  }
  inbox.push(text);
  pump();
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  if (!line.trim()) return;
  log({ kind: 'stdin', line });
  const message = JSON.parse(line);
  if (message.type === 'control_request' && message.request?.subtype === 'interrupt') {
    if (currentTurn?.deaf) return;
    emit({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { still_queued: [] } } });
    currentTurn?.abort.abort();
    return;
  }
  if (message.type !== 'user') return;
  const text = typeof message.message.content === 'string' ? message.message.content : JSON.stringify(message.message.content);
  if (text.includes('[swallow]')) return;
  accept(text);
});
input.on('close', async () => {
  await running;
  process.exit(0);
});
