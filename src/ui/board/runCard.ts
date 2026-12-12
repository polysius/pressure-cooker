import type { Agent, MessageBody, MessageId, RunCardState } from '../../core/model';

export type RunCardBody = Extract<MessageBody, { kind: 'run-card' }>;

export const WAIT_FOR_IDLE_TITLE = 'Wait until @janko is Idle';

export const REPLY_PLACEHOLDER_WITH_CARD = 'Reply, or write yes to run the card';

const stateLabels: Record<Exclude<RunCardState, 'waiting'>, string> = {
  ran: 'Ran',
  dismissed: 'Dismissed',
  replaced: 'Replaced by a newer card',
  expired: 'Ended with its session',
};

/** The label of a card that can no longer be run. A waiting card has none. */
export function runCardLabel(state: RunCardState): string | null {
  return state === 'waiting' ? null : stateLabels[state];
}

/**
 * A slash command written while the Agent is mid-turn is not known to run,
 * so with the Fresh session switch off the card waits for an Idle Agent.
 */
export function runDisabledTitle(freshSession: boolean, agent: Pick<Agent, 'status'> | undefined): string | null {
  return !freshSession && agent?.status === 'working' ? WAIT_FOR_IDLE_TITLE : null;
}

/** The brief should be saved on blur only when the Owner changed it. */
export function briefChanged(saved: string, draft: string): boolean {
  return saved !== draft;
}

/** The card the Owner can still run in a Thread's Messages, the newest one, or null. A reply sends its id so `yes` runs only that card. */
export function waitingRunCardId(messages: readonly { id: MessageId; body: MessageBody }[]): MessageId | null {
  return messages.findLast((message) => message.body.kind === 'run-card' && message.body.state === 'waiting')?.id ?? null;
}

/** Whether a Thread's Messages hold a card the Owner can still run. */
export function hasWaitingRunCard(messages: readonly { body: MessageBody }[]): boolean {
  return messages.some((message) => message.body.kind === 'run-card' && message.body.state === 'waiting');
}
