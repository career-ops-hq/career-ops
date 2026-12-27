// tests/suite-ignores-inherited-pdf-index.test.mjs — a CAREER_OPS_PDF_INDEX set
// in the developer's shell must not reach the suite.
//
// The override outranks the workspace a fixture pins, so the render suites
// appended their fixture rows to the developer's own index and still passed.
// tests/helpers.mjs blanks it when it loads. The child here starts with the
// override, the way a suite started from such a shell does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NODE, ROOT, SANDBOX_DATA_ROOT } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

test('with the helpers loaded, a fixture tracker resolves to its own PDF index', () => {
  const theirs = join(SANDBOX_DATA_ROOT, 'theirs', 'pdf-index.tsv');
  const fixture = join(SANDBOX_DATA_ROOT, 'fixture', 'data');
  const resolve = (first) => {
    const r = spawnSync(NODE, ['--input-type=module', '-e', `${first}
const { resolvePdfIndexPath } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'tracker-utils.mjs')).href)});
console.log('INDEX=' + resolvePdfIndexPath(${JSON.stringify(join(fixture, 'applications.md'))}));`], {
      encoding: 'utf-8', timeout: 60_000, env: { ...process.env, CAREER_OPS_PDF_INDEX: theirs },
    });
    assert.equal(r.status, 0, describeSpawn(r));
    return r.stdout.match(/^INDEX=(.*)$/m)?.[1];
  };
  assert.equal(resolve(`await import(${JSON.stringify(pathToFileURL(join(ROOT, 'tests', 'helpers.mjs')).href)});`), join(fixture, 'pdf-index.tsv'));
  // Without the helpers the override decides, so the check above can fail.
  assert.equal(resolve(''), theirs);
});
