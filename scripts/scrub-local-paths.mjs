// Replaces this machine's home folder, temp folder and user name with placeholders, so recordings of real
// claude sessions can be committed to a public repo. claude echoes local paths back in tool results, such as
// the output file of a background subagent.
//
// Usage: node scripts/scrub-local-paths.mjs <file>...   rewrites each file in place.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Every way a local path can appear in a JSON line: with backslashes, JSON-escaped backslashes, or slashes. */
function spellings(localPath) {
  const forward = localPath.replaceAll('\\', '/');
  return [localPath.replaceAll('\\', '\\\\'), localPath, forward];
}

export function scrubLocalPaths(text) {
  const replacements = [
    ...spellings(os.tmpdir()).map((spelling) => [spelling, '<tmp>']),
    ...spellings(os.homedir()).map((spelling) => [spelling, '<home>']),
  ];
  let scrubbed = text;
  for (const [local, placeholder] of replacements) scrubbed = scrubbed.split(local).join(placeholder);
  // A user name can still appear on its own, for example inside a path claude shortened.
  const user = os.userInfo().username;
  return user.length > 2 ? scrubbed.replace(new RegExp(`\\b${user}\\b`, 'gi'), '<user>') : scrubbed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const file of process.argv.slice(2)) {
    const before = fs.readFileSync(file, 'utf8');
    const after = scrubLocalPaths(before);
    if (after !== before) fs.writeFileSync(file, after);
    console.log(`${after === before ? 'clean  ' : 'scrubbed'} ${file}`);
  }
}
