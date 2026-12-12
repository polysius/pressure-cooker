import { describe, expect, it } from 'vitest';
import type { Message, MessageBody } from '../../src/core/model';
import { modeTints, type ModeTint } from '../../src/ui/board/mode';

let counter = 0;
function message(author: Message['author'], body: MessageBody): Message {
  counter += 1;
  return { id: `m${counter}` as Message['id'], threadId: 't' as Message['threadId'], author, body, createdAt: '2026-12-11T00:00:00Z' as Message['createdAt'] };
}
const agent = { kind: 'agent', agentId: 'a' } as Message['author'];
const owner = { kind: 'owner' } as Message['author'];

const reply = () => message(agent, { kind: 'text', markdown: 'hi' });
const ownerSays = (markdown: string) => message(owner, { kind: 'text', markdown });
const tool = (name: string, input: unknown, parentToolUseId: string | null = null) =>
  message(agent, { kind: 'tool', toolUseId: 'u', name, input, output: null, isError: false, parentToolUseId });
const skill = (name: string) => tool('Skill', { skill: name });

/** The tint of each Agent Message, in order. */
function tintsOf(messages: Message[]): (ModeTint | null)[] {
  const tints = modeTints(messages);
  return messages.filter((m) => tints.has(m.id)).map((m) => tints.get(m.id) ?? null);
}

describe('modeTints', () => {
  it('starts Talking', () => {
    expect(tintsOf([reply()])).toEqual([null]);
  });

  it.each(['grilling', 'domain-modeling', 'grill-with-docs', 'grill-me'])('keeps the %s Skill line in the old Mode and tints the replies after it', (name) => {
    expect(tintsOf([reply(), skill(name), reply()])).toEqual([null, null, 'grilling']);
  });

  it('starts grilling at an Owner slash command', () => {
    expect(tintsOf([ownerSays('/grill-me an idea'), reply()])).toEqual(['grilling']);
    expect(tintsOf([ownerSays('  /grill-with-docs\nthe idea'), reply()])).toEqual(['grilling']);
  });

  it('does not start a Mode from the middle of a text or from an Agent text', () => {
    const agentSays = message(agent, { kind: 'text', markdown: '/grill-me' });
    expect(tintsOf([ownerSays('please /grill-me'), agentSays, reply()])).toEqual([null, null]);
  });

  it("turns Building at a Run card's posted command", () => {
    expect(tintsOf([skill('grill-me'), reply(), ownerSays('/pstack:poteto-mode\nBrief: docs/x.md'), reply()])).toEqual([null, 'grilling', 'building']);
  });

  it('turns Building at a poteto-mode Skill line, and stays Building after the Skill line itself', () => {
    expect(tintsOf([skill('pstack:poteto-mode'), reply()])).toEqual([null, 'building']);
  });

  it('is not changed by a Skill call that failed, since it loaded nothing', () => {
    const failed = message(agent, { kind: 'tool', toolUseId: 'f', name: 'Skill', input: { skill: 'grilling' }, output: 'no such skill', isError: true, parentToolUseId: null });
    expect(tintsOf([failed, reply()])).toEqual([null, null]);
  });

  it('is left alone by other skills such as deslop', () => {
    expect(tintsOf([skill('grilling'), skill('deslop'), reply()])).toEqual([null, 'grilling', 'grilling']);
    expect(tintsOf([skill('deslop'), reply()])).toEqual([null, null]);
  });

  it('never returns to Talking, and grilling does not undo Building', () => {
    expect(tintsOf([ownerSays('/pstack:poteto-mode'), skill('grilling'), reply()])).toEqual(['building', 'grilling']);
    expect(tintsOf([ownerSays('/pstack:poteto-mode'), reply(), reply()])).toEqual(['building', 'building']);
  });

  it('tints a subagent tool line lighter while Building only', () => {
    const building = [ownerSays('/pstack:poteto-mode'), tool('Bash', { command: 'ls' }, 'toolu_1'), tool('Bash', { command: 'ls' })];
    expect(tintsOf(building)).toEqual(['buildingSubagent', 'building']);
    expect(tintsOf([skill('grilling'), tool('Read', {}, 'toolu_1')])).toEqual([null, 'grilling']);
    expect(tintsOf([tool('Read', {}, 'toolu_1')])).toEqual([null]);
  });

  it("does not let a subagent's Skill line change the Mode", () => {
    expect(tintsOf([tool('Skill', { skill: 'grill-me' }, 'toolu_1'), reply()])).toEqual([null, null]);
  });

  it('reads an old tool Message without parentToolUseId as the Agent own', () => {
    const old = message(agent, { kind: 'tool', toolUseId: 'u', name: 'Skill', input: { skill: 'grill-me' }, output: null, isError: false } as unknown as MessageBody);
    expect(tintsOf([old, reply()])).toEqual([null, 'grilling']);
  });

  it('leaves Messages the Agent did not write out of the map', () => {
    const owned = ownerSays('hello');
    expect(modeTints([owned]).has(owned.id)).toBe(false);
  });
});
