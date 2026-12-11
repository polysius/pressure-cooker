// The stream-json wire format of a headless `claude -p` process, kept in one place (ADR 0002).
// The stdin format is documented only through the Agent SDK, so a Claude Code update could change it.
// test/fixtures/claude/ holds real recordings (scripts/record-claude-fixtures.mjs) that this file is tested against.
import { z } from 'zod';

/** What the Agent engine needs to know from one line of a claude process's stdout. */
export type ClaudeOutput =
  | { kind: 'turn-started'; sessionId: string; model: string }
  /** claude read one of our stdin messages and echoes its text. A message written twice is echoed twice, so the runner matches by text. */
  | { kind: 'message-consumed'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool-use'; toolUseId: string; name: string; input: unknown }
  | { kind: 'tool-result'; toolUseId: string; output: string; isError: boolean }
  /** A tool call a subagent made. Its text and thinking are not recorded. `parentToolUseId` is the call that started the subagent. */
  | { kind: 'subagent-tool-use'; toolUseId: string; name: string; input: unknown; parentToolUseId: string }
  | { kind: 'subagent-tool-result'; toolUseId: string; output: string; isError: boolean }
  | { kind: 'sign-in-failed'; text: string }
  /** Every background task the process has running now. A full snapshot, so it never drifts the way counting starts and ends would. */
  | { kind: 'background-tasks'; tasks: { id: string; description: string }[] }
  | { kind: 'turn-ended'; isError: boolean; result: string };

/** The flags that make `claude -p` speak stream-json in both directions. */
export const streamJsonArgs = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  // Echoes each stdin message on stdout at the moment claude reads it, which tells us it was not lost.
  '--replay-user-messages',
];

export function encodeUserMessage(text: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n';
}

/** Stops the current step. The process stays alive and the turn ends with an error result. */
export function encodeInterrupt(requestId: string): string {
  return JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'interrupt' } }) + '\n';
}

const lineType = z.object({ type: z.string(), subtype: z.string().optional() });

const initLine = z.object({ session_id: z.string(), model: z.string() });

const contentBlock = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('tool_use'), id: z.string(), name: z.string(), input: z.unknown() }),
  z.object({
    type: z.literal('tool_result'),
    tool_use_id: z.string(),
    content: z.union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() }))]).optional(),
    is_error: z.boolean().optional(),
  }),
  // thinking, images and anything newer carry nothing the Thread shows.
  z.object({ type: z.string() }),
]);

const conversationLine = z.object({
  isReplay: z.boolean().optional(),
  parent_tool_use_id: z.string().nullable().optional(),
  error: z.string().optional(),
  message: z.object({ content: z.union([z.string(), z.array(contentBlock)]) }),
});

const backgroundTasksLine = z.object({
  tasks: z.array(z.object({ task_id: z.string(), description: z.string().optional() })),
});

const resultLine = z.object({ is_error: z.boolean(), result: z.string().optional() });

/** Parses one stdout line. Lines Pressure Cooker does not use, including a subagent's text, give no output. */
export function parseOutputLine(line: string): ClaudeOutput[] {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return [];
  }
  const head = lineType.safeParse(json);
  if (!head.success) return [];

  switch (head.data.type) {
    case 'system': {
      // task_started, task_progress and task_notification are left out on purpose: they also fire for foreground steps.
      if (head.data.subtype === 'background_tasks_changed') return parseBackgroundTasks(json);
      if (head.data.subtype !== 'init') return [];
      const init = initLine.safeParse(json);
      return init.success ? [{ kind: 'turn-started', sessionId: init.data.session_id, model: init.data.model }] : [];
    }
    case 'assistant':
    case 'user':
      return parseConversationLine(head.data.type, json);
    case 'result': {
      const result = resultLine.safeParse(json);
      return result.success ? [{ kind: 'turn-ended', isError: result.data.is_error, result: result.data.result ?? '' }] : [];
    }
    default:
      return [];
  }
}

function parseBackgroundTasks(json: unknown): ClaudeOutput[] {
  const parsed = backgroundTasksLine.safeParse(json);
  if (!parsed.success) return [];
  return [{ kind: 'background-tasks', tasks: parsed.data.tasks.map((task) => ({ id: task.task_id, description: task.description ?? '' })) }];
}

function parseConversationLine(from: 'assistant' | 'user', json: unknown): ClaudeOutput[] {
  const parsed = conversationLine.safeParse(json);
  if (!parsed.success) return [];
  const { content } = parsed.data.message;
  const blocks = typeof content === 'string' ? [] : content;

  const parentToolUseId = parsed.data.parent_tool_use_id;
  if (parentToolUseId) return blocks.flatMap((block) => parseSubagentBlock(block, parentToolUseId));

  // An echo is never a reply: it is our own message coming back.
  if (from === 'user' && parsed.data.isReplay) {
    return [{ kind: 'message-consumed', text: typeof content === 'string' ? content : blocks.map(blockText).join('') }];
  }

  if (parsed.data.error === 'authentication_failed') {
    return [{ kind: 'sign-in-failed', text: blocks.map(blockText).join('') }];
  }
  return blocks.flatMap((block): ClaudeOutput[] => {
    if ('id' in block && block.type === 'tool_use') {
      return [{ kind: 'tool-use', toolUseId: block.id, name: block.name, input: block.input }];
    }
    if ('tool_use_id' in block) {
      return [{ kind: 'tool-result', toolUseId: block.tool_use_id, output: toolResultText(block.content), isError: block.is_error ?? false }];
    }
    // The CLI echoes "[Request interrupted by user]" back as user text; only the Agent's own text is a reply.
    const text = blockText(block);
    return from === 'assistant' && text ? [{ kind: 'text', text }] : [];
  });
}

/** Only a subagent's tool calls and their results are kept. */
function parseSubagentBlock(block: z.infer<typeof contentBlock>, parentToolUseId: string): ClaudeOutput[] {
  if ('id' in block && block.type === 'tool_use') {
    return [{ kind: 'subagent-tool-use', toolUseId: block.id, name: block.name, input: block.input, parentToolUseId }];
  }
  if ('tool_use_id' in block) {
    return [{ kind: 'subagent-tool-result', toolUseId: block.tool_use_id, output: toolResultText(block.content), isError: block.is_error ?? false }];
  }
  return [];
}

function blockText(block: z.infer<typeof contentBlock>): string {
  return 'text' in block && typeof block.text === 'string' ? block.text : '';
}

function toolResultText(content: string | { type: string; text?: string | undefined }[] | undefined): string {
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  return content.map((part) => part.text ?? `[${part.type}]`).join('\n');
}

const htmlEntities: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&#x27;': "'" };

/** One pass, so `&amp;lt;` becomes `&lt;` and not `<`. */
const decodeEntities = (text: string) => text.replace(/&(?:lt|gt|amp|quot|#39|#x27);/g, (entity) => htmlEntities[entity] ?? entity);

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

/** CRLF and LF are the same line break, so a Message written with one may come back with the other. */
const normalizeLines = (text: string) => text.replace(/\r\n/g, '\n').trim();

/**
 * The text of a command tag anywhere in the echo. claude writes the tags in more than one order: a built-in command
 * such as /compact puts `<command-name>` first. The arguments run to the last closing tag because they may contain
 * the closing tag themselves.
 */
function tagText(echo: string, tag: 'command-name' | 'command-args'): string | null {
  const pattern = tag === 'command-args' ? /<command-args>([\s\S]*)<\/command-args>/ : /<command-name>([\s\S]*?)<\/command-name>/;
  return pattern.exec(echo)?.[1] ?? null;
}

/**
 * Whether an echo (`message-consumed`) is claude reading the Message we wrote as `written`.
 * Plain text comes back as written. A slash command comes back as markup, so the name and arguments are compared.
 */
export function echoMatches(written: string, echo: string): boolean {
  const writtenText = normalizeLines(written);
  const echoText = normalizeLines(echo);
  if (writtenText === echoText) return true;

  const name = tagText(echoText, 'command-name');
  if (name === null) return false;
  const args = tagText(echoText, 'command-args') ?? '';
  const writtenName = writtenText.match(/^\S+/)?.[0] ?? '';
  if (writtenName !== decodeEntities(name).trim()) return false;
  // claude may or may not escape `&` and `<` in the arguments, so the written text may match either form.
  const writtenArgs = collapse(writtenText.slice(writtenName.length));
  return writtenArgs === collapse(decodeEntities(args)) || writtenArgs === collapse(args);
}
