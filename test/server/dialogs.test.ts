// The folder picker route, with the native dialog replaced by a stub.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startServer, type RunningServer } from '../../src/server/server';
import { scratchBoard, type ScratchBoard } from './helpers';

type PickFolder = NonNullable<Parameters<typeof startServer>[0]['pickFolder']>;

let server: RunningServer | undefined;
let scratch: ScratchBoard | undefined;

afterEach(async () => {
  await server?.close();
  scratch?.dispose();
});

async function serverWith(pickFolder?: PickFolder) {
  scratch = scratchBoard();
  server = await startServer({ board: scratch.board, folders: scratch.folders, port: 0, pickFolder });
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

  it('answers 501 when this server has no picker', async () => {
    await serverWith();
    expect(await pick({})).toEqual({ status: 501, json: { error: 'This server cannot open a folder picker.' } });
  });

  it('answers 400 for a body that does not fit', async () => {
    await serverWith(async () => null);
    expect((await pick({ title: 5 })).status).toBe(400);
    expect((await pick({ extra: true })).status).toBe(400);
  });

  it('answers 409 to a second request while a picker is open, and works again after it closes', async () => {
    let finish: (folder: string | null) => void = () => {};
    let opened = 0;
    await serverWith(() => {
      opened += 1;
      return new Promise((resolve) => (finish = resolve));
    });
    const first = pick({});
    await vi.waitFor(() => expect(opened).toBe(1));

    expect(await pick({})).toEqual({ status: 409, json: { error: 'A folder picker is already open.' } });
    expect(opened).toBe(1);

    finish('C:\\Projects\\site');
    expect(await first).toEqual({ status: 200, json: { path: 'C:\\Projects\\site' } });

    const second = pick({});
    await vi.waitFor(() => expect(opened).toBe(2));
    finish(null);
    expect(await second).toEqual({ status: 200, json: { path: null } });
  });

  it('answers 500 with the reason when the picker throws, and frees the picker', async () => {
    let fail = true;
    await serverWith(async () => {
      if (fail) throw new Error('no window');
      return null;
    });
    expect(await pick({})).toEqual({ status: 500, json: { error: 'Could not open the folder picker: no window' } });
    fail = false;
    expect((await pick({})).status).toBe(200);
  });
});
