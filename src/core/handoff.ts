// What a Hand-off carries over from the finished Agent: the files it wrote or edited, read from its tool calls.
import type { Message } from './model';

/** The tools that change a file, and the input field that names it. */
const FILE_FIELD_BY_TOOL: Readonly<Record<string, 'file_path' | 'notebook_path'>> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};

function pathWrittenBy(message: Message): string | null {
  const { body } = message;
  if (body.kind !== 'tool') return null;
  // A call that failed changed nothing, so it is not a file the Agent wrote.
  if (body.isError) return null;
  const field = FILE_FIELD_BY_TOOL[body.name];
  if (!field || typeof body.input !== 'object' || body.input === null) return null;
  const value = (body.input as Record<string, unknown>)[field];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** Files the Agent wrote or edited, each once, in the order it first touched them. `messages` are in thread order. */
export function filesWrittenBy(messages: readonly Message[]): string[] {
  const files = new Set<string>();
  for (const message of messages) {
    const file = pathWrittenBy(message);
    if (file) files.add(file);
  }
  return [...files];
}
