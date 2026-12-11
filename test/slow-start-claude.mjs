// The fake claude after a cold start: it does nothing for SLOW_START_MS, then becomes test/fake-claude.mjs.
// Lets a test act while a process is up but has not read anything yet.
await new Promise((resolve) => setTimeout(resolve, Number(process.env.SLOW_START_MS ?? 3000)));
await import('./fake-claude.mjs');
