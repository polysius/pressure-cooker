import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Message } from '../../core/model';
import { useBoard } from '../board/BoardProvider';
import { authorName, formatTime } from '../board/names';
import { RunCardView } from './RunCardView';
import { ToolLine } from './ToolLine';

export function MessageView({ message }: { message: Message }) {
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
