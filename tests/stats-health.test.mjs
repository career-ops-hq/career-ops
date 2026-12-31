import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { test } from 'node:test';
import { ROOT } from './helpers.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'stats-health-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['data', 'batch', 'reports']) mkdirSync(join(root, dir));
  const run = () => execFileSync(process.execPath, [join(ROOT, 'stats.mjs'), '--health'], {
    encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: '' },
  });
  return { root, run, write: (file, text) => writeFileSync(join(root, file), text) };
}

test('stats --health shows scan, portals and one reason per pending posting', (t) => {
  const { root, write, run } = fixture(t);
  // An inherited override must not reach the child.
  write('other-portals.yml', 'tracked_companies:\n  - name: Globex\n    enabled: true\n');
  const inherited = process.env.CAREER_OPS_PORTALS;
  process.env.CAREER_OPS_PORTALS = join(root, 'other-portals.yml');
  t.after(() => {
    if (inherited === undefined) delete process.env.CAREER_OPS_PORTALS;
    else process.env.CAREER_OPS_PORTALS = inherited;
  });
  const now = new Date().toISOString();
  write('data/scan-runs.tsv', 'timestamp\tcompanies\tnew_added\n' + now + '\t2\t3\n');
  write('data/portal-health.tsv', now + '\tAcme\tnetwork\n');
  write('data/pipeline.md', [
    '- [ ] https://example.org/a | Acme | Designer',
    '- [ ] https://example.org/a',
    '- [ ] https://example.org/b',
    '- [ ] https://example.org/c',
    '- [x] https://example.org/done',
    '- [ ] https://example.org/saved',
    '- [ ] https://example.org/alternate',
  ].join('\n'));
  write('data/applications.md', [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-01-01 | Acme | Sales | 4/5 | Applied | - | [1](reports/001.md) | - | https://example.org/saved |',
  ].join('\n'));
  write('reports/001.md', '**URL:** https://example.org/alternate');
  write('batch/batch-state.tsv', 'url\tstatus\terror\nhttps://example.org/a\tneeds_confirmation\tRemote?\nhttps://example.org/b\tfailed\tTimeout\n');
  const out = run();
  assert.match(out, /Last scan .*2 companies checked, 3 new roles/);
  assert.match(out, /1 of 1 portal failing/);
  assert.match(out, /1 role not scored yet, 1 held for review, 1 scoring failed/);
  assert.match(out, /Acme.*Designer.*Held for review.*Remote\?/);
  assert.match(out, /example.org\/b.*Scoring failed.*Timeout/);
  assert.match(out, /example.org\/c.*Not scored yet/);
  assert.doesNotMatch(out, /example.org\/(done|saved|alternate)/);
});

test('stats --health distinguishes missing ledgers from unreadable batch state', (t) => {
  const { root, run, write } = fixture(t);
  write('data/pipeline.md', '- [ ] https://example.org/a');
  assert.match(run(), /No scan recorded yet.*No portal check recorded yet.*Not scored yet/s);
  mkdirSync(join(root, 'batch', 'batch-state.tsv'));
  assert.match(run(), /could not be read.*Scoring state unknown/s);
});

test('stats --health reports pauses and skips without emitting terminal controls', (t) => {
  const { run, write } = fixture(t);
  write('data/pipeline.md', '- [ ] https://example.org/a\n- [ ] https://example.org/b');
  write('batch/batch-state.tsv', 'url\tstatus\terror\nhttps://example.org/a\tpaused_rate_limit\t-\nhttps://example.org/b\tskipped\t\x1b[31mExpired\n');
  const out = run();
  assert.match(out, /example.org\/a.*Scoring paused on a rate limit/);
  assert.match(out, /example.org\/b.*Closed without a score.*Expired/);
  assert.ok(!out.includes('\x1b'));
});

test('stats --health resolves a relative tracker override the way the tracker does', (t) => {
  const { root, write } = fixture(t);
  write('data/pipeline.md', '- [ ] https://example.org/alternate');
  write('data/applications.md', [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-01-01 | Acme | Sales | 4/5 | Applied | - | [1](../reports/001.md) | - | https://example.org/saved |',
  ].join('\n'));
  write('reports/001.md', '**URL:** https://example.org/alternate');
  // A relative override is read against the checkout, from any working folder.
  // Deeper than the checkout, so extra `..` segments cannot clamp at / and hide a wrong base.
  const cwd = join(root, ...Array(24).fill('d'));
  mkdirSync(cwd, { recursive: true });
  const out = execFileSync(process.execPath, [join(ROOT, 'stats.mjs'), '--health'], {
    cwd, encoding: 'utf8',
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: '', CAREER_OPS_CODE_ROOT: '',
      CAREER_OPS_TRACKER: relative(ROOT, join(root, 'data', 'applications.md')) },
  });
  assert.doesNotMatch(out, /example.org\/alternate/);
});

test('stats --health says so when the installed web/ is too old for it', (t) => {
  const { root, write } = fixture(t);
  const code = mkdtempSync(join(tmpdir(), 'stats-health-code-'));
  t.after(() => rmSync(code, { recursive: true, force: true }));
  cpSync(ROOT, code, { recursive: true, filter: (src) => !['.git', 'node_modules'].includes(basename(src)) });
  symlinkSync(join(ROOT, 'node_modules'), join(code, 'node_modules'), 'junction');
  rmSync(join(code, 'web', 'src', 'lib', 'pipeline-health.mjs'));
  write('data/pipeline.md', '- [ ] https://example.org/a');
  const res = spawnSync(process.execPath, [join(code, 'stats.mjs'), '--health'], {
    encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: '' },
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /needs a newer web\//);
  assert.doesNotMatch(res.stderr, /\n\s+at /);
});
