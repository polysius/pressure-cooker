import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { encodeInterrupt, encodeUserMessage, parseOutputLine, type ClaudeOutput } from '../../src/engine/protocol';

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
    expect(kinds).toEqual([
      'turn-started', 'text', 'turn-ended',
      'turn-started', 'tool-use', 'tool-result', 'text', 'turn-ended',
      'turn-started', 'tool-use', 'tool-result', 'turn-ended',
      'turn-started', 'text', 'turn-ended',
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
    expect(kinds).toEqual(['turn-started', 'sign-in-failed', 'turn-ended']);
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
});
