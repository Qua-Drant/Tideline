// S2 non-target baseline tests:
// 1. src/data/dates.ts outputs match HOST.weekStart / weekEnd / monthEnd identically across edge dates.
// 2. Multiple Index instances have isolated zoteroFolders without cross-pollution, while kindOf(path) stays backward-compatible.
// 3. src/data/ has zero node:* imports and root tsconfig.json keeps "types": [].
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {weekEnd, weekStart, monthEnd} from '../../src/data/dates.ts';
import {Index, kindOf} from '../../src/data/index.ts';
import {HOST} from '../../src/host.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let passed = 0;

function check(name, fn) {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

// 1. Pure date functions parity with HOST
check('dates.ts 与 HOST.weekStart/weekEnd/monthEnd 全边界逐一等价', () => {
  const samples = [
    ['2026-10-29', '2026-10-26', '2026-11-01', '2026-10-31'],
    ['2026-11-01', '2026-10-26', '2026-11-01', '2026-11-30'], // Sunday
    ['2026-10-26', '2026-10-26', '2026-11-01', '2026-10-31'], // Monday
    ['2024-02-15', '2024-02-12', '2024-02-18', '2024-02-29'], // Leap year Feb
    ['2026-02-15', '2026-02-09', '2026-02-15', '2026-02-28'], // Non-leap Feb
    ['2026-01-01', '2025-12-29', '2026-01-04', '2026-01-31'], // Cross-year Monday
    ['2026-12-31', '2026-12-28', '2027-01-03', '2026-12-31'], // Year end
  ];
  for (const [d, ws, we, me] of samples) {
    assert.equal(weekStart(d), ws);
    assert.equal(weekEnd(d), we);
    assert.equal(monthEnd(d), me);
    assert.equal(HOST.weekStart(d), ws);
    assert.equal(HOST.weekEnd(d), we);
    assert.equal(HOST.monthEnd(d), me);
  }
});

// 2. Multi-instance Index ZOTERO isolation & backward compatibility
{
  const makeSource = map => ({
    files: () => [...map.keys()].map(p => ({path: p})),
    frontmatter: p => (map.has(p) ? {title: p} : null),
    read: async p => map.get(p) || '',
    onChange: () => () => {},
  });
  const srcA = makeSource(new Map([['ZoteroA/a2024.md', '---\ntitle: A\n---\n'], ['ZoteroB/b2024.md', '---\ntitle: B\n---\n']]));
  const srcB = makeSource(new Map([['ZoteroA/a2024.md', '---\ntitle: A\n---\n'], ['ZoteroB/b2024.md', '---\ntitle: B\n---\n']]));
  const ixA = new Index(srcA);
  const ixB = new Index(srcB);
  await ixA.setZoteroFolders(['ZoteroA']);
  await ixB.setZoteroFolders(['ZoteroB']);
  await ixA.build();
  await ixB.build();

  check('Index 多实例 zoteroFolders 互不污染且 kindOf 兼容原有单参调用', () => {
    assert.equal(ixA.literature.has('ZoteroA/a2024.md'), true);
    assert.equal(ixA.literature.has('ZoteroB/b2024.md'), false);
    assert.equal(ixB.literature.has('ZoteroB/b2024.md'), true);
    assert.equal(ixB.literature.has('ZoteroA/a2024.md'), false);
    assert.equal(kindOf('任务/a.md'), 'task');
    assert.equal(kindOf('ZoteroA/a2024.md'), null);
    assert.equal(kindOf('ZoteroA/a2024.md', ['ZoteroA']), 'literature');
  });
}

// 3. Root plugin constraints
check('src/data/ 零 node:* 导入且根 tsconfig.json 保持 types: []', () => {
  const dataDir = path.join(repoRoot, 'src/data');
  for (const name of fs.readdirSync(dataDir)) {
    if (!name.endsWith('.ts')) continue;
    const text = fs.readFileSync(path.join(dataDir, name), 'utf8');
    assert.ok(!/from\s+['"]node:/.test(text), `Unexpected node:* import in src/data/${name}`);
  }
  const tsconfig = JSON.parse(fs.readFileSync(path.join(repoRoot, 'tsconfig.json'), 'utf8'));
  assert.deepEqual(tsconfig.compilerOptions.types, []);
});

console.log(`test-core-baseline: ${passed} checks passed`);
