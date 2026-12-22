// tests/merge-tracker-rewritten-addition.test.mjs — an addition that is
// rewritten while the merge runs is not archived unread.
//
// merge-tracker reads every TSV, writes the tracker, then moves the TSVs into
// merged/. Writers take no lock on tracker-additions/, so a worker could rewrite
// its TSV in between. The new version went into merged/, where no re-run looks,
// while the tracker kept the old score and the run reported success.
//
// Run:  node --test tests/merge-tracker-rewritten-addition.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NODE, ROOT, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const addition = (score) => 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n'
  + `1\t2026-10-01\tAcme\tPlatform Engineer\tEvaluated\t${score}/5\t❌\t[1](reports/001-acme-2026-10-01.md)\tok\n`;

/** Merge one addition; `hook` is the body of a renameSync replacement (from, to, rename, fs). */
function workspace() {
  const work = mkdtempSync(join(tmpdir(), 'cops-rewritten-addition-'));
  const adds = join(work, 'adds');
  const pending = join(adds, '1.tsv');
  const archived = join(adds, 'merged', '1.tsv');
  mkdirSync(adds);
  writeFileSync(join(work, 'applications.md'), [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|', '',
  ].join('\n'));
  writeFileSync(pending, addition('4.2'));
  return {
    pending, archived,
    merge(hook, extra = '') {
      const preload = join(work, 'writer.cjs');
      if (hook) {
        writeFileSync(preload, `const fs = require('fs'); const rename = fs.renameSync;
const isTracker = (p) => /applications\\.md$/.test(String(p)); const isArchive = (p) => /merged.1\\.tsv$/.test(String(p));
const link = fs.linkSync; const copy = fs.copyFileSync;
fs.renameSync = (from, to) => { ${hook} };
${extra}
require('module').syncBuiltinESMExports();
`);
      }
      const r = spawnSync(NODE, [...(hook ? ['--require', preload] : []), join(ROOT, 'merge-tracker.mjs')], {
        encoding: 'utf-8', timeout: 30_000,
        env: {
          ...process.env, CAREER_OPS_ROOT: work, CAREER_OPS_DATA_DIR: '', CAREER_OPS_FOLLOWUPS: '',
          CAREER_OPS_TRACKER: join(work, 'applications.md'), CAREER_OPS_ADDITIONS: adds,
          CAREER_OPS_BATCH_STATE: join(work, 'batch-state.tsv'),
          PENDING: pending, SECOND: addition('4.6'), THIRD: addition('4.8'),
        },
      });
      return { ...r, out: `${r.stdout}${r.stderr}` };
    },
    row: () => readFileSync(join(work, 'applications.md'), 'utf-8').split('\n').find((l) => l.startsWith('| 1 |')) ?? '',
    close: () => rmSync(work, { recursive: true, force: true }),
  };
}

test('an addition rewritten during the merge stays pending, and the next merge applies it', () => {
  const ws = workspace();
  try {
    const first = ws.merge(`rename(from, to); if (isTracker(to)) fs.writeFileSync(process.env.PENDING, process.env.SECOND);`);
    assert.equal(first.status, 0, describeSpawn(first));
    assert.match(ws.row(), /4\.2\/5/);
    assert.equal(readFileSync(ws.pending, 'utf-8'), addition('4.6'));
    assert.equal(readFileSync(ws.archived, 'utf-8'), addition('4.2'));
    assert.match(first.out, /1 addition\(s\) changed while this merge ran: 1\.tsv/);
    assert.match(first.out, /Moved 0 TSVs to merged/);

    const second = ws.merge();
    assert.equal(second.status, 0, describeSpawn(second));
    assert.match(ws.row(), /4\.6\/5/);
    assert.equal(existsSync(ws.pending), false);
    assert.equal(readFileSync(ws.archived, 'utf-8'), addition('4.6'));
  } finally { ws.close(); }
});

test('a version written after the move is not replaced by the one it superseded', () => {
  const ws = workspace();
  try {
    const r = ws.merge(`rename(from, to);
      if (isTracker(to)) fs.writeFileSync(process.env.PENDING, process.env.SECOND);
      if (isArchive(to)) fs.writeFileSync(process.env.PENDING, process.env.THIRD);`);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(readFileSync(ws.pending, 'utf-8'), addition('4.8'));
  } finally { ws.close(); }
});

const REWRITE = 'rename(from, to); if (isTracker(to)) fs.writeFileSync(process.env.PENDING, process.env.SECOND);';
const refuse = (code) => `() => { throw Object.assign(new Error('${code}'), { code: '${code}' }); }`;

test('a version written just before the move back is kept', () => {
  const ws = workspace();
  try {
    const r = ws.merge(REWRITE, `fs.linkSync = (from, to) => { fs.writeFileSync(process.env.PENDING, process.env.THIRD); return link(from, to); };`);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(readFileSync(ws.pending, 'utf-8'), addition('4.8'));
    // The one in between is kept too, in case the writer of the last one died.
    assert.equal(readFileSync(ws.archived, 'utf-8'), addition('4.6'));
    assert.match(r.out, /1\.tsv changed twice while this merge ran\./);
    assert.ok(r.out.includes(`The last version is in ${join(ws.pending, '..')}.`), r.out);
    assert.ok(r.out.includes(`The one before it is at ${ws.archived},`), r.out);
    assert.doesNotMatch(r.out, /1 addition\(s\) changed/);
  } finally { ws.close(); }
});

test('the move back works without hard links', () => {
  const ws = workspace();
  try {
    const r = ws.merge(REWRITE, `fs.linkSync = ${refuse('EPERM')};`);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(readFileSync(ws.pending, 'utf-8'), addition('4.6'));
    assert.equal(readFileSync(ws.archived, 'utf-8'), addition('4.2'));
  } finally { ws.close(); }
});

test('a version that cannot go back is named, and not replaced in merged/', () => {
  const ws = workspace();
  try {
    const r = ws.merge(REWRITE, `fs.linkSync = ${refuse('EPERM')}; fs.copyFileSync = (from, to, mode) => (/1\\.tsv$/.test(String(to)) ? (${refuse('ENOSPC')})() : copy(from, to, mode));`);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(existsSync(ws.pending), false);
    assert.equal(readFileSync(ws.archived, 'utf-8'), addition('4.6'));
    assert.match(r.out, /1\.tsv changed while this merge ran, and the new version could not go back .*move it back/);
    assert.match(r.out, /Moved 0 TSVs to merged/);
  } finally { ws.close(); }
});

test('an addition that is a link is archived unread', { skip: process.platform === 'win32' && 'symlinks need privileges' }, () => {
  for (const relative of [true, false]) {
    const ws = workspace();
    try {
      const source = join(ws.pending, '..', 'source.txt');
      writeFileSync(source, addition('4.2'));
      // What a relative link points to once it is in merged/.
      mkdirSync(join(ws.archived, '..'));
      writeFileSync(join(ws.archived, '..', 'source.txt'), addition('1.0'));
      rmSync(ws.pending);
      symlinkSync(relative ? 'source.txt' : source, ws.pending);
      const r = ws.merge();
      assert.equal(r.status, 0, describeSpawn(r));
      assert.match(ws.row(), /4\.2\/5/);
      assert.equal(existsSync(ws.pending), false);
      assert.ok(lstatSync(ws.archived).isSymbolicLink());
      assert.equal(readFileSync(source, 'utf-8'), addition('4.2'));
      assert.match(r.out, /Moved 1 TSVs to merged/);
    } finally { ws.close(); }
  }
});

test('an applied version that cannot be written to merged/ does not stop the merge', () => {
  const ws = workspace();
  try {
    const other = join(ws.pending, '..', '2.tsv');
    writeFileSync(other, addition('3.9').replace('\n1\t', '\n2\t').replace('Acme', 'Globex').replace('[1](reports/001-acme', '[2](reports/002-globex'));
    const r = ws.merge(`if (isArchive(to) && String(from).endsWith('.tmp')) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); ${REWRITE}`);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(readFileSync(ws.pending, 'utf-8'), addition('4.6'));
    assert.match(r.out, /has the new version of 1\.tsv, not the one that was applied/);
    assert.match(r.out, /📊 Summary/);
    assert.equal(existsSync(other), false);
    assert.equal(existsSync(join(ws.archived, '..', '2.tsv')), true);
    assert.match(r.out, /Moved 1 TSVs to merged/);
    // Both names are one file now, which the next merge has to archive all the same.
    const again = ws.merge();
    assert.equal(again.status, 0, describeSpawn(again));
    assert.match(ws.row(), /4\.6\/5/);
    assert.equal(existsSync(ws.pending), false);
    assert.equal(readFileSync(ws.archived, 'utf-8'), addition('4.6'));
  } finally { ws.close(); }
});

test('an unchanged addition is archived as before', () => {
  const ws = workspace();
  try {
    const r = ws.merge();
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(existsSync(ws.pending), false);
    assert.equal(readFileSync(ws.archived, 'utf-8'), addition('4.2'));
    assert.match(r.out, /Moved 1 TSVs to merged/);
    assert.doesNotMatch(r.out, /changed while this merge ran/);
  } finally { ws.close(); }
});
