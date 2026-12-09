// tests/linkedin-join-future-since.test.mjs — a --since year after this one
// is a usage error.
//
// `--since` keeps connections made in or after that year, so a future year
// keeps none: `--company Acme --since 2052` (a typo for 2025) answered "No. No
// first-degree connection in your export lists this company." at exit 0,
// with two Acme connections in the export. discard-analytics and
// github-evidence already refuse a future --since.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { localToday } from '../lib/local-today.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'linkedin-join-future-since-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'), { recursive: true });
writeFileSync(join(root, 'data', 'Connections.csv'), [
  'First Name,Last Name,URL,Email Address,Company,Position,Connected On',
  'Ada,Lovelace,https://example.com/in/ada,,Acme,Engineer,01 Jan 2024',
  'Grace,Hopper,https://example.com/in/grace,,Acme,Manager,15 Mar 2019',
  '',
].join('\n'));

const THIS_YEAR = Number(localToday().slice(0, 4));

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'linkedin-join.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('a --since year after this one exits 1 instead of reporting no connections', () => {
  for (const since of [String(THIS_YEAR + 1), '9999']) {
    for (const args of [['--company', 'Acme', '--summary', '--since', since], [`--since=${since}`]]) {
      const r = run(...args);
      assert.equal(r.status, 1, `${args.join(' ')}\n${describeSpawn(r)}`);
      assert.equal(r.stderr.trim(), `--since expects a 4-digit year no later than ${THIS_YEAR}, got "${since}".`);
      assert.equal(r.stdout, '');
    }
  }
});

test('control: this year and earlier years still filter', () => {
  const all = run('--company', 'Acme', '--summary', '--since', '2019');
  assert.equal(all.status, 0, describeSpawn(all));
  assert.match(all.stdout, /Yes — 2 connections/);

  const recent = run('--company', 'Acme', '--summary', '--since', '2020');
  assert.equal(recent.status, 0, describeSpawn(recent));
  assert.match(recent.stdout, /Yes — 1 connection:/);
  assert.match(recent.stdout, /Ada Lovelace/);

  const current = run('--company', 'Acme', '--summary', '--since', String(THIS_YEAR));
  assert.equal(current.status, 0, describeSpawn(current));
});
