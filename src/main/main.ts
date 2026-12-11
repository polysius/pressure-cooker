import { app, BrowserWindow, dialog, Notification as ToastNotification } from 'electron';
import os from 'node:os';
import path from 'node:path';
import { openBoard } from '../core/board';
import { FolderStore } from '../core/folders';
import { AgentEngine } from '../engine/engine';
import { startServer, type RunningServer } from '../server/server';
import { type Notification } from './notifications';
import { watchBoard } from './notifier';

// Test runs point PRESSURE_COOKER_DATA_DIR at a scratch folder so they never touch the real Board.
// It has to be applied before anything reads the userData path.
const dataDirOverride = process.env.PRESSURE_COOKER_DATA_DIR;
if (dataDirOverride) app.setPath('userData', path.resolve(dataDirOverride));

// One Pressure Cooker at a time: a second launch (such as the desktop shortcut) brings the first forward instead of
// failing on the port. This comes after userData is set, so a scratch instance has its own lock.
const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) app.quit();

const DEFAULT_PORT = 4317;

let mainWindow: BrowserWindow | null = null;

function createWindow(url: string): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    title: 'Pressure Cooker',
    // __dirname is dist/, so the icon sits one folder up. scripts/make-icon.mjs draws it.
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
  });
  // Quitting takes up to 5 s while the Agents stop. A destroyed window must not be touched in that time, by a
  // second launch, a notification click or a toast check, so the reference goes as soon as the window does.
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  void mainWindow.loadURL(url);
}

/** Shows a Windows notification unless the Owner is already looking at Pressure Cooker, as Slack does. */
function showNotification(notification: Notification): void {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return;
  const toast = new ToastNotification({ title: notification.title, body: notification.body });
  toast.on('click', () => openThread(notification.threadId));
  toast.show();
  console.log(JSON.stringify({ event: 'pressure-cooker.notification', ...notification }));
}

/** Brings the window forward and points its URL hash at the Thread, which the UI follows. */
function openThread(threadId: string): void {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  window.webContents.executeJavaScript(`location.hash = ${JSON.stringify(`#/thread/${threadId}`)}`).catch(() => {
    // The window closed in between, so there is nothing left to open.
  });
}

/** The Browse buttons reach this through POST /api/dialogs/folder, so the UI needs no preload or IPC (ADR 0003). */
async function pickFolder(options: { title?: string; defaultPath?: string }): Promise<string | null> {
  const parent = mainWindow ?? undefined;
  // A dialog behind another window looks like a hang, so bring Pressure Cooker forward first.
  parent?.focus();
  const dialogOptions = { ...options, properties: ['openDirectory' as const, 'createDirectory' as const] };
  const result = parent ? await dialog.showOpenDialog(parent, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

async function start(): Promise<RunningServer> {
  const dataDir = app.getPath('userData');
  // Test runs set PRESSURE_COOKER_ROOT to a scratch folder, so they never make folders in the Owner's home.
  const defaultRootFolder = process.env.PRESSURE_COOKER_ROOT ?? path.join(os.homedir(), 'Pressure Cooker');
  const board = openBoard(path.join(dataDir, 'board.sqlite'), { defaultRootFolder });
  const folders = new FolderStore(() => board.getSettings().rootFolder);
  board.seedDefaultChannels();
  // Before the engine starts, so every Agent's folder exists when it is woken.
  folders.repair(board);
  const engine = new AgentEngine({
    board,
    dataDir,
    // `claude` is looked up on PATH. PRESSURE_COOKER_CLAUDE_COMMAND points at another build of it.
    claude: { command: process.env.PRESSURE_COOKER_CLAUDE_COMMAND ?? 'claude', prefixArgs: [] },
    // Electron runs the MCP script as plain Node when ELECTRON_RUN_AS_NODE is set, so no separate Node is needed.
    mcp: { command: process.execPath, args: [path.join(__dirname, 'mcp.cjs')], env: { ELECTRON_RUN_AS_NODE: '1' } },
  });

  // PRESSURE_COOKER_PORT=0 lets the smoke test pick a free port without clashing with a running Pressure Cooker.
  const port = process.env.PRESSURE_COOKER_PORT === undefined ? DEFAULT_PORT : Number(process.env.PRESSURE_COOKER_PORT);
  const server = await startServer({ board, port, uiDir: path.join(__dirname, 'ui'), agents: engine, folders, pickFolder });
  engine.start(server.url);
  // After the engine's own start-up changes, so only what happens from here on is announced.
  const stopWatching = watchBoard(board, showNotification);

  // Electron does not wait for async work on quit, so hold the quit until the Agents' processes are gone.
  let cleanedUp = false;
  app.on('will-quit', (event) => {
    if (cleanedUp) return;
    event.preventDefault();
    void (async () => {
      stopWatching();
      await engine.shutdown();
      await server.close();
      board.close();
      cleanedUp = true;
      app.quit();
    })();
  });
  return server;
}

function reportStartupFailure(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  console.error(JSON.stringify({ event: 'pressure-cooker.startup-failed', code, message }));
  const detail =
    code === 'EADDRINUSE'
      ? 'Another Pressure Cooker may already be running on this port. Set PRESSURE_COOKER_PORT to pick another port.'
      : message;
  dialog.showErrorBox('Pressure Cooker could not start', detail);
  app.exit(1);
}

app.on('second-instance', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

async function startApp(): Promise<void> {
  await app.whenReady();
  // Windows shows notifications only for an app with an identity.
  app.setAppUserModelId('Pressure Cooker');
  const server = await start();
  createWindow(server.url);
  console.log(JSON.stringify({ event: 'pressure-cooker.ready', url: server.url, dataDir: app.getPath('userData') }));
}

// A second instance has already asked to quit. It must not open the Board or take the port.
if (hasInstanceLock) startApp().catch(reportStartupFailure);

app.on('window-all-closed', () => app.quit());
