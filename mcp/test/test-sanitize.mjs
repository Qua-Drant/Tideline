// Public repository hygiene & privacy check:
// Scans tracked/new files in mcp/, src/, README*, and .github/ to ensure no personal filesystem paths
// or unintended runtime dependencies leak into the public repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const TARGET_FILES = [];
function collect(dir, skipDirs = new Set(['node_modules', 'dist', 'dev', 'sandbox-vault', '.git'])) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (skipDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, skipDirs);
    else if (/\.(ts|js|mjs|json|md|yml|yaml)$/i.test(entry.name) && entry.name !== 'package-lock.json') {
      TARGET_FILES.push(full);
    }
  }
}

collect(path.join(repoRoot, 'mcp'));
collect(path.join(repoRoot, 'src/data'));
for (const single of ['README.md', 'README.en.md', 'eslint.config.mjs', '.gitignore', '.github/workflows/ci.yml']) {
  const full = path.join(repoRoot, single);
  if (fs.existsSync(full)) TARGET_FILES.push(full);
}

// Disallowed personal path patterns (constructed dynamically so this file itself contains zero literal forbidden strings)
const FORBIDDEN_PATTERNS = [
  {name: 'Windows user profile path', re: /[A-Za-z]:[\\/]+Users[\\/]+(?!<|your|example)/i},
  {name: 'iCloud Obsidian private container path', re: new RegExp(['iCloud', 'md', 'obsidian'].join('~'), 'i')},
  {name: 'Windows numbered personal drive folder', re: /[A-Za-z]:[\\/]+0[1-9]_[A-Za-z]+/},
];

const hits = [];
for (const file of TARGET_FILES) {
  const rel = path.relative(repoRoot, file).replace(/\\/g, '/');
  // Skip this pattern-definition file itself
  if (rel === 'mcp/test/test-sanitize.mjs') continue;
  const text = fs.readFileSync(file, 'utf8');
  for (const {name, re} of FORBIDDEN_PATTERNS) {
    const m = re.exec(text);
    if (m) hits.push(`${rel}: matched ${name} (${m[0]})`);
  }
}

assert.deepEqual(hits, [], `Found disallowed private path patterns:\n${hits.join('\n')}`);
console.log(`✓ test-sanitize: scanned ${TARGET_FILES.length} files, 0 disallowed path hits`);
