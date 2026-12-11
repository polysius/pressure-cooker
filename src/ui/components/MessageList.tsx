import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Message } from '../../core/model';
import { MessageView } from './MessageView';

/** How far from the bottom still counts as "at the bottom", in pixels. */
const BOTTOM_SLACK = 24;

/** Shows Messages and follows new ones, unless the Owner has scrolled up to read. */
export function MessageList({ messages, resetKey }: { messages: Message[]; resetKey: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  const followingBottom = useRef(true);

  // A newly opened Thread starts at its latest Message.
  useEffect(() => {
    followingBottom.current = true;
  }, [resetKey]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && followingBottom.current) element.scrollTop = element.scrollHeight;
  }, [messages, resetKey]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    followingBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_SLACK;
  };

  return (
    <div className="messages" ref={scroller} onScroll={onScroll}>
      {messages.map((message) => (
        <MessageView key={message.id} message={message} />
      ))}
    </div>
  );
}
