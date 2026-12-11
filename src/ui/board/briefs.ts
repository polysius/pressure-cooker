// How the new-Agent form builds a brief: the Channel's Starter first, then what the Owner or Pressure Cooker adds.
import type { Channel, Starter } from '../../core/model';
import { channelLabel } from './names';

/** The Starter's command heads the brief. What follows it is the command's argument. */
export function composeBrief(starter: Starter | null | undefined, body: string): string {
  if (!starter) return body;
  return body === '' ? starter.command : `${starter.command}\n\n${body}`;
}

/**
 * The Channel a Hand off goes to. `#build` takes the work of `#grill-me`, which is the Owner's workflow.
 * Otherwise it is the first Channel that is not the Agent's own, or the Agent's own when it is the only one.
 */
export function handOffTarget(channels: readonly Channel[], from: Channel): Channel {
  const others = channels.filter((channel) => channel.id !== from.id);
  const isGrill = from.name.replace(/^#+/, '') === 'grill-me';
  const build = isGrill ? others.find((channel) => channel.name.replace(/^#+/, '') === 'build') : undefined;
  return build ?? others[0] ?? from;
}

/** What follows the Starter in a Hand off brief: who handed off, then the files the Agent wrote or edited. */
export function handOffBody(agentName: string, from: Channel, files: readonly string[]): string {
  const intro = `Handed off from ${agentName} in ${channelLabel(from.name)}.`;
  if (files.length === 0) return `${intro} It wrote no files.`;
  return `${intro} It wrote or edited these files:\n\n${files.map((file) => `- ${file}`).join('\n')}`;
}
