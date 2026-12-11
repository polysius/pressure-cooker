// The files a Hand off lists come only from successful tool calls that write files.
import { describe, expect, it } from 'vitest';
import { filesWrittenBy } from '../../src/core/handoff';
import type { Message, MessageBody, MessageId, ThreadId } from '../../src/core/model';

let n = 0;
function message(body: MessageBody): Message {
  n += 1;
  return { id: `msg_${n}` as MessageId, threadId: 'th_1' as ThreadId, author: { kind: 'owner' }, body, createdAt: '2026-01-01T00:00:00Z' };
}
const tool = (name: string, input: unknown, isError = false) =>
  message({ kind: 'tool', toolUseId: `t${n}`, name, input, output: null, isError });

describe('filesWrittenBy', () => {
  it('reads Write, Edit, MultiEdit and NotebookEdit, once each, in first-touch order', () => {
    const files = filesWrittenBy([
      tool('Write', { file_path: 'b.md', content: 'x' }),
      tool('Edit', { file_path: 'a.md' }),
      tool('MultiEdit', { file_path: 'b.md', edits: [] }),
      tool('NotebookEdit', { notebook_path: 'n.ipynb' }),
      tool('Edit', { file_path: 'a.md' }),
    ]);
    expect(files).toEqual(['b.md', 'a.md', 'n.ipynb']);
  });

  it('ignores reads, other tools, text, failed calls and inputs without a path', () => {
    const files = filesWrittenBy([
      tool('Read', { file_path: 'read.md' }),
      tool('Bash', { command: 'echo > x' }),
      tool('Write', { file_path: 'failed.md' }, true),
      tool('Write', {}),
      tool('Write', null),
      tool('Write', { file_path: 5 }),
      tool('NotebookEdit', { file_path: 'wrong-field.ipynb' }),
      message({ kind: 'text', markdown: 'I wrote file.md' }),
    ]);
    expect(files).toEqual([]);
  });
});
