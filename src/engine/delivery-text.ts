// How a Delivery is worded when it is written to an Agent's session.
import type { Agent, type Author, type Channel, type Thread } from '../core/model';

/** One earlier text Message of a Note, which an Agent started in that Note reads before the Owner's start Message. */
export interface TranscriptEntry {
  author: Author;
  /** The name to show for an Agent or Guest author. */
  authorName: string;
  markdown: string;
}

export interface DeliveryTextInput {
  recipient: Agent;
  thread: Thread;
  channel: Channel;
  author: Author;
  /** The name to show for an Agent or Guest author. Unused for the Owner and Pressure Cooker. */
  authorName: string;
  /** For an Agent author: the Thread that Agent belongs to, so the recipient can tell Agents apart. */
  authorThread?: Pick<Thread, 'id' | 'title'> | null;
  markdown: string;
  /**
   * Set only when this Message is the one that starts the recipient. The Messages of the Thread before it,
   * oldest first: empty for a Thread that began with this Message.
   */
  earlier?: readonly TranscriptEntry[];
}

function authorLabel(author: Author, authorName: string, authorThread: DeliveryTextInput['authorThread']): string {
  switch (author.kind) {
    case 'owner':
      return 'the Owner';
    case 'agent':
      // Every Agent is called @janko, so the Thread is what tells them apart.
      return authorThread ? `@${authorName} of the thread "${authorThread.title}" (id ${authorThread.id})` : `@${authorName}`;
    case 'guest':
      return `${authorName} (a Guest)`;
    case 'app':
      return 'Pressure Cooker';
  }
}

/** The Note's earlier Messages as a transcript, then the Owner's start Message as written. */
export function withTranscript(earlier: readonly TranscriptEntry[], markdown: string): string {
  if (earlier.length === 0) return markdown;
  const lines = earlier.map((entry) => `${authorLabel(entry.author, entry.authorName, null)}: ${entry.markdown}`);
  return ['Earlier in this Thread:', ...lines, '', markdown].join('\n');
}

export function deliveryText(input: DeliveryTextInput): string {
  const { recipient, thread, channel, author } = input;

  // The Owner's own words in the Agent's Thread go through untouched, so a slash command works as the brief.
  const isOwnerInOwnThread = author.kind === 'owner' && thread.kind === 'agent' && thread.agentId === recipient.id;
  if (isOwnerInOwnThread) return withTranscript(input.earlier ?? [], input.markdown);

  return [
    `[Pressure Cooker] ${authorLabel(author, input.authorName, input.authorThread ?? null)} wrote in the thread "${thread.title}" (id ${thread.id}) in #${channel.name}:`,
    '',
    input.markdown,
    '',
    `Your text replies reach only your own Thread. To answer in this thread, use the janko \`reply\` tool with thread_id ${thread.id}.`,
  ].join('\n');
}
