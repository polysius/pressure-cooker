// The pure parts of the Agent runner: the status as a function of its facts, and what Stop does about them.
import { describe, expect, it } from 'vitest';
import { agentStatus, decideStop, stopNote, type Facts } from '../../src/engine/agent-runner';

const idleFacts: Facts = { turnInFlight: false, unread: [], backgroundTasks: [], wakeExpected: false, stopping: null, recycleWanted: false };

function facts(change: Partial<Facts>): Facts {
  return { ...idleFacts, ...change };
}

const unread = [{ messageId: 'm1' as never, text: 'hello', writes: 1 }];
// The timer is never awaited. It only has to exist, and is cleared at once.
const stopping = { graceTimer: setTimeout(() => {}, 0), dropOnKill: [] };
clearTimeout(stopping.graceTimer);

describe('agentStatus', () => {
  it.each<[string, Facts | null, 'working' | 'idle']>([
    ['no process', null, 'idle'],
    ['nothing going on', idleFacts, 'idle'],
    ['a recycle wanted and nothing else', facts({ recycleWanted: true }), 'idle'],
    ['a turn in flight', facts({ turnInFlight: true }), 'working'],
    ['a Message written and not read', facts({ unread }), 'working'],
    ['a background task running', facts({ backgroundTasks: ['task-1'] }), 'working'],
    ['a wake turn expected', facts({ wakeExpected: true }), 'working'],
    ['Stop waiting for the turn to end', facts({ stopping }), 'working'],
    ['everything at once', facts({ turnInFlight: true, unread, backgroundTasks: ['t'], wakeExpected: true, stopping }), 'working'],
  ])('%s is %s', (_name, given, expected) => {
    expect(agentStatus(given)).toBe(expected);
  });
});

describe('decideStop', () => {
  it.each([
    ['no process', null, 'nothing'],
    ['an Idle Agent', idleFacts, 'nothing'],
    ['a second Stop while one waits', facts({ turnInFlight: true, stopping }), 'nothing'],
    ['a lone step', facts({ turnInFlight: true }), 'interrupt'],
    ['a step and an unread Message', facts({ turnInFlight: true, unread }), 'kill'],
    ['a step and a background task', facts({ turnInFlight: true, backgroundTasks: ['t'] }), 'kill'],
    ['a step and a wake expected', facts({ turnInFlight: true, wakeExpected: true }), 'kill'],
    ['a process that has not started its turn', facts({ unread }), 'kill'],
    ['only background tasks', facts({ backgroundTasks: ['t'] }), 'kill'],
    ['only a wake expected', facts({ wakeExpected: true }), 'kill'],
  ])('%s: %s', (_name, given, expected) => {
    expect(decideStop(given)).toBe(expected);
  });
});

describe('stopNote', () => {
  it('says only what was stopped', () => {
    expect(stopNote(false, 0)).toBe('Stopped.');
    expect(stopNote(true, 0)).toBe('Stopped. Its background tasks were stopped too.');
  });

  it('counts the Messages that were not delivered', () => {
    expect(stopNote(false, 1)).toBe('Stopped. 1 Message it had not read yet was not delivered. Send it again if you still want it.');
    expect(stopNote(true, 2)).toBe(
      'Stopped. Its background tasks were stopped too. 2 Messages it had not read yet were not delivered. Send them again if you still want them.',
    );
  });
});
