// The composer's key rule: Enter sends, Shift+Enter adds a new line.
import { describe, expect, it } from 'vitest';
import { sendKeyAction, sendsMessage, type SendKeyEvent } from '../../src/ui/board/sendKey';

const press = (overrides: Partial<SendKeyEvent> = {}): SendKeyEvent => ({
  key: 'Enter',
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  isComposing: false,
  ...overrides,
});

describe('sendKeyAction', () => {
  it('sends on Enter', () => {
    expect(sendKeyAction(press())).toBe('send');
  });

  it('adds a new line on Shift+Enter', () => {
    expect(sendKeyAction(press({ shiftKey: true }))).toBe('newline');
  });

  it('still sends on Ctrl+Enter and Cmd+Enter', () => {
    expect(sendKeyAction(press({ ctrlKey: true }))).toBe('send');
    expect(sendKeyAction(press({ metaKey: true }))).toBe('send');
  });

  it('never sends while an IME composition is in progress', () => {
    expect(sendKeyAction(press({ isComposing: true }))).toBe('newline');
    expect(sendKeyAction(press({ isComposing: true, ctrlKey: true }))).toBe('newline');
  });
});

describe('sendsMessage', () => {
  it('ignores keys other than Enter', () => {
    expect(sendsMessage(press({ key: 'a' }))).toBe(false);
    expect(sendsMessage(press({ key: 'a', ctrlKey: true }))).toBe(false);
  });

  it('is true for the Enter that sends and false for Shift+Enter', () => {
    expect(sendsMessage(press())).toBe(true);
    expect(sendsMessage(press({ shiftKey: true }))).toBe(false);
  });
});
