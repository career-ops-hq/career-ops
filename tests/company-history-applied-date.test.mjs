// tests/company-history-applied-date.test.mjs — silence is counted from the day
// the application was sent, which status-log.tsv records, not from the day the
// posting was evaluated.
//
// The status-log source looked for helpers funnel-velocity.mjs never exported,
// so it always reported absent and the tracker's evaluation date was used: a
// posting evaluated 40 days ago and applied to 5 days ago read as "silent 40d".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localToday } from '../lib/local-today.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'company-history-applied-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'));

function daysAgo(n) {
  const d = new Date(`${localToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

function card(notes, log) {
  writeFileSync(join(root, 'data/applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    `| 7 | ${daysAgo(60)} | Acme | Engineer | 4.0/5 | Applied | ❌ | — | ${notes} |`,
    '',
  ].join('\n'));
  const logPath = join(root, 'data/status-log.tsv');
  if (log) writeFileSync(logPath, log.map((cells) => `${cells.join('\t')}\n`).join(''));
  else rmSync(logPath, { force: true });

  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'company-history.mjs'), '--company', 'Acme'], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.status, 0, describeSpawn(r));
  const { responsiveness, metadata } = JSON.parse(r.stdout);
  return { label: responsiveness.label, fact: responsiveness.facts[0], statusLog: metadata.sources.statusLog };
}

const applied = (date, source = 'set-status') => [7, date, 'Evaluated', 'Applied', source, ''];

test('a row applied to a few days ago is not silent, however old its evaluation is', () => {
  const { label, fact, statusLog } = card('', [applied(daysAgo(5))]);
  assert.equal(statusLog, true);
  assert.equal(label, 'no-history');
  assert.equal(fact, undefined);
});

test('silent days count from the status-log date, with a correction applied', () => {
  const { label, fact } = card('', [applied(daysAgo(50)), applied(daysAgo(45), 'correction')]);
  assert.equal(label, 'silent-on-you');
  assert.deepEqual([fact.appliedDate, fact.silentDays, fact.dateBasis], [daysAgo(45), 45, 'status-log']);
});

test('an applied date in the notes still wins over the day the change was logged', () => {
  const { fact } = card(`Applied ${daysAgo(55)}`, [applied(daysAgo(5))]);
  assert.deepEqual([fact.silentDays, fact.dateBasis], [55, 'notes']);
});

test('an impossible applied date in the notes does not hide the status-log date', () => {
  const { fact } = card('Applied 2026-02-30', [applied(daysAgo(45))]);
  assert.deepEqual([fact?.silentDays, fact?.dateBasis], [45, 'status-log']);
});

test('control: with no status log the evaluation date is used and labelled', () => {
  const { fact, statusLog } = card('', null);
  assert.equal(statusLog, false);
  assert.deepEqual([fact.silentDays, fact.dateBasis], [60, 'evaluation-date']);
});
