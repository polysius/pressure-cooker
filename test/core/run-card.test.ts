import { describe, expect, it } from 'vitest';
import { BoardError } from '../../src/core/board';
import type { AgentId, Message, MessageId } from '../../src/core/model';
import { briefProblem, commandProblem, isRunReply, runMessage } from '../../src/core/run-card';
import { newAgent, newBoardWithChannel, owner, textOf } from './helpers';

describe('isRunReply', () => {
  it.each([
    ['yes', true],
    ['run', true],
    ['Yes', true],
    ['RUN', true],
    ['  yes  ', true],
    ['yes.', true],
    ['run!', true],
    ['yes!!\n', true],
    ['yes, but use sonnet', false],
    ['yes please', false],
    ['no', false],
    ['', false],
    ['yes\nrun', false],
    ['running', false],
    ['yess', false],
    ['y', false],
    ['yes?', false],
    ['do run', false],
  ])('%j is %s', (reply, expected) => {
    expect(isRunReply(reply)).toBe(expected);
  });
});

describe('runMessage', () => {
  it('puts the command first and the brief as its arguments, keeping the brief\u2019s lines', () => {
    expect(runMessage({ command: '/pstack:poteto-mode', brief: 'Build it.\n- docs/a.md' })).toBe('/pstack:poteto-mode Build it.\n- docs/a.md');
  });
});

describe('command and brief validation', () => {
  it.each([
    ['/pstack:poteto-mode', true],
    ['/grill-with-docs', true],
    ['pstack:poteto-mode', false],
    ['/', false],
    ['/a b', false],
    ['/a\nb', false],
    [' /a', false],
    ['/pstack:poteto-mode', true],
    ['/grill-with-docs', true],
    ['/a\u200Bb', false],
    ['/a\u202Eb', false],
    ['//a', false],
    ['/a b', false],
    ['', false],
  ])('command %j is ok: %s', (command, ok) => {
    expect(commandProblem(command) === null).toBe(ok);
  });

  it.each([
    ['Build it', true],
    ['multi\nline', true],
    ['', false],
    ['  \n ', false],
  ])('brief %j is ok: %s', (brief, ok) => {
    expect(briefProblem(brief) === null).toBe(ok);
  });
});

describe('Run cards on the Board', () => {
  function setup() {
    const { board, channel } = newBoardWithChannel();
    const agent = newAgent(board, channel.id);
    const post = (brief = 'go', freshSession = true) => board.postRunCard({ agentId: agent.id, command: '/pstack:poteto-mode', brief, freshSession });
    const stateOf = (message: Message) => (board.getMessage(message.id)?.body as { state: string }).state;
    return { board, agent, post, stateOf };
  }

  it('posts a waiting card authored by the Agent, which is never delivered', () => {
    const { board, agent, post } = setup();
    const card = post();
    expect(card.author).toEqual({ kind: 'agent', agentId: agent.id });
    expect(board.waitingRunCard(agent.threadId)?.id).toBe(card.id);
    expect(board.listDeliveries(agent.id).map((d) => d.messageId)).not.toContain(card.id);
  });

  it('replaces an older waiting card and announces both Messages', () => {
    const { board, post, stateOf } = setup();
    const first = post('one');
    const seq = board.latestSeq();
    const second = post('two');

    expect(stateOf(first)).toBe('replaced');
    expect(stateOf(second)).toBe('waiting');
    const announced = board.eventsSince(seq).flatMap((e) => (e.event.type === 'message' ? [e.event.message.id] : []));
    expect(announced).toEqual([first.id, second.id]);
  });

  it('expires every waiting card of a Thread on a Fresh session and announces it', () => {
    const { board, agent, post, stateOf } = setup();
    const card = post('one');
    const seq = board.latestSeq();
    board.startFreshSession(agent.threadId);
    expect(stateOf(card)).toBe('expired');
    expect(board.waitingRunCard(agent.threadId)).toBeNull();
    const announced = board.eventsSince(seq).flatMap((e) => (e.event.type === 'message' ? [e.event.message.id] : []));
    expect(announced).toContain(card.id);
  });

  it('keeps cards that ran or were dismissed as they are when a new one comes', () => {
    const { board, post, stateOf } = setup();
    const dismissed = post('one');
    board.dismissRunCard(dismissed.id);
    const next = post('two');
    expect(stateOf(dismissed)).toBe('dismissed');
    expect(board.waitingRunCard(next.threadId)?.id).toBe(next.id);
  });

  it('refuses a card from an Agent that is not its Thread\u2019s current Agent', () => {
    const { board, agent, post } = setup();
    board.startFreshSession(agent.threadId);
    expect(() => post()).toThrow(BoardError);
    expect(() => post()).toThrow(/current Agent/);
    expect(board.waitingRunCard(agent.threadId)).toBeNull();
  });

  it('refuses an Agent that is not on the Board and a card with a bad command or brief', () => {
    const { board, agent } = setup();
    expect(() => board.postRunCard({ agentId: 'ag_nope' as AgentId, command: '/x', brief: 'go', freshSession: true })).toThrow(/No agent/);
    expect(() => board.postRunCard({ agentId: agent.id, command: 'x', brief: 'go', freshSession: true })).toThrow(/command/);
    expect(() => board.postRunCard({ agentId: agent.id, command: '/x', brief: ' ', freshSession: true })).toThrow(/brief/);
  });

  it('edits only while waiting', () => {
    const { board, post } = setup();
    const card = post();
    const edited = board.editRunCard(card.id, { brief: 'new', freshSession: false });
    expect(edited.body).toMatchObject({ brief: 'new', freshSession: false, state: 'waiting' });
    expect(() => board.editRunCard(card.id, { brief: ' ' })).toThrow(/brief/);

    board.dismissRunCard(card.id);
    expect(() => board.editRunCard(card.id, { brief: 'x' })).toThrow(/not waiting/);
    expect(() => board.dismissRunCard(card.id)).toThrow(/not waiting/);
    expect(() => board.runRunCard(card.id)).toThrow(/not waiting/);
  });

  it('refuses to treat a plain Message as a card', () => {
    const { board, agent } = setup();
    const text = board.postMessage({ threadId: agent.threadId, author: owner, body: { kind: 'text', markdown: 'hi' } });
    expect(() => board.dismissRunCard(text.id)).toThrow(BoardError);
    expect(() => board.dismissRunCard('msg_nope' as MessageId)).toThrow(/No message/);
  });

  it('runs with a Fresh session: the old Agent is Ended, the new one gets the command and brief, and the card remembers the Message', () => {
    const { board, agent, post } = setup();
    const card = post('Build it', true);

    const ran = board.runRunCard(card.id, { brief: 'Edited' });

    expect(ran.card.body).toMatchObject({ state: 'ran', brief: 'Edited', ranMessageId: ran.message.id });
    expect(ran.message.author).toEqual(owner);
    expect(textOf(board, ran.message.id)).toBe('/pstack:poteto-mode Edited');
    const thread = board.getThread(agent.threadId) as { agentId: AgentId };
    expect(thread.agentId).not.toBe(agent.id);
    expect(board.getAgent(agent.id)?.status).toBe('ended');
    expect(board.pendingDeliveries(thread.agentId).map((d) => d.message.id)).toEqual([ran.message.id]);
    expect(board.pendingDeliveries(agent.id)).toEqual([]);
  });

  it('runs with a Fresh session when the old Agent is already Ended', () => {
    const { board, agent, post } = setup();
    const card = post();
    board.endAgent(agent.id);
    const ran = board.runRunCard(card.id);
    expect((board.getThread(agent.threadId) as { agentId: AgentId }).agentId).not.toBe(agent.id);
    expect(ran.card.body).toMatchObject({ state: 'ran' });
  });

  it('runs without a Fresh session: the current Agent gets the Message and stays', () => {
    const { board, agent, post } = setup();
    const card = post('go', false);

    const ran = board.runRunCard(card.id);

    expect((board.getThread(agent.threadId) as { agentId: AgentId }).agentId).toBe(agent.id);
    expect(board.getAgent(agent.id)?.status).not.toBe('ended');
    expect(board.pendingDeliveries(agent.id).map((d) => d.message.id)).toEqual([ran.message.id]);
  });

  it('rolls back everything when the run fails', () => {
    const { board, agent, post } = setup();
    const card = post();
    const before = board.listMessages(agent.threadId).length;
    expect(() => board.runRunCard(card.id, { brief: '  ' })).toThrow(/brief/);
    expect(board.listMessages(agent.threadId)).toHaveLength(before);
    expect(board.waitingRunCard(agent.threadId)?.id).toBe(card.id);
    expect(board.getAgent(agent.id)?.status).not.toBe('ended');
  });
});
