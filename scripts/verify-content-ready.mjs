// Additive CONTENT-READY gate. Keep the N4-bound package.json unchanged.
// Build first; these tests exercise the built Pages Worker as well as source.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tsx = resolve(root, 'node_modules/tsx/dist/cli.mjs');
const suites = [
  'tests/admin-page-write-boundaries.test.ts',
  'tests/social-post-capture.test.ts',
  'tests/social-capture-runtime.test.ts',
  'tests/content-ready-02-knowledge-authoring.test.ts',
  'tests/knowledge-10-ask-suite.test.ts',
  'tests/story-page-render.test.ts',
  'tests/content-ready-02-knowledge-render.test.ts',
  'tests/content-ready-runtime.test.ts',
  'tests/content-ready-integration-runtime.test.ts',
  'tests/content-ready-publication-gate.test.ts',
];
let failures = 0;
for (const suite of suites) {
  console.log(`\nCONTENT-READY suite: ${suite}`);
  const result = spawnSync(process.execPath, [tsx, suite], { cwd: root, env: process.env, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    failures++;
    console.error(`FAILED ${suite}: ${result.error?.message ?? result.status}`);
  }
}
console.log(`CONTENT-READY: ${suites.length - failures}/${suites.length} suites passed`);
process.exitCode = failures ? 1 : 0;
