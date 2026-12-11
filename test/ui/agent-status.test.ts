// What the Home thread header says about an Agent's status.
import { describe, expect, it } from 'vitest';
import { agentStatusText } from '../../src/ui/board/agentStatus';

describe('agentStatusText', () => {
  it('adds the running subagents to Working', () => {
    expect(agentStatusText({ status: 'working', backgroundTasks: 2 })).toBe('Working · 2 background tasks running');
    expect(agentStatusText({ status: 'working', backgroundTasks: 1 })).toBe('Working · 1 background task running');
  });

  it('says only the status when no subagent runs or the Agent is not Working', () => {
    expect(agentStatusText({ status: 'working', backgroundTasks: 0 })).toBe('Working');
    expect(agentStatusText({ status: 'idle', backgroundTasks: 0 })).toBe('Idle');
    expect(agentStatusText({ status: 'ended', backgroundTasks: 1 })).toBe('Ended');
  });
});
