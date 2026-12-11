import type { CSSProperties } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { defaultSettings, type Message } from '../../core/model';
import type { ModeTint } from '../board/mode';
import { useBoard } from '../board/BoardProvider';
import { authorName, formatTime } from '../board/names';
import { RunCardView } from './RunCardView';
import { ToolLine } from './ToolLine';

/** Shows one Message. An Agent Message written in a Mode other than Talking gets that Mode's tint. */
export function MessageView({ message, tint }: { message: Message; tint: ModeTint | null }) {
  const { state } = useBoard();
  const content = <MessageContent message={message} />;
  if (tint === null) return content;

  const colors = state.settings?.modeColors ?? defaultSettings.modeColors;
  return (
    <div
      className={tint === 'buildingSubagent' ? 'mode-tinted mode-subagent' : 'mode-tinted'}
      style={{ '--mode-color': colors[tint] } as CSSProperties}
    >
      {content}
    </div>
  );
}

function MessageContent({ message }: { message: Message }) {
  const { state } = useBoard();
  const { body } = message;

  switch (body.kind) {
    case 'text':
      return (
        <article className="message">
          <header>
            <strong>{authorName(state, message.author)}</strong>
            <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
          </header>
          <div className="markdown">
            <Markdown remarkPlugins={[remarkGfm]}>{body.markdown}</Markdown>
          </div>
        </article>
      );
    case 'tool':
      return <ToolLine body={body} />;
    case 'notice':
      return <p className="note">{body.text}</p>;
    case 'run-card':
      return <RunCardView message={message} body={body} />;
  }
}
