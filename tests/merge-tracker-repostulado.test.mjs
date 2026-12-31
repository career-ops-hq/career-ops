// tests/merge-tracker-repostulado.test.mjs — merge-tracker's addition status
// check read `Repostulado` (Spanish: re-applied) as a repost marker and
// recorded Discarded. A real repost marker still maps to Discarded.
import { pass, fail } from './helpers.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HEADER = ['# Applications Tracker', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|------|---------|------|-------|--------|-----|--------|-------|', ''].join('\n');

function merge(status) {
  const work = mkdtempSync(join(tmpdir(), 'cops-repost-'));
  try {
    const tracker = join(work, 'applications.md');
    const adds = join(work, 'adds');
    mkdirSync(adds);
    writeFileSync(tracker, HEADER);
    writeFileSync(join(adds, '1-acme.tsv'), `1\t2026-09-09\tAcme Health\tPlatform Engineer\t${status}\t4.1/5\t❌\t[1](reports/1-acme.md)\t\n`);
    try {
      execFileSync(process.execPath, [join(ROOT, 'merge-tracker.mjs'), '--allow-headerless'], {
        stdio: 'pipe',
        env: {
          ...process.env,
          CAREER_OPS_TRACKER: tracker,
          CAREER_OPS_ADDITIONS: adds,
          // Isolate from the checkout's batch history: a failed report #1 there
          // would make the batch-state guard refuse this fixture.
          CAREER_OPS_BATCH_STATE: join(work, 'batch-state.tsv'),
          CAREER_OPS_PDF_INDEX: '',
        },
      });
    } catch { /* a refused row leaves the tracker empty */ }
    return readFileSync(tracker, 'utf-8');
  } finally { rmSync(work, { recursive: true, force: true }); }
}

console.log('\nmerge-tracker — Repostulado is not a repost');

const repostulado = merge('Repostulado');
if (!/\|\s*Discarded\s*\|/.test(repostulado)) pass('Repostulado is not recorded as Discarded');
else fail('Repostulado was recorded as Discarded');

const repost = merge('Repost #12');
if (/\|\s*Discarded\s*\|/.test(repost)) pass('a real Repost #12 marker is still Discarded');
else fail(`Repost #12 was not Discarded: ${repost.split('\n').slice(4).join(' / ')}`);
