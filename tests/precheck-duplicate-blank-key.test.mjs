import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const script = fileURLToPath(new URL('../precheck-duplicate.mjs', import.meta.url));
const posting = 'https://example.test/jobs/123';

test('blank company or URL values are refused while a URL-only lookup remains valid', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'precheck-blank-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  const tracker = join(root, 'data', 'applications.md');
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    `| 1 | 2026-11-21 | Acme | Engineer | 4.0/5 | Applied | — | — | | ${posting} |`,
    '',
  ].join('\n'));

  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const run = (...args) => spawnSync(process.execPath, [script, '--json', ...args], { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
  for (const [flag, args] of [
    ['--company', ['--company', ' \t ', '--title', 'Engineer']],
    ['--url', ['--company', 'Acme', '--title', 'Engineer', '--url', '']],
    ['--url', ['--company', 'Acme', '--title', 'Engineer', '--url=  ']],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, describeSpawn(result, args.join(' ')));
    assert.ok(result.stderr.includes(`${flag} requires a value`), describeSpawn(result));
    assert.equal(result.stdout, '');
  }

  const result = run('--url', posting);
  assert.equal(result.status, 0, describeSpawn(result));
  assert.deepEqual(JSON.parse(result.stdout).candidates.map(({ num, reason }) => ({ num, reason })), [{ num: 1, reason: 'url' }]);
});
