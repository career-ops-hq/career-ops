// tests/backfill-comp.test.mjs — backfill-comp.mjs adds comp_* keys to reports
// from the posted pay text, and writes only on --apply.
//
// Run:  node --test tests/backfill-comp.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyAtsComp, backfillReports } from '../backfill-comp.mjs';
import { releaseOrWarn } from '../lib/dir-lock.mjs';
import { acquireReportLock } from '../lib/report-lock.mjs';

function report(summary) {
  return ['# Evaluation: Fixture', '', '## Machine Summary', '', '```yaml', ...summary, '```', ''].join('\n');
}

const POSTED = report([
  'company: Northwind Labs',
  'role: Platform Engineer',
  'advertised_comp: "$180,000 - $220,000 per year"',
]);
const UNPOSTED = report(['company: Contoso Staffing', 'role: Analyst', 'advertised_comp: "Not stated"']);

async function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'backfill-comp-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('dry run reports the change and leaves every report untouched', async () => {
  await withDir(async (dir) => {
    writeFileSync(join(dir, '001-northwind.md'), POSTED);
    const { counts } = await backfillReports(dir);
    assert.equal(counts.parsed, 1);
    assert.equal(counts.would_change, 1);
    assert.equal(counts.written, 0);
    assert.equal(readFileSync(join(dir, '001-northwind.md'), 'utf8'), POSTED);
  });
});

test('--apply writes the posted range as a jd_stated record', async () => {
  await withDir(async (dir) => {
    writeFileSync(join(dir, '001-northwind.md'), POSTED);
    const { counts } = await backfillReports(dir, { apply: true });
    assert.equal(counts.written, 1);
    const out = readFileSync(join(dir, '001-northwind.md'), 'utf8');
    assert.match(out, /comp_min: 180000/);
    assert.match(out, /comp_max: 220000/);
    assert.match(out, /comp_source: "?jd_stated"?/);
  });
});

test('an ambiguous report is rejected: counted and never written', async () => {
  await withDir(async (dir) => {
    writeFileSync(join(dir, '002-contoso.md'), UNPOSTED);
    const { counts } = await backfillReports(dir, { apply: true });
    assert.equal(counts.ambiguous, 1);
    assert.equal(counts.written, 0);
    assert.equal(readFileSync(join(dir, '002-contoso.md'), 'utf8'), UNPOSTED);
  });
});

test('an ATS figure is kept out when the report already has a posted range', async () => {
  await withDir(async (dir) => {
    const path = join(dir, '001-northwind.md');
    writeFileSync(path, POSTED);
    await backfillReports(dir, { apply: true });
    const r = await applyAtsComp(path, '90000-100000 USD', { apply: true });
    assert.equal(r.status, 'kept');
    assert.match(readFileSync(path, 'utf8'), /comp_min: 180000/);
  });
});

test('an ATS figure never replaces pay the report text states', async () => {
  await withDir(async (dir) => {
    const path = join(dir, '001-northwind.md');
    writeFileSync(path, POSTED);
    assert.equal((await applyAtsComp(path, '90000-100000 USD', { apply: true })).status, 'kept');
    assert.equal(readFileSync(path, 'utf8'), POSTED);
  });
});

test('--apply keeps a private report private', { skip: process.platform === 'win32' }, async () => {
  const umask = process.umask(0o022);
  try {
    await withDir(async (dir) => {
      const posted = join(dir, '001-northwind.md');
      writeFileSync(posted, POSTED, { mode: 0o600 });
      await backfillReports(dir, { apply: true });
      assert.equal(statSync(posted).mode & 0o777, 0o600);
      const path = join(dir, '003-contoso.md');
      writeFileSync(path, report(['company: Contoso Staffing', 'role: Analyst', 'comp_source: none']), { mode: 0o600 });
      assert.equal((await applyAtsComp(path, '90000-100000 USD', { apply: true })).status, 'written');
      assert.equal(statSync(path).mode & 0o777, 0o600);
    });
  } finally {
    process.umask(umask);
  }
});

test('--apply --file=REPORT --ats=TEXT writes that report and no other', async () => {
  await withDir(async (root) => {
    const reports = join(root, 'reports');
    mkdirSync(reports);
    writeFileSync(join(reports, '001-northwind.md'), POSTED);
    writeFileSync(join(reports, '002-contoso.md'), report(['company: Contoso Staffing', 'role: Analyst', 'advertised_comp: null']));
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../backfill-comp.mjs', import.meta.url)),
      '--apply', `--file=${join(reports, '002-contoso.md')}`, '--ats=90000-100000 USD'],
    { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(reports, '001-northwind.md'), 'utf8'), POSTED);
    assert.match(readFileSync(join(reports, '002-contoso.md'), 'utf8'), /comp_min: 90000/);
  });
});

test('relative --file and --reports resolve from the data root', async () => {
  await withDir(async (root) => {
    mkdirSync(join(root, 'reports'));
    writeFileSync(join(root, 'reports', '001-northwind.md'), POSTED);
    const script = fileURLToPath(new URL('../backfill-comp.mjs', import.meta.url));
    const run = (...args) => spawnSync(process.execPath, [script, ...args],
      { cwd: tmpdir(), env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8' });
    const all = run('--reports=reports', '--json');
    assert.equal(all.status, 0, all.stderr);
    assert.equal(JSON.parse(all.stdout).counts.total, 1);
    const one = run('--file=reports/001-northwind.md', '--ats=90000-100000 USD');
    assert.equal(one.status, 0, one.stderr);
  });
});

test('a data root with no reports directory has nothing to backfill', async () => {
  await withDir(async (root) => {
    assert.equal((await backfillReports(join(root, 'reports'))).counts.total, 0);
    writeFileSync(join(root, 'not-a-directory'), '');
    await assert.rejects(backfillReports(join(root, 'not-a-directory')), { code: 'ENOTDIR' });
  });
});

test('an ATS figure is held back when Block D has an unattributed range', async () => {
  await withDir(async (dir) => {
    const path = join(dir, '003-unclear.md');
    const md = `${report(['role: Analyst', 'advertised_comp: null', 'comp_source: none'])}\n## D) Compensation and Demand\n\nRange $100K-$130K mentioned in an old thread.\n`;
    writeFileSync(path, md);
    assert.equal((await applyAtsComp(path, '90000-100000 USD', { apply: true })).status, 'kept');
    assert.equal(readFileSync(path, 'utf8'), md);
  });
});

// Each of these once fell through to the whole reports/ folder and wrote there.
for (const [name, args] of [
  ['a mistyped flag', ['--apply', '--flie=reports/002-contoso.md']],
  ['an empty --reports=', ['--apply', '--reports=']],
  ['--reports with no value', ['--reports', '--apply']],
  ['a report named without --file', ['--apply', 'reports/002-contoso.md']],
  ['--ats without --file', ['--apply', '--ats=90000-100000 USD']],
]) {
  test(`${name} is refused before any report is written`, async () => {
    await withDir(async (root) => {
      mkdirSync(join(root, 'reports'));
      const path = join(root, 'reports', '001-northwind.md');
      writeFileSync(path, POSTED);
      const r = spawnSync(process.execPath, [fileURLToPath(new URL('../backfill-comp.mjs', import.meta.url)), ...args],
        { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8' });
      assert.equal(readFileSync(path, 'utf8'), POSTED);
      assert.equal(r.status, 2, r.stdout + r.stderr);
    });
  });
}

test('a correct --apply --reports still writes the folder', async () => {
  await withDir(async (root) => {
    mkdirSync(join(root, 'reports'));
    const path = join(root, 'reports', '001-northwind.md');
    writeFileSync(path, POSTED);
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../backfill-comp.mjs', import.meta.url)), '--apply', '--reports', 'reports'],
      { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(path, 'utf8'), /comp_min: 180000/);
  });
});

for (const [name, apply] of [
  ['the bulk pass', (dir) => backfillReports(dir, { apply: true })],
  ['the ATS path', (dir) => applyAtsComp(join(dir, '001-northwind.md'), '90000-100000 USD', { apply: true })],
]) {
  test(`${name} waits for the report lock and keeps the other command's edit`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'backfill-comp-'));
    try {
      const path = join(dir, '001-northwind.md');
      writeFileSync(path, report(['company: Northwind Labs', 'role: Platform Engineer', 'advertised_comp: null']));
      const lock = await acquireReportLock(path);
      let pending;
      try {
        // The other command has read the report and not yet written it back.
        const held = readFileSync(path, 'utf8');
        pending = apply(dir);
        writeFileSync(path, `${held}\n## Notes\n\nAdded by another command.\n`);
      } finally {
        releaseOrWarn(lock);
      }
      await pending;
      const out = readFileSync(path, 'utf8');
      assert.match(out, /Added by another command/);
      assert.match(out, /comp_source:/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
