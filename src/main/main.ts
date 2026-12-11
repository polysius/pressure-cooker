import { app, BrowserWindow } from 'electron';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Test runs point JANKO_DATA_DIR at a scratch folder so they never touch the real Board.
// It has to be applied before anything reads the userData path.
const dataDirOverride = process.env.JANKO_DATA_DIR;
if (dataDirOverride) app.setPath('userData', path.resolve(dataDirOverride));

function openBoardDatabase(): DatabaseSync {
  const db = new DatabaseSync(path.join(app.getPath('userData'), 'board.sqlite'));
  const row = db.prepare('select sqlite_version() as version').get();
  console.log(JSON.stringify({ event: 'janko.sqlite', version: row?.version }));
  return db;
}

function createWindow(): void {
  const window = new BrowserWindow({ width: 1280, height: 820, title: 'Janko' });
  void window.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

app.whenReady().then(() => {
  openBoardDatabase();
  createWindow();
  console.log(JSON.stringify({ event: 'janko.ready', dataDir: app.getPath('userData') }));
});

app.on('window-all-closed', () => app.quit());
