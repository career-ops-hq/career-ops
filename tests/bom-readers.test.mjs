// tests/bom-readers.test.mjs: a UTF-8 byte-order mark (Windows Notepad,
// PowerShell Set-Content -Encoding UTF8) must not change what a reader finds.
//
// The BOM sits in front of the first character of the file, so it breaks any
// reader that treats the first line specially: the first outcome journal entry
// header, the scan-runs header, a `## Pending` heading on line 1 and a scan
// history header row.
//
// Run:  node --test tests/bom-readers.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOutcomeJournal } from '../calibrate.mjs';
import { computeRunStats } from '../stats.mjs';
import { hasPendingSection, parsePending } from '../sync-batch-input.mjs';
import { pendingPipelineUrls } from '../liveness-core.mjs';
import { readHistory } from '../filter-audit.mjs';
import { scanHistoryDataLines } from '../lib/scan-history-columns.mjs';

const BOM = '\uFEFF';

test('calibrate: the first journal entry of a BOM file is read', () => {
  const journal = '## Entry: 2026-01-09\n- **Outcome Type**: rejected\n- **Verbatim Feedback**:\n> no thanks\n- **Notes**: n\n';
  const want = parseOutcomeJournal(journal);
  assert.equal(want.latestType, 'rejected');
  assert.deepEqual(parseOutcomeJournal(BOM + journal), want);
  // The BOM only ever leads the file: one inside a quote is left alone.
  assert.deepEqual(parseOutcomeJournal(journal.replace('no thanks', `a${BOM}b`)).feedback, [`a${BOM}b`]);
});

test('stats: a BOM scan-runs header still names its columns', () => {
  const runs = 'timestamp\tstatus\tfound\tnew_added\tfiltered_title\n2026-12-01T10:00:00Z\tcompleted\t10\t4\t2\n';
  const want = computeRunStats(runs);
  assert.equal(want.totalRuns, 1);
  assert.deepEqual(computeRunStats(BOM + runs), want);
  assert.equal(computeRunStats(BOM), null);
  assert.equal(computeRunStats(''), null);
});

test('pipeline readers: a Pending heading on line 1 of a BOM file is found', () => {
  const pipeline = '## Pending\n\n- [ ] https://boards.greenhouse.io/x/jobs/1 | X | Eng\n\n## Processed\n';
  assert.equal(hasPendingSection(BOM + pipeline), true);
  assert.deepEqual(parsePending(BOM + pipeline).map((e) => e.url), ['https://boards.greenhouse.io/x/jobs/1']);
  assert.deepEqual(pendingPipelineUrls(BOM + pipeline), ['https://boards.greenhouse.io/x/jobs/1']);
  // CRLF and BOM together
  assert.equal(parsePending(BOM + pipeline.replace(/\n/g, '\r\n')).length, 1);
  // A heading that is not Pending stays not Pending
  assert.equal(hasPendingSection(`${BOM}## Processed\n\n- [x] https://a.com/1\n`), false);
});

test('scan history: a BOM header row is a header, not a posting', () => {
  const tsv = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\nhttps://boards.greenhouse.io/x/jobs/1\t2026-01-01\tgh\tEng\tX\tadded\n';
  assert.equal(readHistory(BOM + tsv).length, 1);
  assert.deepEqual(readHistory(BOM + tsv), readHistory(tsv));
  assert.equal(scanHistoryDataLines(BOM + tsv)[0].startsWith('https://'), true);
  // a headerless file keeps its first row
  const headerless = 'https://boards.greenhouse.io/x/jobs/1\t2026-01-01\tgh\tEng\tX\tadded\n';
  assert.equal(readHistory(BOM + headerless).length, 1);
  assert.equal(scanHistoryDataLines(BOM + headerless)[0].startsWith('https://'), true);
});
