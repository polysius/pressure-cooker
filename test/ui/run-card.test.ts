// The rules behind the Run card in the Thread.
import { describe, expect, it } from 'vitest';
import type { MessageBody } from '../../src/core/model';
import { briefChanged, hasWaitingRunCard, runCardLabel, runDisabledTitle } from '../../src/ui/board/runCard';

const card = (state: 'waiting' | 'ran' | 'dismissed' | 'replaced' | 'expired'): MessageBody => ({
  kind: 'run-card',
  command: '/pstack:poteto-mode',
  brief: 'Build it.',
  freshSession: true,
  state,
  ranMessageId: null,
});

describe('runCardLabel', () => {
  it('labels every state but waiting', () => {
    expect(runCardLabel('waiting')).toBeNull();
    expect(runCardLabel('ran')).toBe('Ran');
    expect(runCardLabel('dismissed')).toBe('Dismissed');
    expect(runCardLabel('replaced')).toBe('Replaced by a newer card');
    expect(runCardLabel('expired')).toBe('Ended with its session');
  });
});

describe('runDisabledTitle', () => {
  it('disables Run only with the switch off and a Working Agent', () => {
    expect(runDisabledTitle(false, { status: 'working' })).toBe('Wait until @janko is Idle');
    expect(runDisabledTitle(false, { status: 'idle' })).toBeNull();
    expect(runDisabledTitle(false, { status: 'ended' })).toBeNull();
    expect(runDisabledTitle(true, { status: 'working' })).toBeNull();
    expect(runDisabledTitle(false, undefined)).toBeNull();
  });
});

describe('briefChanged', () => {
  it('compares the draft with the saved brief', () => {
    expect(briefChanged('a', 'a')).toBe(false);
    expect(briefChanged('a', 'b')).toBe(true);
  });
});

describe('hasWaitingRunCard', () => {
  it('finds a waiting card among the Messages', () => {
    expect(hasWaitingRunCard([{ body: { kind: 'text', markdown: 'hi' } }, { body: card('waiting') }])).toBe(true);
    expect(hasWaitingRunCard([{ body: card('ran') }, { body: card('replaced') }])).toBe(false);
    expect(hasWaitingRunCard([])).toBe(false);
  });
});
