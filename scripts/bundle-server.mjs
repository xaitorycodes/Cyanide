import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('dist-electron');
fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: ['server.ts'],
  outfile: path.join(outDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  external: ['vite', 'express', 'cookie-parser', 'dotenv', '@google/genai'],
  banner: {
    js: "import { createRequire as __yumaCreateRequire } from 'node:module'; const require = __yumaCreateRequire(import.meta.url);",
  },
});

console.log('Bundled Windows Electron backend -> dist-electron/server.mjs');
