import { openBoard, type Board } from '../../src/core/board';
import type { AgentId, Agent, Author, Channel, ChannelId, MessageId } from '../../src/core/model';

export const owner: Author = { kind: 'owner' };

/** A root folder no test writes to. Tests of the folders use a temp folder of their own. */
export const testRootFolder = 'C:\\pressure-cooker-test-root';

export function agentAuthor(agentId: AgentId): Author {
  return { kind: 'agent', agentId };
}

/** An in-memory Board. Nothing here touches the disk. */
export function newBoard(): Board {
  return openBoard(':memory:', { defaultRootFolder: testRootFolder });
}

export function newBoardWithChannel() {
  const board = newBoard();
  const channel: Channel = board.createChannel({ name: 'build' });
  return { board, channel };
}

/**
 * An Agent in a Thread of its own, as the Owner's @janko Message makes it. The start Message's Delivery is marked sent,
 * so a test sees only the Deliveries it causes itself.
 */
export function newAgent(
  board: Board,
  channelId: ChannelId,
  name = 'ada',
  extra: { model?: string | null; startedOnTask?: Agent['startedOnTask'] } = {},
): Agent {
  const { agent, message } = board.createAgentThread({
    channelId,
    markdown: `@janko ${name}`,
    folder: 'C:\\code',
    model: extra.model ?? null,
    effort: null,
    name,
    startedOnTask: extra.startedOnTask ?? undefined,
  });
  board.markDeliveriesSent(agent.id, [message.id]);
  return agent;
}

export function textOf(board: Board, messageId: MessageId): string {
  const body = board.getMessage(messageId)?.body;
  return body?.kind === 'text' ? body.markdown : '';
}

/** The Deliveries an Agent got besides the one for the Message that started it. */
export function deliveriesOf(board: Board, agent: Agent) {
  return board.listDeliveries(agent.id).filter((delivery) => delivery.messageId !== agent.startMessageId);
}
