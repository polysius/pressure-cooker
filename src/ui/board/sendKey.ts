// What a key press in a composer does: send the Message, or leave the browser to add a new line.

export interface SendKeyEvent {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  /** True while an input method (IME) is turning keystrokes into text. Its Enter picks a candidate. */
  isComposing: boolean;
}

export type SendKeyAction = 'send' | 'newline';

/** Enter sends, Shift+Enter adds a new line, and Ctrl or Cmd with Enter still sends. */
export function sendKeyAction(event: SendKeyEvent): SendKeyAction {
  if (event.key !== 'Enter' || event.isComposing) return 'newline';
  if (event.ctrlKey || event.metaKey) return 'send';
  return event.shiftKey ? 'newline' : 'send';
}

/** Whether the key press is an Enter that sends. Other keys are not the rule's business. */
export function sendsMessage(event: SendKeyEvent): boolean {
  return event.key === 'Enter' && sendKeyAction(event) === 'send';
}
