import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { echoMatches, encodeInterrupt, encodeUserMessage, parseOutputLine, streamJsonArgs, type ClaudeOutput } from '../../src/engine/protocol';

type FixtureLine = { dir: 'in'; message: unknown } | { dir: 'out'; message: unknown } | { dir: 'exit'; code: number };

function readFixture(name: string): FixtureLine[] {
  const file = path.join(import.meta.dirname, '..', 'fixtures', 'claude', `${name}.jsonl`);
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as FixtureLine);
}

function outputsOf(name: string): ClaudeOutput[] {
  return readFixture(name).flatMap((line) => (line.dir === 'out' ? parseOutputLine(JSON.stringify(line.message)) : []));
}

describe('parsing real claude output', () => {
  test('a session with a plain reply, a tool step with a mid-turn message, an interrupt and a reply after it', () => {
    const outputs = outputsOf('basic');
    const kinds = outputs.map((o) => o.kind);
    // Each message claude reads is echoed after the turn's init. The one written mid-turn is read after the tool step.
    expect(kinds).toEqual([
      'turn-started', 'message-consumed', 'text', 'turn-ended',
      'turn-started', 'message-consumed', 'tool-use', 'tool-result', 'message-consumed', 'text', 'turn-ended',
      'turn-started', 'message-consumed', 'tool-use', 'tool-result', 'turn-ended',
      'turn-started', 'message-consumed', 'text', 'turn-ended',
    ]);

    // An echo is never a reply.
    const consumed = outputs.flatMap((o) => (o.kind === 'message-consumed' ? [o.text] : []));
    expect(consumed).toEqual([
      'Reply with exactly: PONG',
      'Use the Bash tool to run `sleep 6 && echo done`, then tell me what it printed.',
      'Also, after that, say BANANA.',
      'Use the Bash tool to run `sleep 30 && echo late`, then report.',
      'Reply with exactly: ALIVE',
    ]);

    const texts = outputs.flatMap((o) => (o.kind === 'text' ? [o.text] : []));
    expect(texts[0]).toBe('PONG');
    // The message written mid-turn was answered in the same turn, after the tool step.
    expect(texts[1]).toContain('BANANA');
    expect(texts[2]).toBe('ALIVE');

    const toolUse = outputs.find((o) => o.kind === 'tool-use');
    expect(toolUse).toMatchObject({ name: 'Bash', input: { command: 'sleep 6 && echo done' } });
    const toolResults = outputs.filter((o) => o.kind === 'tool-result');
    expect(toolResults[0]).toMatchObject({ output: 'done', isError: false });
    // The interrupted step's result is an error, and so is the turn it ends.
    expect(toolResults[1]).toMatchObject({ isError: true });
    const turnEnds = outputs.filter((o) => o.kind === 'turn-ended');
    expect(turnEnds.map((o) => o.isError)).toEqual([false, false, true, false]);
  });

  test('every turn of one process reports the same session id', () => {
    const sessions = new Set(outputsOf('basic').flatMap((o) => (o.kind === 'turn-started' ? [o.sessionId] : [])));
    expect(sessions.size).toBe(1);
  });

  test('resuming on another model keeps the session and reports the new model', () => {
    const basicSession = outputsOf('basic').find((o) => o.kind === 'turn-started');
    const resumed = outputsOf('resume-other-model').find((o) => o.kind === 'turn-started');
    expect(resumed).toMatchObject({ sessionId: basicSession?.kind === 'turn-started' ? basicSession.sessionId : 'missing' });
    expect(resumed?.kind === 'turn-started' && resumed.model).toMatch(/sonnet/);
  });

  test('a missing sign-in is reported as its own output, not as a reply', () => {
    const kinds = outputsOf('signed-out').map((o) => o.kind);
    expect(kinds).toEqual(['turn-started', 'message-consumed', 'sign-in-failed', 'turn-ended']);
  });

  test('two messages written back to back become two turns, each echoed after its own init', () => {
    const kinds = outputsOf('back-to-back').map((o) => o.kind);
    expect(kinds).toEqual([
      'turn-started', 'message-consumed', 'text', 'turn-ended',
      'turn-started', 'message-consumed', 'text', 'turn-ended',
    ]);
  });

  test('a message written during a tool step is not lost by an interrupt: it starts its own turn', () => {
    const kinds = outputsOf('interrupt-with-queued').map((o) => o.kind);
    expect(kinds).toEqual([
      'turn-started', 'message-consumed', 'tool-use', 'tool-result', 'turn-ended',
      'turn-started', 'message-consumed', 'text', 'turn-ended',
    ]);
  });

  test('a background subagent is a list of tasks that empties before claude starts a turn of its own', () => {
    const outputs = outputsOf('background-subagent');
    expect(outputs.map((o) => (o.kind === 'background-tasks' ? `${o.kind}:${o.tasks.length}` : o.kind))).toEqual([
      'turn-started', 'message-consumed', 'tool-use', 'background-tasks:1', 'tool-result', 'text', 'turn-ended',
      // The subagent's tool call and its result are recorded; its text is not.
      'subagent-tool-use', 'subagent-tool-result',
      'background-tasks:0', 'turn-started', 'text', 'turn-ended',
    ]);
    const [launched] = outputs.flatMap((o) => (o.kind === 'background-tasks' ? [o.tasks] : []));
    expect(launched).toEqual([{ id: expect.stringMatching(/\S/), description: 'Run sleep 20' }]);
    expect(outputs.filter((o) => o.kind.startsWith('subagent-'))).toEqual([
      { kind: 'subagent-tool-use', toolUseId: expect.stringMatching(/\S/), name: 'Bash', input: { command: 'sleep 20' }, parentToolUseId: expect.stringMatching(/\S/) },
      { kind: 'subagent-tool-result', toolUseId: expect.stringMatching(/\S/), output: '(Bash completed with no output)', isError: false },
    ]);
    const [use, result] = outputs.filter((o) => o.kind.startsWith('subagent-'));
    expect(result).toMatchObject({ toolUseId: (use as { toolUseId: string }).toolUseId });
    // The turn that claude starts on its own has no echo, because nothing was written to stdin for it.
    expect(outputs.filter((o) => o.kind === 'message-consumed')).toHaveLength(1);
  });

  test('task events that also fire for foreground steps give no output', () => {
    const foreground = { type: 'system', subtype: 'task_started', task_id: 't1', is_backgrounded: false, task_type: 'local_bash' };
    expect(parseOutputLine(JSON.stringify(foreground))).toEqual([]);
    expect(parseOutputLine(JSON.stringify({ ...foreground, subtype: 'task_notification', status: 'completed' }))).toEqual([]);
    expect(parseOutputLine(JSON.stringify({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'a' }] }))).toEqual([
      { kind: 'background-tasks', tasks: [{ id: 'a', description: '' }] },
    ]);
  });

  test('resuming a session does not replay its old messages', () => {
    const consumed = outputsOf('resume-other-model').filter((o) => o.kind === 'message-consumed');
    expect(consumed).toHaveLength(1);
  });

  test('an echo with its content as text blocks gives the joined text, and a user line that is not an echo gives nothing', () => {
    const blocks = { type: 'user', isReplay: true, message: { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] } };
    expect(parseOutputLine(JSON.stringify(blocks))).toEqual([{ kind: 'message-consumed', text: 'ab' }]);
    const interruptNotice = { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } };
    expect(parseOutputLine(JSON.stringify(interruptNotice))).toEqual([]);
  });

  test('lines that are not JSON, unknown line types and subagent steps give no output', () => {
    expect(parseOutputLine('not json')).toEqual([]);
    expect(parseOutputLine(JSON.stringify({ type: 'rate_limit_event' }))).toEqual([]);
    const subagentStep = {
      type: 'assistant',
      parent_tool_use_id: 'toolu_parent',
      message: { role: 'assistant', content: [{ type: 'text', text: 'inner work' }] },
    };
    expect(parseOutputLine(JSON.stringify(subagentStep))).toEqual([]);
  });

  test('tool results given as content blocks are joined into text', () => {
    const line = {
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }] },
    };
    expect(parseOutputLine(JSON.stringify(line))).toEqual([{ kind: 'tool-result', toolUseId: 't1', output: 'a\nb', isError: false }]);
  });
});

describe('writing to claude', () => {
  test('user messages and interrupts match what the real process accepted', () => {
    const sent = readFixture('basic').flatMap((line) => (line.dir === 'in' ? [line.message] : []));
    expect(JSON.parse(encodeUserMessage('Reply with exactly: PONG'))).toEqual(sent[0]);
    expect(JSON.parse(encodeInterrupt('req_interrupt_1'))).toEqual(sent.find((m) => JSON.stringify(m).includes('control_request')));
    expect(encodeUserMessage('x').endsWith('\n')).toBe(true);
  });

  test('claude is started with --replay-user-messages, so it acknowledges what it reads', () => {
    expect(streamJsonArgs).toContain('--replay-user-messages');
  });
});

describe('matching an echo to the Message it reads', () => {
  // Recorded from real claude 2.1.341 with --replay-user-messages: a slash command comes back as markup.
  const recordedCommandEcho =
    '<command-message>grill-with-docs</command-message>\n<command-name>/grill-with-docs</command-name>\n<command-args>a tiny tool that prints the date. Ask me nothing; just say READY.</command-args>';

  test('a slash command matches its markup echo', () => {
    expect(echoMatches('/grill-with-docs a tiny tool that prints the date. Ask me nothing; just say READY.', recordedCommandEcho)).toBe(true);
  });

  test('a Starter brief whose arguments span lines still matches', () => {
    const written = '/pstack:poteto-mode\n\nHanded off from grill-1.\n- a.md';
    const echo = '<command-message>pstack:poteto-mode</command-message>\n<command-name>/pstack:poteto-mode</command-name>\n<command-args>Handed off from grill-1.\n- a.md</command-args>';
    expect(echoMatches(written, echo)).toBe(true);
  });

  test('a command whose arguments span several lines, with blank lines, indents and escapes, matches its markup echo', () => {
    const written = '/pstack:poteto-mode Build it.\n\nDocs:\n  - docs/a.md\n- a < b & "c"\n';
    const echo = (args: string) => `<command-message>pstack:poteto-mode</command-message>\n<command-name>/pstack:poteto-mode</command-name>\n<command-args>${args}</command-args>`;
    expect(echoMatches(written, echo('Build it.\n\nDocs:\n  - docs/a.md\n- a &lt; b &amp; &quot;c&quot;'))).toBe(true);
    // The markup may be re-wrapped or use CRLF, since a line break and a space are the same to the match.
    expect(echoMatches(written, echo('Build it.\r\nDocs:\r\n- docs/a.md\r\n- a &lt; b &amp; &quot;c&quot;'))).toBe(true);
    expect(echoMatches(written, echo('Build it.\n\nDocs:\n- docs/b.md\n- a &lt; b &amp; &quot;c&quot;'))).toBe(false);
  });

  test('plain and multi-line text match as written, as the recordings show', () => {
    const header = '[Pressure Cooker] Agent ada wrote in Task "Fix it" (thread th_1, #build):\n\nPlease say ACK.';
    expect(echoMatches(header, header)).toBe(true);
    expect(echoMatches('  spaced  \n', '  spaced  \n')).toBe(true);
  });

  test('a built-in command whose markup puts the name first matches', () => {
    const echo = '<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>';
    expect(echoMatches('/compact', echo)).toBe(true);
    expect(echoMatches('/compact keep the plan', echo)).toBe(false);
  });

  test('arguments with escaped characters match what was written', () => {
    const echo = (args: string) => `<command-message>fix</command-message>\n<command-name>/fix</command-name>\n<command-args>${args}</command-args>`;
    expect(echoMatches('/fix a < b > c & "d" \'e\'', echo('a &lt; b &gt; c &amp; &quot;d&quot; &#39;e&#x27;'))).toBe(true);
    expect(echoMatches('/fix &lt;', echo('&amp;lt;'))).toBe(true);
    expect(echoMatches('/fix <', echo('&amp;lt;'))).toBe(false);
  });

  test('arguments with & or < match whether or not claude escaped them', () => {
    const echo = (args: string) => `<command-message>fix</command-message>\n<command-name>/fix</command-name>\n<command-args>${args}</command-args>`;
    // Written as the literal text `&amp;`, echoed as is, or escaped once more.
    expect(echoMatches('/fix a &amp; b', echo('a &amp; b'))).toBe(true);
    expect(echoMatches('/fix a &amp; b', echo('a &amp;amp; b'))).toBe(true);
    expect(echoMatches('/fix a &lt; b', echo('a &lt; b'))).toBe(true);
    expect(echoMatches('/fix a &lt; b', echo('a &amp;lt; b'))).toBe(true);
    // The unescaped echo of a plain `&` and `<` still matches, and a different text does not.
    expect(echoMatches('/fix a & b < c', echo('a & b < c'))).toBe(true);
    expect(echoMatches('/fix a &amp; b', echo('a &amp; c'))).toBe(false);
  });

  test('plain text matches across CRLF and LF line endings', () => {
    expect(echoMatches('line one\r\nline two\r\n', 'line one\nline two')).toBe(true);
    expect(echoMatches('line one\nline two', '  line one\r\nline two  ')).toBe(true);
    expect(echoMatches('line one\r\nline two', 'line one\nline three')).toBe(false);
  });

  test('a path that starts with a slash but is plain text matches its plain echo', () => {
    const text = '/c/Users/x.txt is broken';
    expect(echoMatches(text, text)).toBe(true);
    expect(echoMatches(text, '/c/Users/y.txt is broken')).toBe(false);
  });

  test('a different Message or a different command does not match', () => {
    expect(echoMatches('first', 'second')).toBe(false);
    expect(echoMatches('/grilling a tiny tool that prints the date. Ask me nothing; just say READY.', recordedCommandEcho)).toBe(false);
    expect(echoMatches('/grill-with-docs another idea', recordedCommandEcho)).toBe(false);
  });
});
