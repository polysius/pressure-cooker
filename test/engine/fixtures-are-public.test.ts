// The fixtures are recordings of real claude sessions in a public repo. claude echoes local paths back in tool
// results, so a re-recording could publish the Owner's user name. scripts/scrub-local-paths.mjs removes them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const fixturesDir = path.join(import.meta.dirname, '..', 'fixtures', 'claude');
const fixtures = fs.readdirSync(fixturesDir).filter((name) => name.endsWith('.jsonl'));

// A user folder in any of the forms a JSON line can hold it: C:\Users\x, C:\\Users\\x, /Users/x or /home/x.
const userFolder = /[A-Za-z]:(\\\\|\\|\/)Users(\\\\|\\|\/)(?!<)|\/(Users|home)\/(?!<)/;

describe('recorded claude fixtures', () => {
  it.each(fixtures)('%s holds no local user folder', (name) => {
    const text = fs.readFileSync(path.join(fixturesDir, name), 'utf8');
    expect(text).not.toMatch(userFolder);
    expect(text.toLowerCase()).not.toContain(os.homedir().toLowerCase().replaceAll('\\', '\\\\'));
  });
});
