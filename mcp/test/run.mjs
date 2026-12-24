import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const mcpRoot = path.resolve(here, '..');

const SUITES = [
  'test-core-baseline.mjs',
  'test-security.mjs',
  'test-concurrency-undo.mjs',
  'test-e2e-stdio.mjs',
  'test-r1-regressions.mjs',
  'test-r2-regressions.mjs',
  'test-sanitize.mjs',
  'test-linked-names.mjs',
  'test-link-fields.mjs',
  'test-entry-paths.mjs',
  'test-batch-a-goals.mjs',
  'test-batch-a-ideas.mjs',
  'test-batch-a-review.mjs',
  'test-batch-a-e2e.mjs',
  'test-untitled-ideas.mjs',
];

const failed = [];
for (const suite of SUITES) {
  console.log(`\n—— ${suite}`);
  const r = spawnSync(process.execPath, [path.join(here, suite)], {
    cwd: mcpRoot,
    stdio: 'inherit',
  });
  if (r.status !== 0) failed.push(suite);
}

console.log(failed.length ? `\n✗ MCP tests failed: ${failed.join(', ')}` : `\n✓ All ${SUITES.length} MCP test suites passed`);
process.exitCode = failed.length ? 1 : 0;
