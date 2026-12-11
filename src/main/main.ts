import { app, BrowserWindow, dialog } from 'electron';
import path from 'node:path';
import { openBoard } from '../core/board';
import { startServer, type RunningServer } from '../server/server';

// Test runs point JANKO_DATA_DIR at a scratch folder so they never touch the real Board.
// It has to be applied before anything reads the userData path.
const dataDirOverride = process.env.JANKO_DATA_DIR;
if (dataDirOverride) app.setPath('userData', path.resolve(dataDirOverride));

const DEFAULT_PORT = 4317;

function createWindow(url: string): void {
  const window = new BrowserWindow({ width: 1280, height: 820, title: 'Janko' });
  void window.loadURL(url);
}

async function start(): Promise<RunningServer> {
  const board = openBoard(path.join(app.getPath('userData'), 'board.sqlite'));
  // JANKO_PORT=0 lets the smoke test pick a free port without clashing with a running Janko.
  const port = process.env.JANKO_PORT === undefined ? DEFAULT_PORT : Number(process.env.JANKO_PORT);
  const server = await startServer({ board, port, uiDir: path.join(__dirname, 'ui') });
  app.on('will-quit', () => {
    void server.close();
    board.close();
  });
  return server;
}

function reportStartupFailure(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  console.error(JSON.stringify({ event: 'janko.startup-failed', code, message }));
  const detail =
    code === 'EADDRINUSE'
      ? 'Another Janko may already be running on this port. Set JANKO_PORT to pick another port.'
      : message;
  dialog.showErrorBox('Janko could not start', detail);
  app.exit(1);
}

app.whenReady().then(async () => {
  const server = await start();
  createWindow(server.url);
  console.log(JSON.stringify({ event: 'janko.ready', url: server.url, dataDir: app.getPath('userData') }));
}).catch(reportStartupFailure);

app.on('window-all-closed', () => app.quit());
