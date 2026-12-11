// Every request body and query is parsed here, at the boundary, before it reaches the Board.
import { z } from 'zod';
import { agentIdSchema, channelIdSchema, effortSchema, labelsSchema, settingsSchema, starterSchema, threadIdSchema } from '../core/codec';
import { taskStates } from '../core/tasks';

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
    /** Left out, the model comes from the Channel's Starter, then the default settings. Null is Claude Code's default. */
    model: nonEmpty.nullable().optional(),
    effort: effortSchema.nullable().optional(),
    /** "Start Agent on this task": the new Agent claims this Task. */
    startedOnTask: threadIdSchema.optional(),
    /** Hand off: the finished Agent this one continues from. Its Home thread notes it. */
    handedOffFrom: agentIdSchema.optional(),
  })
  .strict();

/** A null model or effort means Claude Code's default. At least one of the two must be given. */
export const patchAgentBody = z
  .object({ model: nonEmpty.nullable().optional(), effort: effortSchema.nullable().optional() })
  .strict()
  .refine((patch) => patch.model !== undefined || patch.effort !== undefined, 'give a model, an effort or both');

const taskFields = {
  title: nonEmpty,
  /** The Task's first Message. A Task with only a title uses the title. */
  markdown: notBlank.optional(),
  labels: labelsSchema.optional(),
  assignee: agentIdSchema.nullable().optional(),
};

export const createTaskBody = z
  .object({ channelId: channelIdSchema, ...taskFields, dependsOn: z.array(threadIdSchema).optional() })
  .strict();

/** Each Task of a batch has a key. `dependsOn` names other keys of the batch or ids of existing Tasks. */
export const createTasksBody = z
  .object({
    channelId: channelIdSchema,
    tasks: z.array(z.object({ key: nonEmpty, ...taskFields, dependsOn: z.array(nonEmpty).optional() }).strict()),
  })
  .strict();

export const convertToTaskBody = z
  .object({ dependsOn: z.array(threadIdSchema).optional(), assignee: agentIdSchema.nullable().optional() })
  .strict();

export const tasksQuery = z.object({ channel: channelIdSchema.optional(), state: z.enum(taskStates).optional() });

/** The Task commands that may carry a reason: block and fail. The others ignore it. */
export const taskCommandBody = z.object({ reason: z.string().optional() }).strict();

export const assigneePatchBody = z.object({ assignee: agentIdSchema.nullable() }).strict();

export const MAX_CLAIM_WAIT_SECONDS = 600;

export const claimNextBody = z
  .object({
    labels: labelsSchema.optional(),
    waitSeconds: z
      .number()
      .min(0)
      .default(0)
      .transform((seconds) => Math.min(seconds, MAX_CLAIM_WAIT_SECONDS)),
  })
  .strict();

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

export const pickFolderBody = z.object({ title: nonEmpty.optional(), defaultPath: nonEmpty.optional() }).strict();
