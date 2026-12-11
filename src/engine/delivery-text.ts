// How a Delivery is worded when it is written to an Agent's session.
import type { Agent, Author, Channel, Thread } from '../core/model';

export interface DeliveryTextInput {
  recipient: Agent;
  thread: Thread;
  channel: Channel;
  author: Author;
  /** The name to show for an Agent or Guest author. Unused for the Owner and Pressure Cooker. */
  authorName: string;
  markdown: string;
}

function authorLabel(author: Author, authorName: string): string {
  switch (author.kind) {
    case 'owner':
      return 'the Owner';
    case 'agent':
      return `${authorName} (an Agent)`;
    case 'guest':
      return `${authorName} (a Guest)`;
    case 'janko':
      return 'Pressure Cooker';
  }
}

export function deliveryText(input: DeliveryTextInput): string {
  const { recipient, thread, channel, author } = input;

  // The Owner's own words in the Agent's Home thread go through untouched, so a slash command works as the brief.
  const isOwnerInHome = author.kind === 'owner' && thread.kind === 'home' && thread.agentId === recipient.id;
  if (isOwnerInHome) return input.markdown;

  return [
    `[Pressure Cooker] ${authorLabel(author, input.authorName)} wrote in the thread "${thread.title}" (id ${thread.id}) in #${channel.name}:`,
    '',
    input.markdown,
    '',
    `Your text replies reach only your Home thread. To answer in this thread, use the janko \`reply\` tool with thread_id ${thread.id}.`,
  ].join('\n');
}
