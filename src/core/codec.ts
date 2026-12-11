// Zod schemas for the JSON stored in database columns and sent over the API.
// Ids come out branded, so parsed values fit the model types without casts.
import { z } from 'zod';
import { efforts, type AgentId, type ChannelId, type GuestId, type MessageId, type ThreadId } from './model';

export const channelIdSchema = z.string().transform((s) => s as ChannelId);
export const threadIdSchema = z.string().transform((s) => s as ThreadId);
export const messageIdSchema = z.string().transform((s) => s as MessageId);
export const agentIdSchema = z.string().transform((s) => s as AgentId);
export const guestIdSchema = z.string().transform((s) => s as GuestId);

export const authorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('owner') }),
  z.object({ kind: z.literal('agent'), agentId: agentIdSchema }),
  z.object({ kind: z.literal('guest'), guestId: guestIdSchema }),
  z.object({ kind: z.literal('janko') }),
]);

export const messageBodySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), markdown: z.string() }),
  z.object({
    kind: z.literal('tool'),
    toolUseId: z.string(),
    name: z.string(),
    input: z.unknown(),
    output: z.string().nullable(),
    isError: z.boolean(),
  }),
  z.object({ kind: z.literal('note'), text: z.string() }),
]);

export const taskStatusSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('waiting') }),
  z.object({ state: z.literal('ready') }),
  z.object({ state: z.literal('claimed'), claimedBy: agentIdSchema }),
  z.object({ state: z.literal('blocked'), claimedBy: agentIdSchema, reason: z.string() }),
  z.object({ state: z.literal('completed') }),
  z.object({ state: z.literal('failed'), reason: z.string().nullable() }),
  z.object({ state: z.literal('canceled') }),
]);

export const taskSchema = z.object({
  status: taskStatusSchema,
  assignee: agentIdSchema.nullable(),
  dependsOn: z.array(threadIdSchema),
});

export const effortSchema = z.enum(efforts);

// Starters stored before effort existed have no effort, so a missing one reads as null.
// A blank model would start Agents with no --model while showing an empty one, so it must be null instead.
export const starterSchema = z.object({
  command: z.string().trim().min(1),
  model: z.string().trim().min(1).nullable(),
  effort: effortSchema.nullable().default(null),
});

export const labelsSchema = z.record(z.string(), z.string());

export const settingsSchema = z.object({
  loopLimit: z.number().int().min(1),
  // A day. Node's timers fire at once past about 24 days, which would stop an Agent's process as soon as it went Idle.
  idleTimeoutMinutes: z.number().int().min(1).max(1440),
  defaultModel: z.string().trim().min(1),
  defaultEffort: effortSchema,
  codingModel: z.string().trim().min(1),
  codingEffort: effortSchema,
});
