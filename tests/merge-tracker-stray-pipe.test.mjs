// Existing Notes with a stray pipe must survive re-evaluation without moving
// the URL or user-owned columns. Exercise both parsing and raw-cell rebuilding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT, NODE, isolatedBatchStatePath } from './helpers.mjs';
import { extractCellUrl, detectColumns, parseTrackerRow } from '../tracker-parse.mjs';

const URL = 'https://jobs.lever.co/fixture-co/0a1b2c3d-1111-2222-3333-444455556666';
const STANDARD = ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Report', 'Notes', 'URL'];
const CUSTOM = ['Notes', '#', 'Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Report', 'URL', 'Follow-up', 'Contact'];
const TSV_HEADER = 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl';

for (const { name, labels, notes, closed = true, tail = [], backfill = false, postingUrl = URL } of [
  { name: 'standard ten-column row', labels: STANDARD, notes: 'asked about C|C++' },
  { name: 'split Notes with an empty URL', labels: CUSTOM, notes: 'asked about C|C++', postingUrl: '', tail: ['private reminder'] },
  { name: 'split Notes with a placeholder URL', labels: CUSTOM, notes: 'asked about C|C++', postingUrl: '—', tail: ['private reminder'] },
  { name: 'split Notes with a local JD reference', labels: CUSTOM, notes: 'asked about C|C++', postingUrl: 'local:jds/fixture.md', tail: ['private reminder'] },
  { name: 'Notes-first row with undeclared tail', labels: CUSTOM, notes: 'asked about C++', tail: ['private reminder'] },
  { name: 'split Notes and undeclared tail together', labels: CUSTOM, notes: 'asked about C|C++', tail: ['private reminder', 'another value'] },
  { name: 'standard row with undeclared tail', labels: STANDARD, notes: 'asked about C++', tail: ['private reminder'] },
  { name: 'backfill with Follow-up and undeclared tail', labels: [...STANDARD, 'Follow-up'], notes: 'asked about C++', tail: ['private reminder'], backfill: true },
  { name: 'open row with undeclared tail', labels: CUSTOM, notes: 'asked about C++', tail: ['private reminder'], closed: false },
  { name: 'Notes before identity/status with unknown trailing columns', labels: CUSTOM, notes: 'asked about C|C++|Rust' },
  { name: 'unknown trailing columns without stray pipes', labels: CUSTOM, notes: 'asked about C++' },
  { name: 'open header and row with unknown trailing columns', labels: CUSTOM, notes: 'asked about C|C++', closed: false },
]) {
  test(`re-evaluation preserves ${name}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'merge-stray-pipe-'));
    try {
      const data = join(root, 'data');
      const additions = join(root, 'additions');
      mkdirSync(data);
      mkdirSync(additions);
      const tracker = join(data, 'applications.md');
      const values = {
        '#': '9', Date: '2026-12-01', Company: 'Fixture Co', Role: 'Platform Lead',
        Score: '4/5', Status: 'Applied', PDF: '❌', Report: '[9](../reports/009-fixture.md)',
        Notes: notes, URL: postingUrl, 'Follow-up': '2026-12-15', Contact: closed ? '' : 'fixture contact',
      };
      const line = (cells) => `| ${cells.join(' | ')}${closed ? ' |' : ''}`;
      writeFileSync(tracker, ['# Applications Tracker', '', line(labels), `| ${labels.map(() => '---').join(' | ')} |`,
        line([...labels.map((label) => values[label]), ...tail]), ''].join('\n'));
      const filename = '009-fixture.tsv';
      if (!backfill) writeFileSync(join(additions, filename), `${TSV_HEADER}\n${[
        9, '2026-12-02', 'Fixture Co', 'Platform Lead', 'Evaluated', '4.5/5', '❌',
        '[9](reports/009-fixture.md)', 'new evaluation', URL,
      ].join('\t')}\n`);
      const env = {
        ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker,
        CAREER_OPS_ADDITIONS: additions, CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(additions),
      };
      delete env.CAREER_OPS_DATA_DIR;
      delete env.CAREER_OPS_CODE_ROOT;
      delete env.CAREER_OPS_MERGE_CSV_IMPORT;
      const run = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs'), ...(backfill ? ['--backfill-urls'] : [])], { env, encoding: 'utf-8', timeout: 30000 });
      assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
      const rows = readFileSync(tracker, 'utf-8').split('\n').filter((row) => row.includes('Fixture Co'));
      assert.equal(rows.length, 1, 'same posting must update, not duplicate');
      const cells = rows[0].split('|').slice(1, -1).map((s) => s.trim());
      assert.equal(cells.length, labels.length + tail.length, 'rebuilt row must preserve undeclared tail cells');
      assert.deepEqual(cells.slice(labels.length), tail);
      const at = (label) => cells[labels.indexOf(label)];
      const parsed = parseTrackerRow(rows[0], detectColumns([line(labels)]));
      assert.equal(parsed.num, 9);
      assert.equal(parsed.company, 'Fixture Co');
      assert.equal(parsed.status, 'Applied');
      assert.equal(parsed.url, URL);
      assert.equal(at('#'), '9');
      assert.equal(at('Date'), backfill ? '2026-12-01' : '2026-12-02');
      assert.equal(at('Company'), 'Fixture Co');
      assert.equal(at('Role'), 'Platform Lead');
      assert.equal(at('Score'), backfill ? '4/5' : '4.5/5');
      assert.equal(at('Status'), 'Applied');
      assert.equal(at('PDF'), '❌');
      assert.equal(at('Report'), '[9](../reports/009-fixture.md)');
      assert.equal(extractCellUrl(at('URL')), URL);
      assert.equal(at('Notes'), backfill ? notes : `${notes.replace(/\|/g, ' / ')}. Re-eval 2026-12-02 (4→4.5): new evaluation`);
      if (labels.includes('Follow-up')) {
        assert.equal(at('Follow-up'), '2026-12-15');
        if (labels.includes('Contact')) assert.equal(at('Contact'), values.Contact);
      }
      if (!backfill) assert.deepEqual(readdirSync(join(additions, 'merged')), [filename]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
