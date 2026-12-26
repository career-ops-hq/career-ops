// tests/crlf-contract.test.mjs — every script that edits or reads a user file
// must treat a CRLF file (a Windows editor, git autocrlf) like an LF one.
//
// Writers: the CRLF edit is the LF edit with CRLF endings. edit(crlf(x)) must
// equal crlf(edit(x)), and edit(x) must change x and leave no CR. That one
// check covers a bare LF among CRLF lines, a rewritten row that lost its CR, a
// CR doubled to CR CR LF, and a field lookup that stopped matching because the
// line kept its CR.
//
// Readers: read(crlf(x)) must deep-equal read(x).
//
// A writer or reader that gets a CRLF fix adds a row to WRITERS or READERS
// below, not a test file of its own. The cases at the end are the few whose
// expected result is not "same as LF": mixed endings, lone CRs and payloads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { applyAdd } from '../add-entry.mjs';
import { upsertApplicationAnswersSection } from '../application-answers.mjs';
import { parseOutcomeJournal } from '../calibrate.mjs';
import { appendPendingRow } from '../capture-jd.mjs';
import { insertIntoTrackedCompanies, renderPortalEntry } from '../discover-ats.mjs';
import { writeCompFields } from '../lib/comp-fields.mjs';
import { computeFixes } from '../fix-slugs.mjs';
import { analyzeFromContent, parseFollowups } from '../followup-cadence.mjs';
import { clearNextPin, replaceNextPin } from '../followup-seed.mjs';
import { failureExcerpt } from '../lib/failure-excerpt.mjs';
import { loadMachineSummary } from '../lib/machine-summary.mjs';
import { SCAN_HISTORY_COLUMNS, parseScanHistoryLine, parsedScanHistory, scanHistoryDataLines } from '../lib/scan-history-columns.mjs';
import { appendRankAnnotation, applyAnnotations, formatRankSegment, parsePendingEntries } from '../rank-pipeline.mjs';
import { rememberCli } from '../remember-cli.mjs';
import { appendToPipeline } from '../scan.mjs';
import { parseReportGaps } from '../upskill.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const crlf = (text) => text.replace(/\r?\n/g, '\r\n');
const lines = (...l) => l.join('\n');

/** A scratch directory holding `files`, removed when the test ends. */
function sandbox(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'co-crlf-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

/**
 * Runs a repo script with `dir` as its data root; fails the test on a non-zero
 * exit. Every CAREER_OPS_ variable from the developer's shell is dropped, since
 * any of them can point a script at another file; a row sets the ones it needs.
 */
function runScript(dir, script, args = [], env = {}) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('CAREER_OPS_')));
  const base = { ...inherited, CAREER_OPS_ROOT: dir };
  const r = spawnSync(process.execPath, [join(ROOT, script), ...args], { cwd: dir, env: { ...base, ...env }, encoding: 'utf-8', timeout: 60_000 });
  assert.equal(r.status, 0, describeSpawn(r, `${script} ${args.join(' ')} exited ${r.status}\n\n`));
  return r.stdout;
}

/**
 * A spawned writer that stamps the current date or minute. The LF and CRLF
 * runs can straddle a minute or midnight, so the stamp it adds is masked. A
 * date already in the input is left as it is, so a writer that changes nothing,
 * or rewrites an existing date, still fails the row. Fixture dates sit in 2001
 * so today's stamp is never one of them. The mask leaves line endings alone.
 */
const undated = (edit) => async (t, text) => (await edit(t, text))
  .replace(/(\d{4}-\d{2}-\d{2})(?: \d{2}:\d{2})?/g, (stamp, date) => (text.includes(date) ? stamp : 'STAMP'));

/**
 * A writer that edits the file at `rel` inside a sandbox. `extra` files are
 * written as given, LF; only the edited file's endings vary.
 */
const fileWriter = (rel, run, extra = {}) => async (t, text) => {
  const dir = sandbox(t, { ...extra, [rel]: text });
  await run(dir, join(dir, rel));
  return readFileSync(join(dir, rel), 'utf-8');
};

const TRACKER_HEAD = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];
const tracker = (...rows) => lines(...TRACKER_HEAD, ...rows, '');
const ACME_ROW = '| 1 | 2026-01-01 | Acme | ML Engineer | 4.5/5 | Applied | ❌ | [1](reports/001-acme-2026-01-01.md) | a |';
const MERGE_EXTRA = {
  'reports/001-acme-2026-01-01.md': '# R1\n\n**URL:** https://x.example/1\n',
  'reports/002-newco-2026-01-03.md': '# R2\n\n**URL:** https://x.example/2\n',
};
const NEWCO_ADDITION = lines(
  'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
  '2\t2026-01-03\tNewco\tBackend\tEvaluated\t4.1/5\t❌\t[2](reports/002-newco-2026-01-03.md)\tnote', '');
const mergeTracker = (args, extra = {}) => fileWriter('data/applications.md',
  (dir, path) => runScript(dir, 'merge-tracker.mjs', args, { CAREER_OPS_TRACKER: path }), { ...MERGE_EXTRA, ...extra });

const CV = lines('# CV', '', '## Experience', '', '- Job A', '', '## Projects', '', '- **Old** thing', '', '## Skills', '', '- x', '');
const DIGEST = lines('# Digest', '', '## Old -- thing', '', 'body', '');
const REPORT = lines('# Report', '', '## A) Summary', 'foo', '', '## Application Answers', '', 'old', '', '## Z) Next', 'bar', '');
const ANSWERS = { date: '2026-01-01', state: 'filled', freeText: [{ question: 'Why?', answer: 'Because' }] };
const CAPTURE_URL = 'https://example.test/jobs/engineer-1';
const PIPELINE = lines('# Pipeline', '', '## Pending', '', '- [ ] https://example.test/jobs/old | Old | Role', '', '## Processed', '', '- [x] https://example.test/jobs/done | Done | Role', '');
const FOLLOWUPS = lines('# Follow-up History', '', '| # | Date | Company | Role | Channel | Contact | Notes |', '|---|------|---------|------|---------|---------|-------|', '');
const seedOpts = (path, date) => ({ followupsPath: path, lockDir: join(dirname(path), 'lock'), date, now: new Date(2029, 11, 31) });
const RANK_PIPELINE = lines('# Pipeline', '', '## Pending', '', '- [ ] https://e.test/1 | Acme | Eng', '- [ ] https://e.test/2 | Beta | Dev', '');
const RANK_SEGMENT = formatRankSegment(4, 'good fit');
const CUSTOM = lines('# Custom Instructions -- career-ops', '', '## House Rules', '', '- Write dates as YYYY-MM-DD.', '', '## Output Preferences', '', '- Keep the verdict first.', '');
const moveFooToLever = text => computeFixes(text, [{ name: 'Foo', status: 'missing', ats: 'greenhouse', suggested: { ats: 'lever', slug: 'foo' } }], { dateStr: '2026-10-12' }).text;
const PORTALS = lines('tracked_companies:', '  - name: Foo', '    careers_url: https://job-boards.greenhouse.io/old', '    api: https://boards-api.greenhouse.io/v1/boards/old/jobs', '    enabled: true', '');
const PORTALS_TEMPLATE = readFileSync(join(ROOT, 'templates', 'portals.example.yml'), 'utf-8').replace(/\r\n/g, '\n');
const NEW_BOARDS = [
  renderPortalEntry({ name: 'Acme Robotics', careers_url: 'https://jobs.ashbyhq.com/acme' }),
  renderPortalEntry({ name: 'Globex', careers_url: 'https://boards.greenhouse.io/globex' }),
];
const RECONCILE_URL = 'https://jobs.example.test/4521';

const SUMMARY = lines('## Machine Summary', '', '```yaml', 'company: "Northwind"', 'role: "Platform Engineer"', 'score: 4.2', 'final_decision: "Apply"', 'hard_stops: []', '```', '');
const JSON_SUMMARY = lines('## Machine Summary', '', '```yaml', '{"company":"Northwind","role":"Platform Engineer","score":4.2,"final_decision":"Apply","hard_stops":[]}', '```', '');
const COMP = { comp_min: 5000, comp_source: 'jd_stated' };
const debriefSync = fileWriter('reports/007-northwind.md',
  (dir) => runScript(dir, 'debrief-sync.mjs', ['--app', '7', '--dealbreaker', 'On-site relocation is not possible'], { CAREER_OPS_FOLLOWUPS: '', CAREER_OPS_PROFILE: '' }),
  { 'data/applications.md': tracker('| 7 | 2026-01-05 | Northwind | Platform Engineer | 4.2/5 | Interview | — | [7](reports/007-northwind.md) | screen done |') });

const WRITERS = [
  ['add-entry: a cv.md project', async (_t, text) => applyAdd({ cv: { section: 'Projects', dedupKey: 'New', entry: '- **New** thing' } }, { cvText: text }).cv, CV],
  ['add-entry: an article-digest.md entry', async (_t, text) => applyAdd({ articleDigest: { dedupKey: 'NewOne', entry: '## NewOne -- x\n\nhello' } }, { articleText: text }).articleDigest, DIGEST],
  ['add-entry: an article-digest.md update bullet', async (_t, text) => applyAdd({ articleDigestUpdate: { dedupKey: 'Old', bullet: '- Update 2026-12-02: more' } }, { articleText: text }).articleDigest, DIGEST],
  ['agent-inbox: add', undated(fileWriter('data/agent-inbox.md', (dir) => runScript(dir, 'agent-inbox.mjs', ['add', 'third']))),
    lines('# Agent Inbox', '', '- [ ] 2001-01-01 — first', '- [ ] 2001-01-02 — second', '')],
  ['agent-inbox: resolve puts the result before the line break', undated(fileWriter('data/agent-inbox.md', (dir) => runScript(dir, 'agent-inbox.mjs', ['resolve', '1', '--result', 'done it']))),
    lines('# Agent Inbox', '', '- [ ] 2001-01-01 — first', '- [ ] 2001-01-02 — second', '')],
  ['application-answers: replaces an existing section', async (_t, text) => upsertApplicationAnswersSection(text, ANSWERS), REPORT],
  ['application-answers: appends a missing section', async (_t, text) => upsertApplicationAnswersSection(text, ANSWERS), lines('# Report', '', 'foo', '')],
  ['assessment-log: add', undated(fileWriter('data/assessments.tsv', (dir) => runScript(dir, 'assessment-log.mjs', ['add', '--company', 'ExampleCorp', '--platform', 'portal', '--subject', 'Demo']))),
    '2001-07-01\tFakeCo\t-\teSkill\tExcel\t70\t90\t\n'],
  ['capture-jd: a row into an existing Pending section', fileWriter('pipeline.md', (_dir, path) => appendPendingRow(path, `- [ ] ${CAPTURE_URL} | Example | Engineer`, CAPTURE_URL)), PIPELINE],
  ['capture-jd: a row under an empty Pending heading', fileWriter('pipeline.md', (_dir, path) => appendPendingRow(path, `- [ ] ${CAPTURE_URL} | Example | Engineer`, CAPTURE_URL)), lines('# Pipeline', '', '## Pending', '')],
  ['capture-jd: a created Pending section', fileWriter('pipeline.md', (_dir, path) => appendPendingRow(path, `- [ ] ${CAPTURE_URL} | Example | Engineer`, CAPTURE_URL)), lines('# Pipeline', '', '## Processed', '')],
  ['comp-fields: writeCompFields fills a Machine Summary', async (_t, text) => writeCompFields(text, COMP), lines('# R', '', '## Machine Summary', '', '```yaml', 'advertised_comp: x', '```', '')],
  ['comp-fields: writeCompFields fills an empty fence', async (_t, text) => writeCompFields(text, COMP), lines('# R', '', '## Machine Summary', '', '```yaml', '```', '', '## Notes', '')],
  ['debrief-sync: a dealbreaker rewrites the Machine Summary', debriefSync, lines('# Evaluation: Northwind', '', SUMMARY)],
  ['debrief-sync: a dealbreaker rewrites a JSON Machine Summary', debriefSync, lines('# Evaluation: Northwind', '', JSON_SUMMARY)],
  ['dedup-tracker: promotes and merges a duplicate row', fileWriter('data/applications.md', (dir, path) => runScript(dir, 'dedup-tracker.mjs', [], { CAREER_OPS_TRACKER: path })), tracker(
    '| 1 | 2026-01-01 | Acme | ML Engineer | 4.5/5 | Evaluated | ❌ | [1](reports/1-acme.md) | a |',
    '| 2 | 2026-01-02 | Acme | ML Engineer | 4.0/5 | Interview | ❌ | [1](reports/1-acme.md) | b |')],
  ['discover-ats: adds boards to tracked_companies', async (_t, text) => insertIntoTrackedCompanies(text, NEW_BOARDS), PORTALS_TEMPLATE],
  ['employers-pick: --write adds a registry employer to portals.yml', fileWriter('portals.yml',
    (dir, path) => runScript(dir, 'employers-pick.mjs', ['--name', 'telefonica', '--write'], { CAREER_OPS_PORTALS: path })), PORTALS_TEMPLATE],
  ['fix-slugs: moves a board in portals.yml', async (_t, text) => moveFooToLever(text), PORTALS],
  ['followup-seed: adds and then replaces a pin', fileWriter('follow-ups.md', async (_dir, path) => {
    await replaceNextPin(3, seedOpts(path, '2030-01-15'));
    await replaceNextPin(3, seedOpts(path, '2030-02-01'));
    assert.equal((readFileSync(path, 'utf-8').match(/- next #3 /g) || []).length, 1);
  }), FOLLOWUPS],
  ['learn: apply adds an accepted rule', fileWriter('modes/_custom.md', (dir) => {
    const file = join(dir, 'candidates.json');
    writeFileSync(file, JSON.stringify({ candidates: [{
      kind: 'house-rule',
      change: { op: 'add', text: 'Write the PDF summary in first person.' },
      evidence: { source: 'user-message', quote: 'please stop writing my summary in third person' },
    }] }));
    const { pending } = JSON.parse(runScript(dir, 'learn.mjs', ['check', file]));
    runScript(dir, 'learn.mjs', ['apply', pending, '--accept', '1', '--reply', 'accept 1']);
  }, {
    'modes/_profile.md': lines('# Profile customization', '', '## Your Location Policy', '', '- Hybrid scores 3.0.', ''),
    'cv.md': '# Example Person\n',
    'article-digest.md': '# Digest\n',
    'config/profile.yml': 'candidate:\n  full_name: Example Person\n',
  }), CUSTOM],
  ['mark-pdf-ready: rewrites one row', fileWriter('data/applications.md', (dir) => runScript(dir, 'mark-pdf-ready.mjs', ['3'])),
    tracker('| 3 | 2026-01-05 | PipeCo | Engineer | 4/5 | applied | ❌ | [3](reports/003-pipeco-2026-01-05.md) | seed |')],
  ['merge-tracker: merges an addition', mergeTracker([], { 'batch/tracker-additions/2.tsv': NEWCO_ADDITION }), tracker(ACME_ROW)],
  ['merge-tracker: --migrate-via', mergeTracker(['--migrate-via']), tracker(ACME_ROW)],
  ['merge-tracker: --backfill-urls', mergeTracker(['--backfill-urls']), tracker(ACME_ROW)],
  ['normalize-statuses: rewrites one row', fileWriter('data/applications.md', (dir) => runScript(dir, 'normalize-statuses.mjs')),
    tracker('| 3 | 2026-01-05 | PipeCo | Engineer | 4/5 | applied | ❌ | [3](reports/003-pipeco-2026-01-05.md) | seed |')],
  ['rank-pipeline: annotates every pending row', async (_t, text) => {
    const { text: out, written } = applyAnnotations(text, parsePendingEntries(text).map((e) => ({ raw: e.raw, index: e.index, segment: RANK_SEGMENT })));
    assert.equal(written, 2);
    return out;
  }, RANK_PIPELINE],
  ['reconcile-pipeline: moves a finished row to Processed', fileWriter('data/pipeline.md', (dir, path) => {
    const state = join(dir, 'batch', 'batch-state.tsv');
    runScript(dir, 'reconcile-pipeline.mjs', ['--pipeline', path, '--state', state], { CAREER_OPS_DATA_DIR: dir });
  }, {
    'batch/batch-state.tsv': `id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n1\t${RECONCILE_URL}\tcompleted\t2026-09-01\t2026-09-01\t42\t4.2/5\t\t0\n`,
    'reports/042-example-2026-09-01.md': '**Score:** 4.2/5\n',
  }), lines('# Pipeline', '', '## Pending', '', `- [ ] ${RECONCILE_URL} | Example | Engineer`, '- [ ] https://jobs.example.test/pending | Other | Analyst', '', '## Processed', '', '')],
  ['remember-cli: replaces the CLI line in .env', fileWriter('.env', (dir) => rememberCli(dir, 'claude')), lines('FOO=1', 'CAREER_OPS_CLI=old', 'BAR=2', '')],
  ['scan: appends to Pending', fileWriter('pipeline.md', (dir, path) => appendToPipeline([{ url: CAPTURE_URL, title: 'Engineer', company: 'Example' }], { pipelinePath: path, scanHistoryPath: join(dir, 'scan-history.tsv') })), PIPELINE],
  ['scan: creates a Pending section', fileWriter('pipeline.md', (dir, path) => appendToPipeline([{ url: CAPTURE_URL, title: 'Engineer', company: 'Example' }], { pipelinePath: path, scanHistoryPath: join(dir, 'scan-history.tsv') })),
    lines('# Pipeline', '', '## Processed', '', '- [x] https://example.test/jobs/done | Done | Role', '')],
  ['sync-pdf-flags: flags a row whose PDF exists', fileWriter('data/applications.md', (dir, path) => runScript(dir, 'sync-pdf-flags.mjs', [], { CAREER_OPS_TRACKER: path, CAREER_OPS_PDF_INDEX: join(dir, 'pdf-index.tsv') }), {
    'pdf-index.tsv': '# report\tpdf\thtml\tformat\tdate\n1\toutput/1-acme-cv.pdf\toutput/1-acme.html\ta4\t2026-01-01\n',
    'output/1-acme-cv.pdf': '%PDF-1.4\n',
  }), tracker(
    '| 1 | 2026-01-01 | Acme | ML Eng | 4.5/5 | Evaluated | ❌ | [1](reports/1-acme.md) | |',
    '| 2 | 2026-01-02 | Globex | Data Eng | 4.0/5 | Evaluated | ❌ | [2](reports/2-globex.md) | |')],
];

for (const [name, edit, text] of WRITERS) {
  test(`${name}: a CRLF file gets the LF edit with CRLF endings`, async (t) => {
    const lf = await edit(t, text);
    assert.notEqual(lf, text, 'the edit must change the file, or this row proves nothing');
    assert.ok(!lf.includes('\r'), `an LF file gained a CR: ${JSON.stringify(lf)}`);
    assert.equal(await edit(t, crlf(text)), crlf(lf));
  });
}

const JOURNAL = lines(
  '# Outcome journal', '',
  '## Entry: 2026-01-01', '- **Outcome Type**: interview_progress', '- **Verbatim Feedback**:', '> Strong screen.', '> Next round Friday.', '- **Notes**: n', '',
  '## Entry: 2026-01-09', '- **Outcome Type**: rejected', '- **Verbatim Feedback**:', '> Went with an internal candidate.', '',
  '> (blank line above ends the quote)', '- **Notes**: n', '');
const GAP_REPORT = lines(
  '# Evaluation: Acme', '', '**Score:** 4.0/5', '', '## Gaps', '',
  '| Gap | Severity | Mitigation |', '|-----|----------|------------|', '| Kubernetes operators | high | learn |', '| Terraform | medium | read |', '',
  '| Other | table |', '|-------|-------|', '| Not a gap | x |', '', '## Next', '', 'text', '');
const BULLETS = lines('# Follow-up History', '', '- 2026-01-09 · #9 Acme — pinged the recruiter', '- 2026-01-16 · #9 Acme');
const CADENCE_TRACKER = lines(
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 9 | 2026-01-02 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | [40](reports/040-acme.md) |  |', '');
const SHORT_HISTORY_ROW = 'https://jobs.example.com/acme/1\t2026-11-01\tgreenhouse\tPlatform Engineer\tAcme\tadded';
const TAP_FAILURE = lines(
  'TAP version 13', '# Subtest: d fails', 'not ok 1 - d fails', '  ---', '  duration_ms: 0.854', "  type: 'test'",
  "  location: 'C:\\\\repo\\\\tests\\\\d-runner-fail.test.mjs:3:1'", "  failureType: 'testCodeFailure'", '  error: |-',
  '    Expected values to be strictly equal:', '', '    1 !== 2', '', "  code: 'ERR_ASSERTION'", "  name: 'AssertionError'",
  '  expected: 2', '  actual: 1', "  operator: 'strictEqual'", '  stack: |-',
  '    TestContext.<anonymous> (file:///C:/repo/tests/d-runner-fail.test.mjs:3:32)', '    Test.runInAsyncScope (node:async_hooks:214:14)',
  '  ...', '1..1', '# tests 1', '# fail 1', '');

/** analyze-patterns over six reports whose bodies end lines with `eol`. */
function analyzePatterns(t, eol) {
  const files = {};
  const rows = [];
  for (let n = 1; n <= 6; n++) {
    const file = `00${n}-co${n}-2026-01-01.md`;
    files[`reports/${file}`] = lines(`# Evaluation: Co${n}`, '', '**Score:** 3.6/5', '', '## Gaps', '',
      '| Gap | Severity | Mitigation |', '|-----|----------|------------|', '| Requires Kubernetes operators | high | learn |', '', '## Next', '', 'x', '').replace(/\n/g, eol);
    rows.push(`| ${n} | 2026-01-01 | Co${n} | Engineer | 3.6/5 | Rejected | ❌ | [${n}](reports/${file}) | f |`);
  }
  files['data/applications.md'] = tracker(...rows);
  const dir = sandbox(t, files);
  const out = JSON.parse(runScript(dir, 'analyze-patterns.mjs', ['--min-threshold', '1'], { CAREER_OPS_ROOT: '', CAREER_OPS_DATA_DIR: dir }));
  return { blockerAnalysis: out.blockerAnalysis, techStackGaps: out.techStackGaps, blockerBase: out.blockerBase };
}

// [name, read(text) → result, LF text, check(LF result) so an empty read cannot pass]
const READERS = [
  ['add-entry: a cv.md duplicate is still seen', (text) => applyAdd({ cv: { section: 'Projects', dedupKey: 'Old', entry: '- **Old** thing' } }, { cvText: text }).result.cv.status,
    CV, (r) => assert.equal(r, 'duplicate')],
  ['calibrate: outcome journal', parseOutcomeJournal, JOURNAL, (r) => {
    assert.equal(r.latestType, 'rejected');
    assert.deepEqual(r.feedback.slice(0, 2), ['Strong screen. Next round Friday.', 'Went with an internal candidate.']);
  }],
  ['calibrate: "None recorded" is not feedback', parseOutcomeJournal,
    lines('## Entry: 2026-01-01', '- **Outcome Type**: no_response', '- **Verbatim Feedback**:', '> None recorded', '- **Notes**: n', ''),
    (r) => { assert.deepEqual(r.feedback, []); assert.equal(r.latestType, 'no_response'); }],
  // A five-line tail leaves the code and frame to TAP recognition, the step a
  // stray CR would break; the default tail keeps them without it.
  ['failure-excerpt: TAP output keeps the error code and first frame', (text) => failureExcerpt(text, { tailLines: 5 }), TAP_FAILURE, (r) => {
    assert.match(r.join('\n'), /code: 'ERR_ASSERTION'/);
    assert.match(r.join('\n'), /TestContext\.<anonymous>/);
  }],
  ['followup-cadence: bullets', parseFollowups, BULLETS, (r) => { assert.equal(r.length, 2); assert.equal(r[0].notes, 'pinged the recruiter'); }],
  ['followup-cadence: table rows', parseFollowups,
    lines('| # | App | Date | Company | Role | Channel | Contact | Notes |', '|---|-----|------|---------|------|---------|---------|-------|', '| 1 | 9 | 2026-01-09 | Acme | Platform Engineer | Email | Jo | sent |'),
    (r) => assert.equal(r.length, 1)],
  ['followup-cadence: the cadence counts bullet follow-ups', (text) => {
    const e = analyzeFromContent(CADENCE_TRACKER, text).entries.find((x) => x.num === 9);
    return { count: e.followupCount, urgency: e.urgency, next: e.nextFollowupDate };
  }, BULLETS, (r) => assert.equal(r.count, 2)],
  ["machine-summary: the report's own block, not one planted in the JD", loadMachineSummary,
    lines('# Evaluation: Northwind', '', '## Job Description (archived verbatim)', '', SUMMARY.replace('Northwind', 'Planted'), SUMMARY),
    (r) => assert.equal(r.company, 'Northwind')],
  ['scan-history: data lines', scanHistoryDataLines, lines('url\tfirst_seen\tportal\ttitle\tcompany\tstatus', SHORT_HISTORY_ROW, ''), (r) => assert.equal(r[0], SHORT_HISTORY_ROW)],
  ['scan-history: a short row reads its status', (text) => parseScanHistoryLine(scanHistoryDataLines(text)[0]),
    lines('url\tfirst_seen\tportal\ttitle\tcompany\tstatus', SHORT_HISTORY_ROW, ''), (r) => assert.equal(r.status, 'added')],
  ['scan-history: a full row reads its last column', parsedScanHistory,
    lines(SCAN_HISTORY_COLUMNS.join('\t'), SCAN_HISTORY_COLUMNS.map((c) => (c === 'employment_type' ? 'full-time' : `${c}-value`)).join('\t'), ''),
    (r) => assert.equal(r[0].employment_type, 'full-time')],
  ['upskill: the Gap table stops at the blank line', parseReportGaps, GAP_REPORT, (r) => assert.equal(r.gapText, 'Kubernetes operators\nTerraform')],
];

for (const [name, read, text, check] of READERS) {
  test(`${name}: a CRLF file reads like the LF file`, () => {
    const lf = read(text);
    check(lf);
    assert.deepEqual(read(crlf(text)), lf);
  });
}

test('analyze-patterns: CRLF reports count their gaps like LF reports', (t) => {
  const lf = analyzePatterns(t, '\n');
  assert.deepEqual(lf.blockerAnalysis, [{ blocker: 'stack-mismatch', frequency: 6, percentage: 100 }]);
  assert.deepEqual(analyzePatterns(t, '\r\n'), lf);
});

// ── Cases whose answer is not "same as LF" ───────────────────────────────────

test('merge-tracker: on a mostly-CRLF tracker the new row is CRLF and a bare-LF row keeps its bytes', async (t) => {
  const out = await mergeTracker([], { 'batch/tracker-additions/2.tsv': NEWCO_ADDITION })(t, crlf(lines(...TRACKER_HEAD, '')) + ACME_ROW + '\n');
  const rows = out.split('\n');
  assert.ok(!rows.find((l) => l.startsWith('| 1 |')).endsWith('\r'), 'the old LF row is untouched');
  assert.ok(rows.find((l) => l.startsWith('| 2 |')).endsWith('\r'), 'the new row follows the CRLF majority');
});

test('merge-tracker: on a mostly-LF tracker with one CRLF line, the new row is LF', async (t) => {
  const out = await mergeTracker([], { 'batch/tracker-additions/2.tsv': NEWCO_ADDITION })(t, lines(...TRACKER_HEAD, '') + ACME_ROW + '\r\n');
  assert.ok(!out.split('\n').find((l) => l.startsWith('| 2 |')).endsWith('\r'));
});

test('merge-tracker: a CRLF last row with no line break gets its CR once a row follows it', async (t) => {
  const out = await mergeTracker([], { 'batch/tracker-additions/2.tsv': NEWCO_ADDITION })(t, crlf(lines(...TRACKER_HEAD, '')) + ACME_ROW);
  assert.match(out, /Newco/);
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false, JSON.stringify(out));
});

test('add-entry: a CRLF entry in the payload is not doubled to CR CR LF', () => {
  const cv = applyAdd({ cv: { section: 'Projects', dedupKey: 'New', entry: '- **New** thing\r\n  detail' } }, { cvText: crlf(CV) }).cv;
  assert.ok(!cv.includes('\r\r'));
  assert.equal(cv.replace(/\r\n/g, '').includes('\n'), false);
  const digest = applyAdd({ articleDigest: { dedupKey: 'NewOne', entry: '## NewOne -- x\r\n\r\nhello' } }, { articleText: crlf(DIGEST) }).articleDigest;
  assert.ok(!digest.includes('\r\r'));
});

test('fix-slugs: the moved board has the new careers_url and no leftover api key', () => {
  for (const text of [PORTALS, crlf(PORTALS)]) {
    const entry = yaml.load(moveFooToLever(text)).tracked_companies[0];
    assert.equal(entry.careers_url, 'https://jobs.lever.co/foo');
    assert.ok(!('api' in entry), `the old api line survived: ${JSON.stringify(entry)}`);
  }
});

test('followup-seed: clearing the pin restores a CRLF file byte for byte', async (t) => {
  const out = await fileWriter('follow-ups.md', async (_dir, path) => {
    await replaceNextPin(3, seedOpts(path, '2030-01-15'));
    await clearNextPin(3, seedOpts(path, '2030-01-15'));
  })(t, crlf(FOLLOWUPS));
  assert.equal(out, crlf(FOLLOWUPS));
});

test('rank-pipeline: a duplicate CRLF row is still matched after its twin is ranked', () => {
  const row = '- [ ] https://e.test/1 | Acme | Eng';
  const original = `## Pending\r\n${row}\r\n${row}\r\n`;
  const current = `## Pending\r\n${row} | ${RANK_SEGMENT}\r\n${row}\r\n`;
  const { text, written } = applyAnnotations(current, [{ raw: `${row}\r`, index: 2, segment: RANK_SEGMENT }], original);
  assert.equal(written, 1);
  assert.equal(text, `## Pending\r\n${row} | ${RANK_SEGMENT}\r\n${row} | ${RANK_SEGMENT}\r\n`);
});

test('rank-pipeline: appendRankAnnotation puts the segment before a trailing CR', () => {
  assert.equal(appendRankAnnotation('- [ ] https://e.test/1 | Acme | Eng\r', 4, 'good fit'), `- [ ] https://e.test/1 | Acme | Eng | ${RANK_SEGMENT}\r`);
});

test('calibrate: a CRLF journal with an LF entry appended reads both entries', () => {
  const [head, tail] = JOURNAL.split('## Entry: 2026-01-09');
  const got = parseOutcomeJournal(`${crlf(head)}## Entry: 2026-01-09${tail}`);
  assert.equal(got.latestType, 'rejected');
  assert.deepEqual(got.feedback.slice(0, 2), ['Strong screen. Next round Friday.', 'Went with an internal candidate.']);
});

test('calibrate: trailing spaces, tabs or a CR after the feedback label still find the quote', () => {
  const journal = (pad) => `## Entry: 2026-01-09\n- **Outcome Type**: rejected${pad}\n- **Verbatim Feedback**:${pad}\n> too junior${pad}\n- **Notes**: n${pad}\n`;
  const want = parseOutcomeJournal(journal(''));
  assert.deepEqual(want.feedback, ['too junior']);
  for (const pad of ['  ', '\t']) {
    assert.deepEqual(parseOutcomeJournal(journal(pad)), want);
    assert.deepEqual(parseOutcomeJournal(crlf(journal(pad))), want);
  }
});

test('upskill: lone CR endings read like LF, and non-string input does not throw', () => {
  assert.equal(parseReportGaps(GAP_REPORT.replace(/\n/g, '\r')).gapText, 'Kubernetes operators\nTerraform');
  assert.equal(parseReportGaps(undefined).gapText, '');
});
