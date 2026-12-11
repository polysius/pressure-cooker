// The folder picker route, with the native dialog replaced by a stub.
import { afterEach, describe, expect, it } from 'vitest';
import { openBoard } from '../../src/core/board';
import { startServer, type RunningServer } from '../../src/server/server';

type PickFolder = NonNullable<Parameters<typeof startServer>[0]['pickFolder']>;

let server: RunningServer | undefined;

afterEach(async () => {
  await server?.close();
});

async function serverWith(pickFolder?: PickFolder) {
  server = await startServer({ board: openBoard(':memory:'), port: 0, pickFolder });
  return server;
}

async function pick(body?: unknown) {
  const response = await fetch(`${server!.url}/api/dialogs/folder`, {
    method: 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as any };
}

describe('POST /api/dialogs/folder', () => {
  it('answers with the folder the Owner picked', async () => {
    await serverWith(async () => 'C:\\Projects\\site');
    expect(await pick({})).toEqual({ status: 200, json: { path: 'C:\\Projects\\site' } });
  });

  it('answers null when the Owner cancels', async () => {
    await serverWith(async () => null);
    expect(await pick({})).toEqual({ status: 200, json: { path: null } });
  });

  it('passes the title and default path to the picker', async () => {
    const seen: unknown[] = [];
    await serverWith(async (options) => {
      seen.push(options);
      return null;
    });
    await pick({ title: 'Choose a folder', defaultPath: 'C:\\Projects' });
    expect(seen).toEqual([{ title: 'Choose a folder', defaultPath: 'C:\\Projects' }]);
  });

  it('accepts a request with no body', async () => {
    await serverWith(async () => null);
    expect((await pick()).status).toBe(200);
  });

  it('answers 501 when this Janko has no picker', async () => {
    await serverWith();
    expect(await pick({})).toEqual({ status: 501, json: { error: 'This Janko cannot open a folder picker.' } });
  });

  it('answers 400 for a body that does not fit', async () => {
    await serverWith(async () => null);
    expect((await pick({ title: 5 })).status).toBe(400);
    expect((await pick({ extra: true })).status).toBe(400);
  });
});
