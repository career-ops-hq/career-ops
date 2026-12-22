// tests/hired-share-empty-value.test.mjs — an empty `--mark`, `--anonymity`
// or `--weeks` is a usage error, as the `=` form already is.
//
// requireOperand refuses `--mark=` and a swallowed flag, but an empty string
// after the flag (a shell variable that expanded to nothing) read as absent:
// `--mark ""` drafted a share and recorded "drafted" instead of the user's
// answer, `--anonymity ""` picked "role" for them, and `--weeks ""` was
// guessed from the scan history, all at exit 0.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'hired-share-empty-value-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'), { recursive: true });
writeFileSync(join(root, 'data', 'applications.md'), [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-09-01 | Acme | Engineer | 4.2/5 | Hired | ❌ | [012](reports/012-acme.md) | fictional |',
].join('\n') + '\n');
const STATE = join(root, 'data', '.hired-share-state.json');

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'hired-share.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('an empty --mark, --anonymity or --weeks exits 1 instead of drafting', () => {
  for (const flag of ['--mark', '--anonymity', '--weeks']) {
    for (const value of ['', '  ']) {
      const r = run('--report', '12', flag, value);
      assert.equal(r.status, 1, `${flag} ${JSON.stringify(value)}\n${describeSpawn(r)}`);
      assert.match(r.stderr, new RegExp(`${flag} requires a value`));
      assert.doesNotMatch(r.stdout, /prefilled issue/);
      assert.equal(existsSync(STATE), false, 'nothing was recorded');
    }
  }
});

test('control: a named --mark is recorded and --dry-run drafts', () => {
  const draft = run('--report', '12', '--anonymity', 'count', '--weeks', '6', '--dry-run');
  assert.equal(draft.status, 0, describeSpawn(draft));
  assert.match(draft.stdout, /"anonymity": "count"/);
  const mark = run('--report', '12', '--mark', 'later');
  assert.equal(mark.status, 0, describeSpawn(mark));
  assert.match(mark.stdout, /marked "later"/);
});
