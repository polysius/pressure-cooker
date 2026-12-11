// Every request body and query is parsed here, at the boundary, before it reaches the Board.
import { z } from 'zod';
import { channelIdSchema, labelsSchema, settingsSchema, starterSchema } from '../core/codec';

const nonEmpty = z.string().trim().min(1);
const notBlank = z.string().refine((text) => text.trim().length > 0, 'must not be blank');

export const createChannelBody = z
  .object({
    name: nonEmpty,
    projectFolder: z.string().nullable().optional(),
    starter: starterSchema.nullable().optional(),
  })
  .strict();

export const updateChannelBody = z
  .object({
    name: nonEmpty.optional(),
    projectFolder: z.string().nullable().optional(),
    starter: starterSchema.nullable().optional(),
  })
  .strict();

export const createThreadBody = z
  .object({
    channelId: channelIdSchema,
    markdown: notBlank,
    title: nonEmpty.optional(),
    labels: labelsSchema.optional(),
  })
  .strict();

export const postMessageBody = z.object({ markdown: notBlank }).strict();

export const labelsPatchBody = z.record(nonEmpty, z.string().nullable());

export const registerGuestBody = z.object({ name: nonEmpty }).strict();

export const settingsPatchBody = settingsSchema.partial().strict();

export const createAgentBody = z
  .object({
    name: nonEmpty,
    channelId: channelIdSchema,
    projectFolder: nonEmpty.optional(),
    brief: nonEmpty,
    model: nonEmpty.nullable().optional(),
  })
  .strict();

/** A null model means the Owner's Claude Code default. */
export const patchAgentBody = z.object({ model: nonEmpty.nullable() }).strict();

export const MAX_WAIT_MS = 60_000;

export const eventsQuery = z.object({
  since: z.coerce.number().int().min(0).default(0),
  wait: z.coerce
    .number()
    .int()
    .min(0)
    .default(0)
    .transform((ms) => Math.min(ms, MAX_WAIT_MS)),
  thread: z.string().optional(),
});

export const eventsWsQuery = z.object({ since: eventsQuery.shape.since });
