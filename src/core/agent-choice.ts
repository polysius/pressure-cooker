// Which model and effort a new Agent runs on, worked out once when the Agent is created and stored on it.
import type { Effort, Settings, Starter } from './model';

export interface AgentChoice {
  model: string | null;
  effort: Effort | null;
}

/** What a request to create an Agent says. A field left out is `undefined`; an explicit `null` means Claude Code's default. */
export type RequestedChoice = { [K in keyof AgentChoice]?: AgentChoice[K] | undefined };

/**
 * A field in the request wins, even when it is null. A field left out comes from the Channel's Starter,
 * and when the Starter has none, from the Board's default settings.
 */
export function resolveAgentChoice(
  requested: RequestedChoice,
  starter: Starter | null,
  settings: Pick<Settings, 'defaultModel' | 'defaultEffort'>,
): AgentChoice {
  return {
    model: requested.model !== undefined ? requested.model : (starter?.model ?? settings.defaultModel),
    effort: requested.effort !== undefined ? requested.effort : (starter?.effort ?? settings.defaultEffort),
  };
}
