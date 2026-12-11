import { openBoard } from '../../src/core/board';
import type { AgentId, Author, Channel, MessageId, Thread, ThreadId } from '../../src/core/model';

export const owner: Author = { kind: 'owner' };

export function agentAuthor(agentId: AgentId): Author {
  return { kind: 'agent', agentId };
}

export function newBoardWithChannel() {
  const board = openBoard(':memory:');
  const channel: Channel = board.createChannel({ name: 'build' });
  return { board, channel };
}

export function textOf(board: ReturnType<typeof openBoard>, messageId: MessageId): string {
  const body = board.getMessage(messageId)?.body;
  return body?.kind === 'text' ? body.markdown : '';
}

export function homeOf(board: ReturnType<typeof openBoard>, threadId: ThreadId): Thread {
  const thread = board.getThread(threadId);
  if (!thread) throw new Error('missing thread');
  return thread;
}
