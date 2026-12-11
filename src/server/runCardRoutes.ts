// The Run card routes (ADR 0007). A card is posted by its Thread's Agent and run, edited or dismissed only by the Owner.
import { type Board, BoardError } from '../core/board';
import type { Message, MessageId, ThreadId } from '../core/model';
import type { AgentControl, RouteSpec } from './agentRoutes';
import { postRunCardBody, runCardEditBody } from './schemas';

export const WAIT_UNTIL_IDLE = 'Wait until @janko is Idle, then run the card.';

export interface RunCardEdits {
  brief?: string | undefined;
  freshSession?: boolean | undefined;
}

export interface RunCardRoutes {
  routes: RouteSpec[];
  /**
   * The one way a card runs, for the Run button and for the `yes` reply. After the Owner's words are read it checks the
   * card, reads the Thread's current Agent, ends it when a Fresh session starts, and writes the Board, with no await in
   * between. Two runs of one card cannot both pass the check, so the new Agent is never ended by the second.
   */
  runCard(messageId: MessageId, edits: RunCardEdits): Message;
}

export function runCardRoutes(board: Board, control: Pick<AgentControl, 'end'> | undefined): RunCardRoutes {
  function runCard(messageId: MessageId, edits: RunCardEdits): Message {
    const message = board.getMessage(messageId);
    if (!message) throw new BoardError('not-found', `No message ${messageId}`);
    if (message.body.kind !== 'run-card') throw new BoardError('invalid', `Message ${messageId} is not a Run card`);
    if (message.body.state !== 'waiting') throw new BoardError('conflict', `This Run card is not waiting. It is ${message.body.state}.`);
    const thread = board.getThread(message.threadId);
    if (thread?.kind !== 'agent') throw new BoardError('conflict', 'This Thread has no Agent.');
    const current = board.getAgent(thread.agentId);
    if (!current) throw new BoardError('not-found', `No agent ${thread.agentId}`);

    const freshSession = edits.freshSession ?? message.body.freshSession;
    // A slash command written mid-turn is not known to run, so the current session must be at rest.
    if (!freshSession && current.status === 'working') throw new BoardError('conflict', WAIT_UNTIL_IDLE);
    // Checked before the old process stops, so a refused run leaves it alone.
    if (edits.brief !== undefined && edits.brief.trim() === '') throw new BoardError('invalid', 'brief: must not be blank');

    if (freshSession) control?.end(current.id);
    return board.runRunCard(messageId, { ...edits, freshSession }).message;
  }

  function requireOwner(caller: { kind: string }): void {
    if (caller.kind !== 'owner') throw new BoardError('forbidden', 'Only the Owner can run, edit or dismiss a Run card.');
  }

  const routes: RouteSpec[] = [
    {
      // An Agent proposes a skill in its own Thread. Anyone else, including another Thread's Agent, is refused.
      method: 'POST',
      path: '/api/threads/:id/run-cards',
      handler: async (ctx) => {
        const body = await ctx.body(postRunCardBody);
        const threadId = (ctx.params.id ?? '') as ThreadId;
        const thread = board.getThread(threadId);
        if (!thread) throw new BoardError('not-found', `No thread ${threadId}`);
        const { caller } = ctx;
        if (caller.kind !== 'agent' || thread.kind !== 'agent' || thread.agentId !== caller.agentId) {
          throw new BoardError('forbidden', 'Only the current Agent of this Thread can post a Run card in it.');
        }
        return { status: 201, body: board.postRunCard({ agentId: caller.agentId, command: body.command, brief: body.brief, freshSession: body.freshSession ?? true }) };
      },
    },
    {
      method: 'PATCH',
      path: '/api/messages/:id/run-card',
      handler: async (ctx) => {
        requireOwner(ctx.caller);
        const edits = await ctx.body(runCardEditBody);
        return { status: 200, body: board.editRunCard((ctx.params.id ?? '') as MessageId, edits) };
      },
    },
    {
      method: 'POST',
      path: '/api/messages/:id/run-card/run',
      handler: async (ctx) => {
        requireOwner(ctx.caller);
        const edits = await ctx.optionalBody(runCardEditBody);
        // Nothing is awaited from here on.
        return { status: 200, body: runCard((ctx.params.id ?? '') as MessageId, edits) };
      },
    },
    {
      method: 'POST',
      path: '/api/messages/:id/run-card/dismiss',
      handler: (ctx) => {
        requireOwner(ctx.caller);
        return { status: 200, body: board.dismissRunCard((ctx.params.id ?? '') as MessageId) };
      },
    },
  ];

  return { routes, runCard };
}
