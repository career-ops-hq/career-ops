// tests/discover-new-companies-empty-values.test.mjs — an empty --since,
// --min-rows, --limit or --out is a usage error, as `--since=` already is.
//
// requireOperand refuses the `=` form, but an empty string after the flag (a
// shell variable that expanded to nothing) went through Number(""), which is
// 0: an empty --limit emitted no company under "(nothing new — every scanned
// company is already tracked)", an empty --since dropped the 30-day window,
// and an empty --out printed the YAML instead of writing the file, at exit 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localToday } from '../lib/local-today.mjs';

const SCRIPT = fileURLToPath(new URL('../discover-new-companies.mjs', import.meta.url));

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'co-discover-empty-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const row = (url, seen, company) => [url, seen, 'greenhouse-api', 'Engineer', company, 'added', 'Remote'].join('\t');
  writeFileSync(join(dir, 'scan-history.tsv'), [
    'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
    row('https://boards.greenhouse.io/acme/jobs/1', localToday(), 'Acme'),
    row('https://boards.greenhouse.io/acme/jobs/2', localToday(), 'Acme'),
    row('https://boards.greenhouse.io/oldco/jobs/1', '2020-01-10', 'OldCo'),
    row('https://boards.greenhouse.io/oldco/jobs/2', '2020-01-10', 'OldCo'),
    '',
  ].join('\n'));
  writeFileSync(join(dir, 'portals.yml'), 'tracked_companies: []\n');
  writeFileSync(join(dir, 'blacklist.md'), '');
  return dir;
}

function run(dir, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: dir,
    env: {
      ...env,
      CAREER_OPS_ROOT: dir,
      CAREER_OPS_SCAN_HISTORY: join(dir, 'scan-history.tsv'),
      CAREER_OPS_PORTALS: join(dir, 'portals.yml'),
      CAREER_OPS_BLACKLIST: join(dir, 'blacklist.md'),
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.error, undefined, result.error?.message);
  return result;
}

for (const [flag, value] of [['--limit', ''], ['--since', ''], ['--min-rows', '  '], ['--out', '']]) {
  test(`${flag} ${JSON.stringify(value)} exits 1 instead of reading as 0 or absent`, (t) => {
    const dir = fixture(t);
    for (const args of [['--json', flag, value], [flag, value, '--help']]) {
      const result = run(dir, args);
      assert.equal(result.status, 1, `${args.join(' ')}\n${result.stderr}`);
      assert.equal(result.stderr.trim(), `Error: ${flag} requires a value`);
      assert.equal(result.stdout, '');
    }
  });
}

test('control: real values are used', (t) => {
  const dir = fixture(t);
  const json = (args) => JSON.parse(run(dir, ['--json', ...args]).stdout);

  assert.deepEqual(json([]).companies.map((c) => c.name), ['Acme']);
  assert.deepEqual(json(['--since', '0']).companies.map((c) => c.name).sort(), ['Acme', 'OldCo'], '--since 0 still means no window');
  assert.equal(json(['--limit', '0']).metadata.emitted, 0);
  assert.equal(json(['--min-rows', '3']).metadata.candidates, 0);

  const out = join(dir, 'new.yml');
  const written = run(dir, ['--out', out]);
  assert.equal(written.status, 0, written.stderr);
  assert.ok(existsSync(out));
  assert.match(readFileSync(out, 'utf8'), /- name: Acme/);
});
