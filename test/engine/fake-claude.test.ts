// Holds test/fake-claude.mjs to the real recordings: for the same scenario, the fake's output must parse
// into the same sequence as the real claude's did. Engine tests that run on the fake are only as true as this.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { encodeInterrupt, encodeUserMessage, parseOutputLine, type ClaudeOutput } from '../../src/engine/protocol';

const fakeClaude = path.join(import.meta.dirname, '..', 'fake-claude.mjs');
const fixturesDir = path.join(import.meta.dirname, '..', 'fixtures', 'claude');

/** The recorded outputs of one fixture, split into turns at each turn-ended. */
function recordedTurns(name: string): ClaudeOutput[][] {
  const outputs = fs
    .readFileSync(path.join(fixturesDir, `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as { dir: string; message?: unknown })
    .flatMap((line) => (line.dir === 'out' ? parseOutputLine(JSON.stringify(line.message)) : []));
  const turns: ClaudeOutput[][] = [[]];
  for (const output of outputs) {
    turns.at(-1)?.push(output);
    if (output.kind === 'turn-ended') turns.push([]);
  }
  return turns.filter((turn) => turn.length > 0);
}

const kinds = (turn: ClaudeOutput[]) =>
  turn.map((o) => {
    if (o.kind === 'tool-result' || o.kind === 'subagent-tool-result' || o.kind === 'turn-ended') return `${o.kind}:${o.isError}`;
    return o.kind === 'background-tasks' ? `${o.kind}:${o.tasks.length}` : o.kind;
  });

const running: ReturnType<typeof spawn>[] = [];
afterEach(() => {
  for (const child of running.splice(0)) child.kill();
});

function startFake() {
  const child = spawn(process.execPath, [fakeClaude, '-p', '--model', 'fake-model'], { stdio: ['pipe', 'pipe', 'inherit'] });
  running.push(child);
  const outputs: ClaudeOutput[] = [];
  let buffer = '';
  let onOutput = () => {};
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) outputs.push(...parseOutputLine(line));
    onOutput();
  });
  return {
    say: (text: string) => child.stdin.write(encodeUserMessage(text)),
    /** Both messages arrive in one chunk of stdin. */
    sayTogether: (...texts: string[]) => child.stdin.write(texts.map(encodeUserMessage).join('')),
    interrupt: () => child.stdin.write(encodeInterrupt('req_1')),
    waitUntil: (predicate: (outputs: ClaudeOutput[]) => boolean) =>
      new Promise<void>((resolve) => {
        onOutput = () => predicate(outputs) && resolve();
        onOutput();
      }),
    turnsEnded: (count: number) => (all: ClaudeOutput[]) => all.filter((o) => o.kind === 'turn-ended').length >= count,
    turn: (index: number) => {
      const split: ClaudeOutput[][] = [[]];
      for (const output of outputs) {
        split.at(-1)?.push(output);
        if (output.kind === 'turn-ended') split.push([]);
      }
      return split[index] ?? [];
    },
  };
}

describe('fake claude matches the real recordings', () => {
  const [plain, toolWithMidTurn, interrupted, afterInterrupt] = recordedTurns('basic');
  const [firstOfTwo, secondOfTwo] = recordedTurns('back-to-back');
  const [interruptedWithQueued, answeredAfterInterrupt] = recordedTurns('interrupt-with-queued');

  test('a plain reply', async () => {
    const fake = startFake();
    fake.say('Reply with exactly: PONG');
    await fake.waitUntil(fake.turnsEnded(1));
    expect(kinds(fake.turn(0))).toEqual(kinds(plain ?? []));
  });

  test('a tool step with a message written mid-turn, answered in the same turn', async () => {
    const fake = startFake();
    fake.say('[tool 300] run it');
    await fake.waitUntil((all) => all.some((o) => o.kind === 'tool-use'));
    fake.say('Also, after that, say BANANA.');
    await fake.waitUntil(fake.turnsEnded(1));
    expect(kinds(fake.turn(0))).toEqual(kinds(toolWithMidTurn ?? []));
    expect(fake.turn(0).find((o) => o.kind === 'text')).toMatchObject({ text: expect.stringContaining('BANANA') });
  });

  test('an interrupt ends the turn with an error and the process keeps answering', async () => {
    const fake = startFake();
    fake.say('[tool 10000] long step');
    await fake.waitUntil((all) => all.some((o) => o.kind === 'tool-use'));
    fake.interrupt();
    await fake.waitUntil(fake.turnsEnded(1));
    fake.say('Reply with exactly: ALIVE');
    await fake.waitUntil(fake.turnsEnded(2));
    expect(kinds(fake.turn(0))).toEqual(kinds(interrupted ?? []));
    expect(kinds(fake.turn(1))).toEqual(kinds(afterInterrupt ?? []));
  });

  test('two messages written in one chunk become two turns, the second not dropped', async () => {
    const fake = startFake();
    fake.sayTogether('Reply with exactly: ONE', 'Reply with exactly: TWO');
    await fake.waitUntil(fake.turnsEnded(2));
    expect(kinds(fake.turn(0))).toEqual(kinds(firstOfTwo ?? []));
    expect(kinds(fake.turn(1))).toEqual(kinds(secondOfTwo ?? []));
    expect(fake.turn(1).find((o) => o.kind === 'text')).toMatchObject({ text: 'ok: Reply with exactly: TWO' });
  });

  test('a message written during a tool step starts its own turn when an interrupt ends the step', async () => {
    const fake = startFake();
    fake.say('[tool 10000] long step');
    await fake.waitUntil((all) => all.some((o) => o.kind === 'tool-use'));
    fake.say('Also say QUEUED.');
    fake.interrupt();
    await fake.waitUntil(fake.turnsEnded(2));
    expect(kinds(fake.turn(0))).toEqual(kinds(interruptedWithQueued ?? []));
    expect(kinds(fake.turn(1))).toEqual(kinds(answeredAfterInterrupt ?? []));
  });

  test('a background subagent: the turn ends while it runs, and claude starts a turn of its own when it finishes', async () => {
    const [launching, finishing] = recordedTurns('background-subagent');
    const fake = startFake();
    fake.say('[bg 300] start a subagent');
    // The wake turn has no message on stdin, so it must come without us writing anything more.
    await fake.waitUntil(fake.turnsEnded(2));
    expect(kinds(fake.turn(0))).toEqual(kinds(launching ?? []));
    expect(kinds(fake.turn(1))).toEqual(kinds(finishing ?? []));
    expect(fake.turn(0).find((o) => o.kind === 'background-tasks')).toMatchObject({ tasks: [{ description: expect.any(String) }] });
  });

  test('a missing sign-in', async () => {
    const [signedOut] = recordedTurns('signed-out');
    const fake = startFake();
    fake.say('[signed-out]');
    await fake.waitUntil(fake.turnsEnded(1));
    expect(kinds(fake.turn(0))).toEqual(kinds(signedOut ?? []));
  });
});
