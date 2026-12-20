import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const outdir = path.join(dir, 'dist');
const outfile = path.join(outdir, 'tideline-mcp.mjs');
fs.mkdirSync(outdir, {recursive: true});

await esbuild.build({
  entryPoints: [path.join(dir, 'src/cli.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  minify: false,
  logLevel: 'warning',
  banner: {
    js: [
      '#!/usr/bin/env node',
      "import {createRequire as __tidelineCreateRequire} from 'node:module';",
      'const require = __tidelineCreateRequire(import.meta.url);',
    ].join('\n'),
  },
});

const size = fs.statSync(outfile).size;
console.log(`Built ${path.relative(dir, outfile)} (${size} bytes)`);
