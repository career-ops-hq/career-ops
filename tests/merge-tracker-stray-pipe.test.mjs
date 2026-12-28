// Existing Notes with a stray pipe must survive re-evaluation without moving
// the URL or user-owned columns. Exercise both parsing and raw-cell rebuilding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT, NODE, isolatedBatchStatePath } from './helpers.mjs';
import { extractCellUrl } from '../tracker-parse.mjs';

const URL = 'https://jobs.lever.co/fixture-co/0a1b2c3d-1111-2222-3333-444455556666';
const STANDARD = ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Report', 'Notes', 'URL'];
const CUSTOM = ['Notes', '#', 'Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Report', 'URL', 'Follow-up', 'Contact'];
const TSV_HEADER = 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl';

for (const { name, labels, notes, closed = true } of [
  { name: 'standard ten-column row', labels: STANDARD, notes: 'asked about C|C++' },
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
        Notes: notes, URL, 'Follow-up': '2026-12-15', Contact: closed ? '' : 'fixture contact',
      };
      const line = (cells) => `| ${cells.join(' | ')}${closed ? ' |' : ''}`;
      writeFileSync(tracker, ['# Applications Tracker', '', line(labels), `| ${labels.map(() => '---').join(' | ')} |`,
        line(labels.map((label) => values[label])), ''].join('\n'));
      const filename = '009-fixture.tsv';
      writeFileSync(join(additions, filename), `${TSV_HEADER}\n${[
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
      const run = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs')], { env, encoding: 'utf-8', timeout: 30000 });
      assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
      const rows = readFileSync(tracker, 'utf-8').split('\n').filter((row) => row.includes('Fixture Co'));
      assert.equal(rows.length, 1, 'same posting must update, not duplicate');
      const cells = rows[0].split('|').slice(1, -1).map((s) => s.trim());
      assert.equal(cells.length, labels.length, 'rebuilt row must match the physical header width');
      const at = (label) => cells[labels.indexOf(label)];
      assert.equal(at('#'), '9');
      assert.equal(at('Date'), '2026-12-02');
      assert.equal(at('Company'), 'Fixture Co');
      assert.equal(at('Role'), 'Platform Lead');
      assert.equal(at('Score'), '4.5/5');
      assert.equal(at('Status'), 'Applied');
      assert.equal(at('PDF'), '❌');
      assert.equal(at('Report'), '[9](../reports/009-fixture.md)');
      assert.equal(extractCellUrl(at('URL')), URL);
      assert.equal(at('Notes'), `${notes.replace(/\|/g, ' / ')}. Re-eval 2026-12-02 (4→4.5): new evaluation`);
      if (labels.includes('Follow-up')) {
        assert.equal(at('Follow-up'), '2026-12-15');
        assert.equal(at('Contact'), values.Contact);
      }
      assert.deepEqual(readdirSync(join(additions, 'merged')), [filename]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
