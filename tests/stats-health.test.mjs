import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { ROOT } from './helpers.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'stats-health-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['data', 'batch', 'reports']) mkdirSync(join(root, dir));
  const run = (pipeline = '') => execFileSync(process.execPath, [join(ROOT, 'stats.mjs'), '--health'], {
    encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: '', CAREER_OPS_PIPELINE: pipeline },
  });
  return { root, run, write: (file, text) => writeFileSync(join(root, file), text) };
}

test('stats --health reads the legacy inbox when data/pipeline.md is absent', (t) => {
  const { write, run } = fixture(t);
  write('pipeline.md', '- [ ] https://example.org/legacy');
  assert.match(run(), /legacy.*Not scored yet/);
});

test('stats --health prefers the configured inbox over the default', (t) => {
  const { root, write, run } = fixture(t);
  write('data/pipeline.md', '- [ ] https://example.org/default');
  write('lane.md', '- [ ] https://example.org/lane');
  const out = run(join(root, 'lane.md'));
  assert.match(out, /lane.*Not scored yet/);
  assert.doesNotMatch(out, /example.org\/default/);
});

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
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: '', CAREER_OPS_PIPELINE: '', CAREER_OPS_CODE_ROOT: '',
      CAREER_OPS_TRACKER: relative(ROOT, join(root, 'data', 'applications.md')) },
  });
  assert.doesNotMatch(out, /example.org\/alternate/);
});

test('stats --health works with only the files shipped by a core update', (t) => {
  const { root, write } = fixture(t);
  write('data/pipeline.md', '- [ ] https://example.org/a');
  write('batch/batch-state.tsv', 'url\tstatus\terror\nhttps://example.org/a\tcompleted\tno valid tracker addition: missing row\n');
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { registerHooks } from 'node:module';
    import { relative, sep } from 'node:path';
    import { fileURLToPath } from 'node:url';
    import { SYSTEM_PATHS } from './lib/update-manifest.mjs';
    registerHooks({ resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (result.url.startsWith('file:')) {
        const file = relative(process.cwd(), fileURLToPath(result.url)).split(sep).join('/');
        if (!file.startsWith('node_modules/') && !SYSTEM_PATHS.some(p => p.endsWith('/') ? file.startsWith(p) : file === p)) {
          throw new Error('Missing from core update: ' + file);
        }
      }
      return result;
    } });
    await import('./stats.mjs');
  `, 'stats.mjs', '--health'], {
    cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: '', CAREER_OPS_PIPELINE: '' },
  });
  assert.match(out, /example.org\/a.*Scored, but missing from the tracker.*no valid tracker addition: missing row/);
});

test("stats --health matches a titled inbox link against the tracker by its URL", (t) => {
  const { write, run } = fixture(t);
  write("data/pipeline.md", "- [ ] [Job](https://example.org/linked) | Acme | Sales\n- [ ] [Other](https://example.org/open) | Acme | Sales");
  write("data/applications.md", [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |",
    "|---|---|---|---|---|---|---|---|---|---|",
    "| 1 | 2026-01-01 | Acme | Sales | 4/5 | Applied | - | - | - | https://example.org/linked |",
  ].join("\n"));
  const out = run();
  assert.match(out, /example.org\/open/);
  assert.doesNotMatch(out, /example.org\/linked/);
});

test('stats --health leaves indented sub-items out of the backlog', (t) => {
  const { write, run } = fixture(t);
  write('data/pipeline.md', '\uFEFF- [ ] https://example.org/top\n  - [ ] https://example.org/nested');
  const out = run();
  assert.match(out, /example.org\/top/);
  assert.doesNotMatch(out, /example.org\/nested/);
});

test('stats --health names each failing portal and its failure', (t) => {
  const { write, run } = fixture(t);
  const now = new Date().toISOString();
  write('data/portal-health.tsv', now + '\tAcme\tnetwork\n' + now + '\tGlobex\treachable\n');
  const out = run();
  assert.match(out, /1 of 2 portals failing/);
  assert.match(out, /Acme \| Network error/);
  assert.doesNotMatch(out, /Globex \|/);
});
