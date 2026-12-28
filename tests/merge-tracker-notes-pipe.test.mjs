// A `|` typed into Notes splits that cell. A re-evaluation used to drop the
// text after the pipe and leave it behind as an extra URL cell (#10319).
// The whole note stays, the URL stays in its own column, and a column the
// header declares but career-ops does not map stays a column of its own.
// Fictional companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeTracker } from '../merge-tracker.mjs';
import { extractCellUrl } from '../tracker-parse.mjs';

const URL = 'https://jobs.fixture-co.example/platform-lead/7';

async function reevaluate({ header, row, notes = 'newer evaluation' }) {
  const root = mkdtempSync(join(tmpdir(), 'tracker-notes-pipe-'));
  const followups = process.env.CAREER_OPS_FOLLOWUPS;
  process.env.CAREER_OPS_FOLLOWUPS = join(root, 'data', 'follow-ups.md');
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'batch', 'tracker-additions'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    const labels = header.split('|').slice(1, -1);
    writeFileSync(tracker, [
      '# Applications Tracker', '',
      header,
      `|${labels.map(() => '---').join('|')}|`,
      row, '',
    ].join('\n'));
    writeFileSync(join(root, 'batch', 'tracker-additions', '8-fixture-co.tsv'), [
      'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl',
      `8\t2026-12-20\tFixture Co\tPlatform Lead\tEvaluated\t4.4/5\t❌\t—\t${notes}\t${URL}`,
      '',
    ].join('\n'));
    const code = await mergeTracker({
      appsFile: tracker, dataRoot: root,
      logger: { log() {}, warn() {}, error() {} },
    });
    assert.equal(code, 0);
    const written = readFileSync(tracker, 'utf8').split('\n').find((line) => /^\| \d+ \|/.test(line));
    return { header, row: written };
  } finally {
    if (followups === undefined) delete process.env.CAREER_OPS_FOLLOWUPS;
    else process.env.CAREER_OPS_FOLLOWUPS = followups;
    rmSync(root, { recursive: true, force: true });
  }
}

function cellsOf(line) {
  return line.split('|').slice(1, -1).map((cell) => cell.trim());
}

test('a re-evaluation keeps the note text after a literal pipe', async () => {
  const header = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
  const { row } = await reevaluate({
    header,
    row: `| 7 | 2026-12-01 | Fixture Co | Platform Lead | 3.5/5 | Applied | ❌ | — | asked about C|C++ | ${URL} |`,
  });
  const cells = cellsOf(row);
  assert.equal(cells.length, cellsOf(header).length, `row grew a cell: ${row}`);
  assert.equal(cells[5], 'Applied', 'the status already on the row stays');
  assert.equal(cells[4], '4.4/5');
  assert.match(cells[8], /asked about C \/ C\+\+/);
  assert.equal(extractCellUrl(cells[9]), URL, 'the posting URL stays in its column');
});

test('two pipes in one note both survive the re-evaluation', async () => {
  const header = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
  const { row } = await reevaluate({
    header,
    row: `| 7 | 2026-12-01 | Fixture Co | Platform Lead | 3.5/5 | Applied | ❌ | — | remote|hybrid|onsite | ${URL} |`,
  });
  const cells = cellsOf(row);
  assert.equal(cells.length, cellsOf(header).length);
  assert.match(cells[8], /remote \/ hybrid \/ onsite/);
  assert.equal(extractCellUrl(cells[9]), URL);
});

test('a declared custom column stays put when the note contains a pipe', async () => {
  const header = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL | Contact |';
  const { row } = await reevaluate({
    header,
    row: `| 7 | 2026-12-01 | Fixture Co | Platform Lead | 3.5/5 | Applied | ❌ | — | asked about C|C++ | ${URL} | recruiter@example.test |`,
  });
  const cells = cellsOf(row);
  assert.equal(cells.length, cellsOf(header).length, `custom column shifted: ${row}`);
  assert.match(cells[8], /asked about C \/ C\+\+/);
  assert.equal(extractCellUrl(cells[9]), URL);
  assert.equal(cells[10], 'recruiter@example.test');
});

test('a cell past a header with no Notes column is still kept', async () => {
  const header = '| # | Date | Company | Role | Score | Status | PDF | Report |';
  const { row } = await reevaluate({
    header,
    row: '| 7 | 2026-12-01 | Fixture Co | Platform Lead | 3.5/5 | Applied | ❌ | — | an earlier note |',
  });
  assert.match(row, /\| an earlier note \|$/);
  assert.match(row, /\| Applied \|/);
});
