// A re-evaluation that cannot tell who the employer is does not take the name off the row.
//
// The match on the posting URL or the report file proves the posting, so merge wrote the incoming
// company and title over the row's. For a posting that names no employer those are "?" or
// "Unknown", and a row the user had renamed after a recruiter revealed the client lost its name.
// Run: node --test tests/merge-tracker-known-employer.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ROOT, NODE, isolatedBatchStatePath } from './helpers.mjs';
import { isUnnamed } from '../lib/placeholder-cell.mjs';

const URL_A = 'https://jobs.example.com/postings/42';
const OLD_REPORT = '[1](../reports/001-acme-2026-12-01.md)';
const NEW_REPORT = '[2](../reports/002-unknown-2026-12-20.md)';

/** Merge one addition into a one-row tracker. Returns the rows as cells, and the output. */
function merge(row, addition, { urlColumn = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'co-known-employer-'));
  try {
    for (const sub of ['data', 'reports', 'additions']) mkdirSync(join(dir, sub));
    for (const name of ['001-acme-2026-12-01', '002-unknown-2026-12-20']) {
      writeFileSync(join(dir, 'reports', `${name}.md`), `# Evaluation\n\n**URL:** ${URL_A}\n`);
    }
    const labels = ['#', 'Date', 'Company', 'Via', 'Role', 'Score', 'Status', 'PDF', 'Report', 'Notes', ...(urlColumn ? ['URL'] : [])];
    const cells = ['1', '2026-12-01', row.company, 'Hays', row.role, '4.2/5', 'Applied', '❌', OLD_REPORT, 'fintech', ...(urlColumn ? [URL_A] : [])];
    const tracker = join(dir, 'data', 'applications.md');
    writeFileSync(tracker, ['# Applications Tracker', '', ...[labels, labels.map(() => '---'), cells].map((c) => `| ${c.join(' | ')} |`), ''].join('\n'));
    const fields = { num: '2', date: '2026-12-20', status: 'Evaluated', score: '4.5/5', pdf: '❌', report: NEW_REPORT, notes: 'second model', url: URL_A, ...addition };
    writeFileSync(join(dir, 'additions', '002-x.tsv'), `${Object.keys(fields).join('\t')}\n${Object.values(fields).join('\t')}\n`);
    const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_TRACKER: tracker, CAREER_OPS_ADDITIONS: join(dir, 'additions'), CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(join(dir, 'additions')) };
    delete env.CAREER_OPS_DATA_DIR;
    delete env.CAREER_OPS_CODE_ROOT;
    const run = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs')], { cwd: dir, encoding: 'utf8', timeout: 60000, env });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const rows = readFileSync(tracker, 'utf8').split('\n').filter((line) => /^\| \d/.test(line))
      .map((line) => Object.fromEntries(line.split('|').slice(1, -1).map((cell, i) => [labels[i], cell.trim()])));
    return { rows, out: run.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const ACME = { company: 'Acme', role: 'Backend Engineer' };

test('an evaluation without the employer updates the row and keeps its company', () => {
  for (const company of ['?', '—', 'Unknown', 'unknown', 'N/A', 'Not specified', 'Confidential', 'Unbekannt']) {
    const { rows, out } = merge(ACME, { ...ACME, company });
    assert.equal(rows.length, 1, company);
    assert.deepEqual([rows[0].Company, rows[0].Role, rows[0].Score, rows[0].Status], ['Acme', 'Backend Engineer', '4.5/5', 'Applied'], company);
    assert.match(rows[0].Report, /002-unknown/, company);
    assert.match(out, /Update: #1 Acme — Backend Engineer \(4\.2→4\.5\)/, company);
  }
});

test('"Unknown" counts in the languages an evaluation can be written in, as the whole value', () => {
  for (const word of ['?', '', null, 'Unknown', '(unknown)', '**Unknown**', 'Unbekannt', 'Nicht angegeben', 'Inconnue', 'Non précisé', 'Non pre\u0301cise\u0301', 'Desconocido', 'No especificado', 'Desconhecida', 'Não informado', 'Sconosciuto',
    'Onbekend', 'Ukendt', 'Ukjent', 'Okänt', 'Ej angivet', 'Nieznany', 'Nie podano', 'Bilinmiyor', 'Неизвестно', 'Не указана', 'Невідомо', 'Không rõ', 'Không xác định', 'Tidak diketahui', '不明', '非公開', '未知', '保密', '알 수 없음', '비공개', 'غير معروف', 'अज्ञात']) {
    assert.equal(isUnnamed(word), true, word);
  }
  for (const name of ['Acme', 'Unknown Worlds', 'Confidential Records Inc.', 'Gizli Kod', '未知君', 'Inconnu Studio', 'NA', 'No']) assert.equal(isUnnamed(name), false, name);
});

test('the same for the title, and in a tracker whose URL is only in the report', () => {
  assert.equal(merge(ACME, { ...ACME, role: 'Unknown' }).rows[0].Role, 'Backend Engineer');
  const { rows } = merge(ACME, { ...ACME, company: '?' }, { urlColumn: false });
  assert.deepEqual(rows.map((row) => row.Company), ['Acme']);
});

test('merging the "?" evaluation of a renamed row again does not undo the name', () => {
  const { rows } = merge({ ...ACME, company: 'Barclays' }, { ...ACME, company: '?', num: '1', report: OLD_REPORT, url: '' });
  assert.deepEqual(rows.map((row) => row.Company), ['Barclays']);
});

test('a name still replaces "?", and a changed name or title is still written', () => {
  for (const [row, addition] of [
    [{ ...ACME, company: '?' }, { ...ACME, company: 'Barclays' }],
    [{ ...ACME, company: 'Unknown' }, ACME],
    [ACME, { company: 'Acme Payments', role: 'Senior Backend Engineer' }],
    // Names that only begin with such a word.
    [ACME, { ...ACME, company: 'Unknown Worlds' }],
  ]) {
    const { rows } = merge(row, addition);
    assert.deepEqual(rows.map((r) => [r.Company, r.Role]), [[addition.company, addition.role]]);
  }
});
