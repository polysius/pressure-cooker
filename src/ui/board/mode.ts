import type { Message, MessageId, Mode, ModeColors } from '../../core/model';

/** A Message's tint: a key of `ModeColors`, or null for Talking, which is neutral. */
export type ModeTint = keyof ModeColors;

const GRILLING_SKILLS = new Set(['grilling', 'domain-modeling', 'grill-with-docs', 'grill-me']);
const GRILLING_COMMANDS = new Set(['/grill-with-docs', '/grill-me']);
const BUILDING_SKILL = 'pstack:poteto-mode';
const BUILDING_COMMAND = '/pstack:poteto-mode';

/** The Mode a Message starts, or null when it leaves the Mode as it is. */
function modeStartedBy(message: Message): Mode | null {
  const { body } = message;
  if (body.kind === 'text' && message.author.kind === 'owner') {
    const command = body.markdown.trim().split(/\s+/, 1)[0] ?? '';
    if (command === BUILDING_COMMAND) return 'building';
    if (GRILLING_COMMANDS.has(command)) return 'grilling';
    return null;
  }
  // A subagent's own Skill call says nothing about the Agent's Mode.
  // A Skill call that failed loaded nothing, so only one that worked changes the Mode.
  if (body.kind === 'tool' && body.name === 'Skill' && !body.isError && (body.parentToolUseId ?? null) === null) {
    const skill = (body.input as { skill?: unknown } | null)?.skill;
    if (skill === BUILDING_SKILL) return 'building';
    if (typeof skill === 'string' && GRILLING_SKILLS.has(skill)) return 'grilling';
  }
  return null;
}

/**
 * The tint each Agent Message was written in, by its id. Talking has none, so its Messages map to null.
 * The Mode at a Message is the Mode after every earlier Message: the line that starts a Mode is still in the old one.
 * Messages the Agent did not write are not in the map.
 */
export function modeTints(messages: readonly Message[]): Map<MessageId, ModeTint | null> {
  const tints = new Map<MessageId, ModeTint | null>();
  let mode: Mode = 'talking';
  for (const message of messages) {
    if (message.author.kind === 'agent') {
      const isSubagentLine = message.body.kind === 'tool' && (message.body.parentToolUseId ?? null) !== null;
      tints.set(message.id, mode === 'building' && isSubagentLine ? 'buildingSubagent' : mode === 'talking' ? null : mode);
    }
    mode = modeStartedBy(message) ?? mode;
  }
  return tints;
}
