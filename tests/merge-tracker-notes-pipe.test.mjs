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
      batchStateFile: join(root, 'batch', 'batch-state.tsv'),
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

test('an extra trailing cell does not fold aligned URL and Contact columns into Notes', async () => {
  const header = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL | Contact |';
  const { row } = await reevaluate({
    header,
    row: `| 7 | 2026-12-01 | Fixture Co | Platform Lead | 3.5/5 | Applied | ❌ | — | note | ${URL} | recruiter@example.test | keep-me |`,
  });
  const cells = cellsOf(row);
  assert.equal(cells.length, cellsOf(header).length + 1, `trailing cell dropped or folded: ${row}`);
  assert.equal(extractCellUrl(cells[9]), URL);
  assert.equal(cells[10], 'recruiter@example.test');
  assert.equal(cells[11], 'keep-me');
});

test('Notes left of # with a pipe keeps its row number reserved and sorted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tracker-notes-left-pipe-'));
  const followups = process.env.CAREER_OPS_FOLLOWUPS;
  process.env.CAREER_OPS_FOLLOWUPS = join(root, 'data', 'follow-ups.md');
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'batch', 'tracker-additions'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    writeFileSync(tracker, [
      '# Applications Tracker', '',
      '| Notes | # | Date | Company | Role | Score | Status | PDF | Report | URL |',
      '|---|---|---|---|---|---|---|---|---|---|',
      `| asked about C|C++ | 42 | 2026-12-01 | Fixture Co | Platform Lead | 3.5/5 | Applied | ❌ | — | ${URL} |`,
      '| plain | 10 | 2026-12-02 | Other Co | Backend Engineer | 3.2/5 | Applied | ❌ | — | https://jobs.other-co.example/10 |',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'batch', 'tracker-additions', '42-new-co.tsv'), [
      'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl',
      '42\t2026-12-20\tNew Co\tStaff Engineer\tEvaluated\t4.4/5\t❌\t—\tnew note\thttps://jobs.new-co.example/42',
      '',
    ].join('\n'));
    const code = await mergeTracker({
      appsFile: tracker, dataRoot: root,
      batchStateFile: join(root, 'batch', 'batch-state.tsv'),
      logger: { log() {}, warn() {}, error() {} },
    });
    assert.equal(code, 0);
    const dataRows = readFileSync(tracker, 'utf8').split('\n').filter((line) => line.startsWith('| ') && !line.startsWith('| Notes |'));
    assert.equal(dataRows.length, 3);
    assert.equal(cellsOf(dataRows[0])[1], '10');
    assert.equal(cellsOf(dataRows[1])[2], '42', `expected folded #42 in second position: ${dataRows[1]}`);
    assert.equal(cellsOf(dataRows[2])[1], '43', `expected collision fallback #43 instead of duplicate #42: ${dataRows[2]}`);
  } finally {
    if (followups === undefined) delete process.env.CAREER_OPS_FOLLOWUPS;
    else process.env.CAREER_OPS_FOLLOWUPS = followups;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a numeric-prefix row number stays reserved instead of folding into Notes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tracker-notes-num-prefix-'));
  const followups = process.env.CAREER_OPS_FOLLOWUPS;
  process.env.CAREER_OPS_FOLLOWUPS = join(root, 'data', 'follow-ups.md');
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'batch', 'tracker-additions'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    writeFileSync(tracker, [
      '# Applications Tracker', '',
      '| Date | Company | Role | Score | Status | PDF | Report | Notes | # |',
      '|---|---|---|---|---|---|---|---|---|',
      '| 2026-12-01 | Fixture Co | Platform Lead | 3.5/5 | Applied | ❌ | — | note | 42draft | keep-me |',
      '| 2026-12-02 | Pipe Co | SRE | 3.4/5 | Applied | ❌ | — | asked about C|C++ | 10 |',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'batch', 'tracker-additions', '42-new-co.tsv'), [
      'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl',
      '42\t2026-12-20\tNew Co\tStaff Engineer\tEvaluated\t4.4/5\t❌\t—\tnew note\thttps://jobs.new-co.example/42',
      '',
    ].join('\n'));
    const code = await mergeTracker({
      appsFile: tracker, dataRoot: root,
      batchStateFile: join(root, 'batch', 'batch-state.tsv'),
      logger: { log() {}, warn() {}, error() {} },
    });
    assert.equal(code, 0);
    const dataRows = readFileSync(tracker, 'utf8').split('\n').filter((line) => line.startsWith('| 2026-'));
    assert.equal(dataRows.length, 3);
    assert.ok(dataRows[0].includes('Pipe Co'), `expected #10 sorted first: ${dataRows[0]}`);
    assert.ok(dataRows[1].includes('Fixture Co'), `expected #42draft sorted second: ${dataRows[1]}`);
    assert.ok(dataRows[2].includes('New Co'), `expected #43 sorted third: ${dataRows[2]}`);
    assert.equal(cellsOf(dataRows[1])[8], '42draft', `expected 42draft preserved: ${dataRows[1]}`);
    assert.equal(cellsOf(dataRows[1])[9], 'keep-me', `expected trailing cell preserved: ${dataRows[1]}`);
    assert.equal(cellsOf(dataRows[0])[9], '10', `expected ordinary number preserved: ${dataRows[0]}`);
    assert.equal(cellsOf(dataRows[2])[8], '43', `expected collision fallback #43 instead of reusing 42: ${dataRows[2]}`);
  } finally {
    if (followups === undefined) delete process.env.CAREER_OPS_FOLLOWUPS;
    else process.env.CAREER_OPS_FOLLOWUPS = followups;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a URL-shaped note fragment folds back when the declared URL cell is empty', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tracker-notes-url-fragment-'));
  const followups = process.env.CAREER_OPS_FOLLOWUPS;
  process.env.CAREER_OPS_FOLLOWUPS = join(root, 'data', 'follow-ups.md');
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'batch', 'tracker-additions'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    const noteUrl = 'https://jobs.x.example/n';
    writeFileSync(tracker, [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
      '|---|---|---|---|---|---|---|---|---|---|',
      `| 7 | 2026-12-01 | Fixture Co | Platform Lead | 3.5/5 | Applied | ❌ | — | asked about C|${noteUrl} |  |`,
      '',
    ].join('\n'));
    writeFileSync(join(root, 'batch', 'tracker-additions', '8-fixture-co.tsv'), [
      'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl',
      '8\t2026-12-20\tFixture Co\tPlatform Lead\tEvaluated\t4.4/5\t❌\t—\tnewer evaluation\t',
      '',
    ].join('\n'));
    const code = await mergeTracker({
      appsFile: tracker, dataRoot: root,
      batchStateFile: join(root, 'batch', 'batch-state.tsv'),
      logger: { log() {}, warn() {}, error() {} },
    });
    assert.equal(code, 0);
    const row = readFileSync(tracker, 'utf8').split('\n').find((line) => /^\| 7 \|/.test(line));
    const cells = cellsOf(row);
    assert.equal(cells.length, 10, `expected row width preserved: ${row}`);
    assert.match(cells[8], /asked about C \/ https:\/\/jobs\.x\.example\/n/);
    assert.equal(cells[9], '', `expected empty URL cell preserved: ${row}`);
  } finally {
    if (followups === undefined) delete process.env.CAREER_OPS_FOLLOWUPS;
    else process.env.CAREER_OPS_FOLLOWUPS = followups;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a Contact cell containing a URL is not shifted into the posting URL column', async () => {
  const header = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL | Contact |';
  const contactUrl = 'https://contact.example/recruiter';
  const { row } = await reevaluate({
    header,
    row: `| 7 | 2026-12-01 | Fixture Co | Platform Lead | 3.5/5 | Applied | ❌ | — | note | ${URL} | ${contactUrl} | keep-me |`,
  });
  const cells = cellsOf(row);
  assert.equal(cells.length, cellsOf(header).length + 1, `trailing cell dropped or folded: ${row}`);
  assert.equal(extractCellUrl(cells[9]), URL);
  assert.equal(cells[10], contactUrl);
  assert.equal(cells[11], 'keep-me');
});

test('a hex-prefixed row number stays reserved instead of folding into Notes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tracker-notes-num-hex-'));
  const followups = process.env.CAREER_OPS_FOLLOWUPS;
  process.env.CAREER_OPS_FOLLOWUPS = join(root, 'data', 'follow-ups.md');
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'batch', 'tracker-additions'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    writeFileSync(tracker, [
      '# Applications Tracker', '',
      '| Date | Company | Role | Score | Status | PDF | Report | Notes | # |',
      '|---|---|---|---|---|---|---|---|---|',
      '| 2026-12-01 | Fixture Co | Platform Lead | 3.5/5 | Applied | ❌ | — | note | 0x2a | keep-me |',
      '| 2026-12-02 | Pipe Co | SRE | 3.4/5 | Applied | ❌ | — | asked about C|C++ | 10 |',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'batch', 'tracker-additions', '42-new-co.tsv'), [
      'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl',
      '42\t2026-12-20\tNew Co\tStaff Engineer\tEvaluated\t4.4/5\t❌\t—\tnew note\thttps://jobs.new-co.example/42',
      '',
    ].join('\n'));
    const code = await mergeTracker({
      appsFile: tracker, dataRoot: root,
      batchStateFile: join(root, 'batch', 'batch-state.tsv'),
      logger: { log() {}, warn() {}, error() {} },
    });
    assert.equal(code, 0);
    const dataRows = readFileSync(tracker, 'utf8').split('\n').filter((line) => line.startsWith('| 2026-'));
    assert.equal(dataRows.length, 3);
    assert.ok(dataRows[0].includes('Pipe Co'), `expected #10 sorted first: ${dataRows[0]}`);
    assert.ok(dataRows[1].includes('Fixture Co'), `expected #0x2a (42) sorted second: ${dataRows[1]}`);
    assert.ok(dataRows[2].includes('New Co'), `expected #43 sorted third: ${dataRows[2]}`);
    assert.equal(cellsOf(dataRows[1])[8], '0x2a', `expected 0x2a preserved: ${dataRows[1]}`);
    assert.equal(cellsOf(dataRows[1])[9], 'keep-me', `expected trailing cell preserved: ${dataRows[1]}`);
    assert.equal(cellsOf(dataRows[0])[9], '10', `expected ordinary number preserved: ${dataRows[0]}`);
    assert.equal(cellsOf(dataRows[2])[8], '43', `expected collision fallback #43 instead of reusing 42: ${dataRows[2]}`);
  } finally {
    if (followups === undefined) delete process.env.CAREER_OPS_FOLLOWUPS;
    else process.env.CAREER_OPS_FOLLOWUPS = followups;
    rmSync(root, { recursive: true, force: true });
  }
});
