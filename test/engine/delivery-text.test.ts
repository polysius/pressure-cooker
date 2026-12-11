// How a Delivery is worded, as pure functions.
import { describe, expect, it } from 'vitest';
import type { Agent, AgentId, Channel, ChannelId, GuestId, Thread, ThreadId } from '../../src/core/model';
import { deliveryText, withTranscript } from '../../src/engine/delivery-text';

const recipient = { id: 'ag_1' as AgentId, name: 'janko' } as Agent;
const channel = { id: 'ch_1' as ChannelId, name: 'build' } as Channel;
const own: Thread = {
  id: 'th_1' as ThreadId,
  channelId: channel.id,
  title: 'Fix login',
  labels: {},
  createdBy: { kind: 'owner' },
  createdAt: '',
  lastActivityAt: '', ownerSeenAt: null, mentionAt: null, yourTurnAt: null,
  kind: 'agent',
  agentId: recipient.id,
  folder: 'C:\\root\\build\\fix-login',
};

describe('withTranscript', () => {
  it("puts the Note's earlier Messages first, one author per line, then the Owner's Message as written", () => {
    const text = withTranscript(
      [
        { author: { kind: 'owner' }, authorName: '', markdown: 'The login page is slow' },
        { author: { kind: 'guest', guestId: 'gu_1' as GuestId }, authorName: 'visitor', markdown: 'I see it too' },
      ],
      '@janko look into it',
    );
    expect(text).toBe('Earlier in this Thread:\nthe Owner: The login page is slow\nvisitor (a Guest): I see it too\n\n@janko look into it');
  });

  it('is the Message itself when nothing came before it', () => {
    expect(withTranscript([], '/grill-with-docs go')).toBe('/grill-with-docs go');
  });
});

describe('deliveryText', () => {
  const base = { recipient, thread: own, channel };

  it("passes the Owner's words in the Agent's own Thread through untouched", () => {
    expect(deliveryText({ ...base, author: { kind: 'owner' }, authorName: '', markdown: 'and then?' })).toBe('and then?');
  });

  it('adds the transcript only to the start Message', () => {
    const earlier = [{ author: { kind: 'owner' } as const, authorName: '', markdown: 'idea' }];
    const text = deliveryText({ ...base, author: { kind: 'owner' }, authorName: '', markdown: '@janko go', earlier });
    expect(text).toBe('Earlier in this Thread:\nthe Owner: idea\n\n@janko go');
  });

  it('names an Agent author by its Thread, since every Agent is @janko', () => {
    const elsewhere = { ...own, id: 'th_9' as ThreadId, title: 'Other work', agentId: 'ag_9' as AgentId };
    const text = deliveryText({
      ...base,
      thread: elsewhere,
      author: { kind: 'agent', agentId: 'ag_2' as AgentId },
      authorName: 'janko',
      authorThread: { id: 'th_2' as ThreadId, title: 'Review the PR' },
      markdown: 'can you check this?',
    });
    expect(text).toContain('[Pressure Cooker] @janko of the thread "Review the PR" (id th_2) wrote in the thread "Other work" (id th_9) in #build:');
    expect(text).toContain('janko `reply` tool with thread_id th_9');
  });

  it('names a Guest and Pressure Cooker', () => {
    const elsewhere = { ...own, id: 'th_9' as ThreadId, agentId: 'ag_9' as AgentId };
    const guest = deliveryText({ ...base, thread: elsewhere, author: { kind: 'guest', guestId: 'gu_1' as GuestId }, authorName: 'visitor', markdown: 'hi' });
    expect(guest).toContain('[Pressure Cooker] visitor (a Guest) wrote');
    const app = deliveryText({ ...base, thread: elsewhere, author: { kind: 'app' }, authorName: '', markdown: 'hi' });
    expect(app).toContain('[Pressure Cooker] Pressure Cooker wrote');
  });
});
