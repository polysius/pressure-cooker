import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { Message } from '../../core/model';
import { modeTints } from '../board/mode';
import { MessageView } from './MessageView';
import { WorkingIndicator } from './WorkingIndicator';

/** How far from the bottom still counts as "at the bottom", in pixels. */
const BOTTOM_SLACK = 24;

/** Shows Messages and follows new ones, unless the Owner has scrolled up to read. */
export function MessageList({
  messages,
  resetKey,
  workingText,
}: {
  messages: Message[];
  resetKey: string;
  /** The working indicator's text, or null when the Thread's Agent is not Working. */
  workingText: string | null;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const followingBottom = useRef(true);
  const tints = useMemo(() => modeTints(messages), [messages]);

  // A newly opened Thread starts at its latest Message.
  useEffect(() => {
    followingBottom.current = true;
  }, [resetKey]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && followingBottom.current) element.scrollTop = element.scrollHeight;
  }, [messages, resetKey, workingText === null]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    followingBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_SLACK;
  };

  return (
    <div className="messages" ref={scroller} onScroll={onScroll}>
      {messages.map((message) => (
        <MessageView key={message.id} message={message} tint={tints.get(message.id) ?? null} />
      ))}
      {workingText !== null && <WorkingIndicator text={workingText} />}
    </div>
  );
}
