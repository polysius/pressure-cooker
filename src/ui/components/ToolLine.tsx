import type { MessageBody } from '../../core/model';

type ToolBody = Extract<MessageBody, { kind: 'tool' }>;

const SUMMARY_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description'];
const SUMMARY_LENGTH = 100;

/** A short view of a tool's input: the command or file path when there is one, else the first text value. */
export function summarizeInput(input: unknown): string {
  if (typeof input === 'string') return clip(input);
  if (typeof input !== 'object' || input === null) return '';
  const fields = input as Record<string, unknown>;
  const key = SUMMARY_KEYS.find((name) => typeof fields[name] === 'string');
  const value = key ? fields[key] : Object.values(fields).find((v) => typeof v === 'string');
  return typeof value === 'string' ? clip(value) : '';
}

function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > SUMMARY_LENGTH ? `${oneLine.slice(0, SUMMARY_LENGTH)}...` : oneLine;
}

function formatInput(input: unknown): string {
  return typeof input === 'string' ? input : JSON.stringify(input, null, 2);
}

/** One collapsed line per tool call. It expands to the full input and output. */
export function ToolLine({ body }: { body: ToolBody }) {
  const pending = body.output === null;
  const state = pending ? 'pending' : body.isError ? 'error' : 'done';

  return (
    <details className={body.parentToolUseId ? 'tool tool-helper' : 'tool'} data-state={state}>
      <summary>
        <span className="tool-name">{body.name}</span>
        <span className="tool-summary">{summarizeInput(body.input)}</span>
        {pending && <span className="tool-state">Running</span>}
        {body.isError && <span className="tool-state">Failed</span>}
      </summary>
      <div className="tool-body">
        <h4>Input</h4>
        <pre>{formatInput(body.input)}</pre>
        <h4>Output</h4>
        <pre>{pending ? 'No output yet.' : body.output || '(empty)'}</pre>
      </div>
    </details>
  );
}
