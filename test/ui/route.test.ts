// The URL hash that names the open Thread.
import { describe, expect, it } from 'vitest';
import { hashForThread, threadIdFromHash } from '../../src/ui/board/route';

describe('thread hash', () => {
  it('round-trips a Thread id and ignores other hashes', () => {
    expect(threadIdFromHash(hashForThread('th_abc-123' as never))).toBe('th_abc-123');
    expect(threadIdFromHash('')).toBeNull();
    expect(threadIdFromHash('#/thread/')).toBeNull();
    expect(threadIdFromHash('#/other/th_1')).toBeNull();
  });
});
