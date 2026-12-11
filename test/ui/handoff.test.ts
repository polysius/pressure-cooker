// The Hand off form's decisions: the target Channel and the brief.
import { describe, expect, it } from 'vitest';
import type { Channel, ChannelId } from '../../src/core/model';
import { composeBrief, handOffBody, handOffTarget } from '../../src/ui/board/briefs';

const channel = (name: string): Channel => ({
  id: `ch_${name}` as ChannelId,
  name,
  projectFolder: null,
  starter: null,
  createdAt: '2026-01-01T00:00:00Z',
});
const general = channel('general');
const grill = channel('grill-me');
const build = channel('build');
const other = channel('other');

describe('handOffTarget', () => {
  it('sends #grill-me to #build', () => {
    expect(handOffTarget([general, grill, build], grill)).toBe(build);
  });

  it("otherwise picks the first Channel that is not the Agent's own", () => {
    expect(handOffTarget([general, grill, build], build)).toBe(general);
    expect(handOffTarget([general, grill, build], general)).toBe(grill);
    expect(handOffTarget([general, grill, other], grill)).toBe(general);
  });

  it("falls back to the Agent's own Channel when it is the only one", () => {
    expect(handOffTarget([grill], grill)).toBe(grill);
  });
});

describe('composeBrief', () => {
  it('puts the Starter command on top, and leaves a brief without a Starter alone', () => {
    expect(composeBrief({ command: '/pstack:poteto-mode', model: null, effort: null }, 'Do it')).toBe('/pstack:poteto-mode\n\nDo it');
    expect(composeBrief({ command: '/grill-with-docs', model: null, effort: null }, '')).toBe('/grill-with-docs');
    expect(composeBrief(null, 'Do it')).toBe('Do it');
  });
});

describe('handOffBody', () => {
  it('names the source and lists the files', () => {
    expect(handOffBody('grill-1', grill, ['docs/a.md', 'docs/b.md'])).toBe(
      'Handed off from grill-1 in #grill-me. It wrote or edited these files:\n\n- docs/a.md\n- docs/b.md',
    );
  });

  it('says so when the Agent wrote no files', () => {
    expect(handOffBody('grill-1', grill, [])).toBe('Handed off from grill-1 in #grill-me. It wrote no files.');
  });
});
