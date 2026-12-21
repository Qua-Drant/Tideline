import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const outdir = path.join(dir, 'dist');
const outfile = path.join(outdir, 'tideline-mcp.mjs');
fs.mkdirSync(outdir, {recursive: true});

const SHEBANG = '#!/usr/bin/env node';

const result = await esbuild.build({
  entryPoints: [path.join(dir, 'src/cli.ts')],
  outfile,
  absWorkingDir: dir,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  minify: false,
  logLevel: 'warning',
  metafile: true,
  write: false,
  banner: {
    js: [
      "import {createRequire as __tidelineCreateRequire} from 'node:module';",
      'const require = __tidelineCreateRequire(import.meta.url);',
    ].join('\n'),
  },
});

// Plain code-point comparison (no locale), so the banner order is the same on every machine.
const byCodePoint = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// Third-party packages that actually ended up in the single file, read from esbuild's metafile
// (the innermost node_modules/<pkg>/ of every bundled input), each with its own license text.
function bundledPackages(metafile){
  const dirs = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const parts = input.split('/');
    const at = parts.lastIndexOf('node_modules');
    if (at < 0) continue;
    const take = parts[at + 1]?.startsWith('@') ? 3 : 2;
    dirs.add(parts.slice(0, at + take).join('/'));
  }
  return [...dirs].map(rel => {
    const pkgDir = path.join(dir, rel);
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    const license = typeof pkg.license === 'string' ? pkg.license.trim() : '';
    const file = fs.readdirSync(pkgDir).sort().find(f => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
    if (!license || !file) throw new Error(`Bundled package ${pkg.name} has no license field or license file; refusing to build without its notice`);
    return {name: pkg.name, version: pkg.version, license, text: fs.readFileSync(path.join(pkgDir, file), 'utf8').trim()};
  }).sort((a, b) => byCodePoint(a.name, b.name) || byCodePoint(a.version, b.version));
}

const packages = bundledPackages(result.metafile);
const notices = [
  'tideline-mcp: Tideline MCP server (single-file bundle)\nSPDX-License-Identifier: LicenseRef-MITNC-1.0\n\n' + fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8').trim(),
  'Third-party runtime packages bundled into this file:\n' + packages.map(p => `- ${p.name}@${p.version} (${p.license})`).join('\n'),
  ...packages.map(p => `${p.name}@${p.version} (${p.license})\n\n${p.text}`),
];
const licenseBanner = '/*!\n' + notices.join('\n\n----------------------------------------\n\n').replace(/\*\//g, '* /') + '\n*/';

const code = result.outputFiles[0].text.replace(/^#![^\n]*\n/, '');
fs.writeFileSync(outfile, `${SHEBANG}\n${licenseBanner}\n${code}`);

const size = fs.statSync(outfile).size;
console.log(`Built ${path.relative(dir, outfile)} (${size} bytes, ${packages.length} third-party packages)`);
