// Delivery rules from docs/v1-design.md, as pure functions. The Board records what they decide.
import type { Agent, AgentId, Author, MessageBody, Thread } from './model';

/** The one Agent a Message in this Thread is delivered to, if any. */
export function deliveryTargetId(thread: Thread): AgentId | null {
  switch (thread.kind) {
    case 'agent':
      return thread.agentId;
    case 'task': {
      // A Claim exists exactly while the Task is claimed or blocked.
      const { status } = thread.task;
      return status.state === 'claimed' || status.state === 'blocked' ? status.claimedBy : null;
    }
    case 'note':
      return null;
  }
}

export interface DeliveryInput {
  thread: Thread;
  /** The Agent that `deliveryTargetId(thread)` names, or null if there is none. */
  target: Agent | null;
  author: Author;
  body: MessageBody;
  /** Deliveries in a row to `target` from other Agents or Guests, none from the Owner. */
  loopCount: number;
  loopLimit: number;
}

export type DeliveryDecision =
  | { deliver: false }
  | { deliver: true; state: 'pending' | 'held'; fromOwner: boolean };

type SkipRule = (input: DeliveryInput, target: Agent) => boolean;

/** Each rule says when a Message is not delivered at all. */
const skipRules: readonly SkipRule[] = [
  // Only text Messages are Messages in the glossary's sense.
  (input) => input.body.kind !== 'text',
  // The Thread must really point at this Agent.
  (input, target) => deliveryTargetId(input.thread) !== target.id,
  // An Agent never receives its own Message.
  (input, target) => input.author.kind === 'agent' && input.author.agentId === target.id,
  // An Ended Agent wakes only on a reply from the Owner.
  (input, target) => target.status === 'ended' && input.author.kind !== 'owner',
];

export function decideDelivery(input: DeliveryInput): DeliveryDecision {
  const { target } = input;
  if (target === null || skipRules.some((skips) => skips(input, target))) return { deliver: false };

  if (input.author.kind === 'owner') return { deliver: true, state: 'pending', fromOwner: true };

  const guardTripped = input.loopCount >= input.loopLimit;
  return { deliver: true, state: guardTripped ? 'held' : 'pending', fromOwner: false };
}
