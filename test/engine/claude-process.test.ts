// The part of ClaudeProcess that does not need a real claude.
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { killTree, type TreeKiller } from '../../src/engine/claude-process';

const alive: ChildProcess[] = [];
afterEach(() => {
  for (const child of alive.splice(0)) child.kill();
});

function startSleeper(): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  alive.push(child);
  return child;
}

const ended = (child: ChildProcess) => new Promise<void>((resolve) => child.once('exit', () => resolve()));

describe('killing a process tree', () => {
  it('ends the process itself when taskkill exits with an error, such as access denied', async () => {
    const child = startSleeper();
    const failing: TreeKiller = () => spawn(process.execPath, ['-e', 'process.exit(5)'], { stdio: 'ignore' });

    const exited = ended(child);
    killTree(child, failing);

    await exited;
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  });

  it('ends the process itself when taskkill cannot be started', async () => {
    const child = startSleeper();
    const missing: TreeKiller = () => spawn('pressure-cooker-no-such-taskkill', [], { stdio: 'ignore' });

    const exited = ended(child);
    killTree(child, missing);

    await exited;
  });

  it('leaves the killing to taskkill when it succeeds', async () => {
    const child = startSleeper();
    // A stand-in that succeeds and ends the process the way taskkill would.
    const succeeding: TreeKiller = (pid) => spawn(process.execPath, ['-e', `process.kill(${pid}); process.exit(0)`], { stdio: 'ignore' });

    const exited = ended(child);
    killTree(child, succeeding);

    await exited;
  });
});
