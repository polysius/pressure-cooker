// How the UI says who wrote a Message.
import { describe, expect, it } from 'vitest';
import type { AgentId, Agent } from '../../src/core/model';
import { authorName } from '../../src/ui/board/names';
import { initialState } from '../../src/ui/board/state';

const state = { ...initialState, agents: { ag1: { id: 'ag1', name: 'janko' } as unknown as Agent } };

describe('authorName', () => {
  it('shows an Agent as @name', () => {
    expect(authorName(state, { kind: 'agent', agentId: 'ag1' as AgentId })).toBe('@janko');
  });

  it('shows the app as Pressure Cooker and the Owner as You', () => {
    expect(authorName(state, { kind: 'app' })).toBe('Pressure Cooker');
    expect(authorName(state, { kind: 'owner' })).toBe('You');
  });
});
