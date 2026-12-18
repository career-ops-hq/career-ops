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
import { loadYaml } from '../lib/yaml-document.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

test('yaml: a BOM before a leading comment does not hide the document', () => {
  // portals.yml and profile.yml both open with a comment line from their templates.
  const text = '# Portal Scanner Configuration\ntitle_filter:\n  positive: [Operations]\n';
  const want = loadYaml(text);
  assert.deepEqual(loadYaml(BOM + text), want);
  assert.deepEqual(loadYaml(BOM + text.replace(/\n/g, '\r\n')), want);
  // A BOM-only or BOM-plus-comments file is still an empty document.
  assert.equal(loadYaml(BOM), null);
  assert.equal(loadYaml(BOM + '# only a comment\n'), null);
  // The BOM only ever leads the file: one inside a value is left alone.
  assert.equal(loadYaml(`a: "x${BOM}y"\n`).a, `x${BOM}y`);
});

test('validate-portals: the portals.yml template saved with a BOM validates', (t) => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const dataRoot = mkdtempSync(join(tmpdir(), 'co-bom-portals-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10 }));
  writeFileSync(join(dataRoot, 'portals.yml'), BOM + readFileSync(join(root, 'templates', 'portals.example.yml'), 'utf8'));
  const r = spawnSync(process.execPath, [join(root, 'validate-portals.mjs')], {
    cwd: dataRoot, encoding: 'utf8', timeout: 60_000, windowsHide: true,
    env: { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: join(dataRoot, 'portals.yml') },
  });
  assert.equal(r.status, 0, `validate-portals exited ${r.status}: ${r.stdout}${r.stderr}`);
});
