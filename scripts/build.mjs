// Builds Janko into dist/:
//   dist/main.cjs  the Electron main process (board core, API, Agent engine)
//   dist/ui/       the React UI, served by the board core's HTTP server
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';

const node = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'warning',
};

await Promise.all([
  esbuild({ ...node, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs', external: ['electron'] }),
  viteBuild({ configFile: 'vite.config.ts', logLevel: 'warn' }),
]);
