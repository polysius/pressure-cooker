// Serves the built UI. Unknown paths fall back to index.html so client-side routes survive a reload.
import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

export function serveStatic(uiDir: string, pathname: string, res: ServerResponse): void {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain' }).end('Malformed percent-encoding in the path');
    return;
  }
  const root = path.resolve(uiDir);
  const requested = path.join(root, decoded);
  const insideRoot = requested === root || requested.startsWith(root + path.sep);
  const file = insideRoot && fs.existsSync(requested) && fs.statSync(requested).isFile() ? requested : path.join(root, 'index.html');

  fs.readFile(file, (error, content) => {
    if (error) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': contentTypes[path.extname(file)] ?? 'application/octet-stream' }).end(content);
  });
}
