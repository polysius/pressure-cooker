// A Board with a scratch root folder, for tests of the server and the MCP server. No test may use the home folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openBoard, type Board } from '../../src/core/board';
import { FolderStore } from '../../src/core/folders';

export interface ScratchBoard {
  board: Board;
  folders: FolderStore;
  /** The root folder, which exists and is empty. */
  root: string;
  /** Closes the Board and removes the root folder. */
  dispose(): void;
}

export function scratchBoard(): ScratchBoard {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pressure-cooker-root-'));
  const board = openBoard(':memory:', { defaultRootFolder: root });
  const folders = new FolderStore(() => board.getSettings().rootFolder);
  return {
    board,
    folders,
    root,
    dispose() {
      board.close();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}
