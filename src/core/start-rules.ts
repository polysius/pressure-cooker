// Who may start an Agent, as pure functions. Only the Owner starts one, and only by writing @janko.
import { AGENT_NAME, type Author, type Thread } from './model';

const MENTION_OF_AGENT = new RegExp(`(?<![\\w])@${AGENT_NAME}(?![\\w-])`, 'i');

/** True when the text has @janko as a whole word, in any case. `@jankos` and `email@janko` are not mentions. */
export function mentionsJanko(markdown: string): boolean {
  return MENTION_OF_AGENT.test(markdown);
}

/** A new Thread starts its Agent only when the Owner wrote it with @janko. Agents and Guests always make Notes. */
export function startsAgentOnNewThread(author: Author, markdown: string): boolean {
  return author.kind === 'owner' && mentionsJanko(markdown);
}

/** A reply starts an Agent only when the Owner wrote it with @janko in a Note. Other Threads already have one. */
export function startsAgentOnReply(author: Author, thread: Pick<Thread, 'kind'>, markdown: string): boolean {
  return author.kind === 'owner' && thread.kind === 'note' && mentionsJanko(markdown);
}
