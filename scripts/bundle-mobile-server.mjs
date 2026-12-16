// Bundles Cyanide's server for the Android app (runs on-device via @capawesome/capacitor-nodejs).
// Output: dist/nodejs/{package.json, index.mjs, server.mjs} — copied into the APK by `cap sync`.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('dist', 'nodejs');
fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: ['server.ts'],
  outfile: path.join(outDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Vite is only imported in development; everything else is bundled (no node_modules on the phone)
  external: ['vite', 'bufferutil', 'utf-8-validate'],
  legalComments: 'none',
  banner: {
    js: "import { createRequire as __yumaCreateRequire } from 'node:module'; const require = __yumaCreateRequire(import.meta.url);",
  },
});

fs.writeFileSync(
  path.join(outDir, 'package.json'),
  JSON.stringify({ name: 'cyanide-mobile-server', version: '1.0.0', private: true, type: 'module', main: 'index.mjs' }, null, 2),
);

fs.writeFileSync(
  path.join(outDir, 'index.mjs'),
  `// Android launcher for Cyanide's on-device server
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let dataDir = path.dirname(fileURLToPath(import.meta.url));
try {
  const { app } = require('bridge');
  dataDir = app.datadir();
  // Let Android pause the app normally; the server just idles in the background
  app.on('pause', (lock) => lock.release());
} catch {
  // bridge only exists inside the app
}

process.env.NODE_ENV = 'production';
process.env.PORT = '38420';
process.env.YUMA_HOST = '127.0.0.1';
process.env.APP_URL = 'http://127.0.0.1:38420';
process.env.YUMA_DATA_DIR = dataDir;
process.env.YUMA_DIST_DIR = path.join(dataDir, 'no-static');
process.env.CYANIDE_SINGLE_USER = '1';

await import('./server.mjs');
`,
);

const kb = Math.round(fs.statSync(path.join(outDir, 'server.mjs')).size / 1024);
console.log(`Bundled Android backend -> dist/nodejs/server.mjs (${kb} KB)`);
