import * as esbuild from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dev = process.argv.includes('--dev');
const outDir = resolve(__dirname, '../web');

mkdirSync(outDir, { recursive: true });

const result = await esbuild.build({
  entryPoints: [resolve(__dirname, 'src/main.jsx')],
  bundle: true,
  minify: !dev,
  sourcemap: dev,
  jsx: 'automatic',
  format: 'iife',
  target: ['es2020'],
  outfile: resolve(outDir, 'app.js'),
  define: { 'process.env.NODE_ENV': dev ? '"development"' : '"production"' },
  logLevel: 'info',
});

// Inline CSS into style.css output
const cssResult = await esbuild.build({
  entryPoints: [resolve(__dirname, 'src/styles.css')],
  bundle: true,
  minify: !dev,
  outfile: resolve(outDir, 'style.css'),
  logLevel: 'info',
});

// Write index.html
writeFileSync(resolve(outDir, 'index.html'), `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>keyvault</title>
    <link rel="stylesheet" href="/style.css">
  </head>
  <body>
    <div id="root"></div>
    <script src="/app.js"></script>
  </body>
</html>
`);

console.log('Build complete →', outDir);
