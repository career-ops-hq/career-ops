// tests/liveness-requisition-scope.test.mjs — #9028: an open posting is not
// an open candidacy. check-liveness.mjs checks posting availability (is the
// posting still listed?), never application outcomes. A rejected candidate
// can still find the posting open, so a tracker sweep that printed
// `✅ active … (Rejected)` with nothing else read as a live candidacy.
//
// The Results line is now followed by a scope line, and a tracker row's
// status is labelled as a value recorded in the tracker, not a verified
// outcome. The verdict classes, the per-verdict line format,
// the Results line, the exit code, the recorded verdict logs and the tracker
// are all unchanged.
//
// All fixtures are fictional. ATS responses are mocked through a preload, so
// nothing touches the network and no browser is launched.
//
// Run: node --test tests/liveness-requisition-scope.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';
import { checkLivenessViaApi } from '../liveness-api.mjs';
import { livenessScopeLines, trackerTargetLabel } from '../liveness-core.mjs';
import { postingFactsIndex, postingFactsForUrl } from '../lib/posting-facts.mjs';
import { localToday } from '../lib/local-today.mjs';

// web/ is not shipped by the auto-updater, so a core-only install has no
// web/ tree: load it with import() and skip the web test there.
const HAS_WEB = existsSync(join(ROOT, 'web', 'src', 'lib', 'home', 'awaiting-age.mjs'));
const WEB = HAS_WEB ? {} : { skip: 'web/ not present (core-only install; web/ is excluded from the auto-updater by design)' };

const OPEN_ASHBY = '11111111-1111-4111-8111-111111111111';
const UNLISTED_ASHBY = '22222222-2222-4222-8222-222222222222';
const URL = {
  rejectedOpen: 'https://job-boards.greenhouse.io/vandelay/jobs/1001',
  appliedOpen: 'https://job-boards.greenhouse.io/initrode/jobs/1002',
  expired: 'https://job-boards.greenhouse.io/globex/jobs/404',
  uncertain: `https://jobs.ashbyhq.com/acme/${UNLISTED_ASHBY}`,
  noCandidacy: 'https://job-boards.greenhouse.io/hooli/jobs/1005',
  ashbyOpen: `https://jobs.ashbyhq.com/acme/${OPEN_ASHBY}`,
};

const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-11-01 | Vandelay Industries | Staff Engineer | 4.3/5 | Rejected | ✅ | [1](../reports/001-vandelay-2026-11-01.md) | rejection email 2026-12-10 |',
  '| 2 | 2026-11-02 | Initrode | Platform Engineer | 4.1/5 | Applied | ✅ | [2](../reports/002-initrode-2026-11-02.md) | |',
  '| 3 | 2026-11-03 | Globex | Backend Engineer | 4.0/5 | Evaluated | ❌ | [3](../reports/003-globex-2026-11-03.md) | |',
  '| 4 | 2026-11-04 | Acme Corp | Data Engineer | 4.2/5 | Applied | ✅ | [4](../reports/004-acme-2026-11-04.md) | |',
  '',
].join('\n');
const REPORTS = {
  '001-vandelay-2026-11-01.md': `**URL:** ${URL.rejectedOpen}\n`,
  '002-initrode-2026-11-02.md': `**URL:** ${URL.appliedOpen}\n`,
  '003-globex-2026-11-03.md': `**URL:** ${URL.expired}\n`,
  '004-acme-2026-11-04.md': `**URL:** ${URL.uncertain}\n`,
};

// Greenhouse: an id ending in 404 answers 404 (expired), any other id 200
// (active). Ashby: the board lists one job, so any other id is unlisted
// (uncertain). Anything else fails loudly instead of reaching the network.
const MOCK_FETCH = [
  'globalThis.fetch = async (url) => {',
  '  const u = String(url);',
  "  if (u.startsWith('https://boards-api.greenhouse.io/')) {",
  "    return u.endsWith('/404') ? new Response('not found', { status: 404 })",
  "      : new Response('{\"id\":1}', { status: 200, headers: { 'content-type': 'application/json' } });",
  '  }',
  "  if (u.startsWith('https://api.ashbyhq.com/')) {",
  `    return new Response(JSON.stringify({ jobs: [{ id: '${OPEN_ASHBY}', isListed: true }] }), { status: 200, headers: { 'content-type': 'application/json' } });`,
  '  }',
  "  throw new Error('unexpected fetch in test: ' + u);",
  '};',
].join('\n');

function fixtureRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-liveness-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'reports'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
  for (const [name, text] of Object.entries(REPORTS)) writeFileSync(join(root, 'reports', name), text);
  const preload = join(root, 'mock-fetch.mjs');
  writeFileSync(preload, MOCK_FETCH);
  return { root, preload, tracker: join(root, 'data', 'applications.md') };
}

// `inherited` stands in for variables a developer may have exported. The
// fixture paths are set after it: scan.mjs reads CAREER_OPS_SCAN_HISTORY
// before the data root, so an inherited value would point the recording runs
// at the developer's real scan history. CAREER_OPS_PORTALS is dropped for the
// same reason: the history write reads its scan_history.recheck_after_days.
function runChecker({ root, preload }, args, inherited = {}) {
  const env = { ...process.env, ...inherited, CAREER_OPS_ROOT: root, CAREER_OPS_SCAN_HISTORY: join(root, 'data', 'scan-history.tsv') };
  for (const key of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER', 'CAREER_OPS_LIVENESS_LOG', 'CAREER_OPS_PORTALS']) delete env[key];
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'check-liveness.mjs'), ...args], {
    cwd: root,
    encoding: 'utf-8',
    env,
    timeout: 60_000,
  });
  return { status: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

const SCOPE = livenessScopeLines()[0];
const TRACKER_SCOPE = livenessScopeLines({ fromTracker: true })[1];
const lineFor = (out, url) => out.split('\n').find((l) => l.endsWith(url)) ?? '';
const nextLine = (out, line) => {
  const lines = out.split('\n');
  return lines[lines.indexOf(line) + 1] ?? '';
};

// Phrases that would state a candidacy outcome the checker never read. The
// fixed scope lines are checked word for word instead: they say the candidacy
// was NOT evaluated, which a phrase match cannot tell from a claim.
const CANDIDACY_CLAIM = /\b(?:candidacy|application|candidate)\b[^\n]{0,40}\b(?:is|was|remains|still)\s+(?:active|open|alive|live|rejected|closed|dead|under consideration)\b/i;
const withoutScope = (out) => out.split('\n').filter((l) => !livenessScopeLines({ fromTracker: true }).includes(l)).join('\n');

test('the scope helpers state posting scope and draw no candidacy conclusion', () => {
  assert.deepEqual(livenessScopeLines(), [SCOPE]);
  assert.equal(livenessScopeLines({ fromTracker: true }).length, 2);
  // Open and closed alike: interviews can continue after a posting is pulled.
  assert.equal(SCOPE, 'Scope: posting availability only (is the posting still listed?); candidacy not evaluated. Whether a posting is open or closed says nothing about whether an application to it is still under consideration.');
  assert.equal(TRACKER_SCOPE, 'The (tracker: …) status is copied from the tracker; this check did not verify it or look up any application outcome.');
  assert.equal(
    trackerTargetLabel({ num: 7, company: 'Vandelay Industries', role: 'Staff Engineer', status: 'Rejected' }),
    '#7 Vandelay Industries · Staff Engineer (tracker: Rejected)',
  );
});

test('tracker sweep: verdicts beside recorded Rejected, Applied and Evaluated statuses', (t) => {
  const fx = fixtureRoot(t);
  const before = readFileSync(fx.tracker, 'utf-8');
  const { status, out, err } = runChecker(fx, ['--tracker', '--status=Evaluated,Applied,Rejected', '--no-record']);
  assert.equal(status, 1, `expired + uncertain still exit 1\n${out}\n${err}`);

  // Open posting, tracker records Rejected: the verdict stays `active`, and
  // the status is labelled as recorded data, not a liveness finding.
  assert.equal(lineFor(out, URL.rejectedOpen), `✅ active     (api) #1 Vandelay Industries · Staff Engineer (tracker: Rejected)  ${URL.rejectedOpen}`);
  // Open posting, tracker records Applied. The open posting does not show
  // that the candidacy is active; the checker reads no application outcome.
  assert.equal(lineFor(out, URL.appliedOpen), `✅ active     (api) #2 Initrode · Platform Engineer (tracker: Applied)  ${URL.appliedOpen}`);
  // Expired posting: classification and the reason line under it.
  const expiredLine = lineFor(out, URL.expired);
  assert.equal(expiredLine, `❌ expired    (api) #3 Globex · Backend Engineer (tracker: Evaluated)  ${URL.expired}`);
  assert.equal(nextLine(out, expiredLine), '           ATS API 404 — posting removed');
  // Uncertain liveness stays uncertain, with its reason.
  const uncertainLine = lineFor(out, URL.uncertain);
  assert.match(uncertainLine, /^⚠️ uncertain {2}\(api\) #4 Acme Corp · Data Engineer \(tracker: Applied\) {2}/);
  assert.match(nextLine(out, uncertainLine), /^ {11}Ashby posting not listed on the public board/);

  assert.match(out, /^Results: 2 active {2}1 expired {2}1 uncertain {2}\(4 via API, no browser\)$/m);
  const lines = out.split('\n');
  const results = lines.findIndex((l) => l.startsWith('Results: '));
  assert.equal(lines[results + 1], SCOPE, 'the scope line follows the Results line');
  assert.equal(lines[results + 2], TRACKER_SCOPE, 'a tracker run says the status is the tracker record');
  assert.doesNotMatch(withoutScope(out), CANDIDACY_CLAIM, 'no candidacy outcome is asserted');

  // A sweep without --discard-expired leaves the tracker byte for byte.
  assert.equal(readFileSync(fx.tracker, 'utf-8'), before);
});

test('URLs with no candidacy information: same verdict lines, plus the scope line', (t) => {
  const fx = fixtureRoot(t);
  const { status, out } = runChecker(fx, ['--no-record', URL.noCandidacy, URL.expired, URL.uncertain]);
  assert.equal(status, 1);
  // An open posting with no tracker row prints the line it always
  // printed: no label, no inferred status, no "(tracker: …)".
  assert.equal(lineFor(out, URL.noCandidacy), `✅ active     (api) ${URL.noCandidacy}`);
  assert.equal(lineFor(out, URL.expired), `❌ expired    (api) ${URL.expired}`);
  assert.equal(lineFor(out, URL.uncertain), `⚠️ uncertain  (api) ${URL.uncertain}`);
  assert.doesNotMatch(out, /tracker:/, 'a URL run names no tracker status');
  assert.match(out, /^Results: 1 active {2}1 expired {2}1 uncertain {2}\(3 via API, no browser\)$/m);
  assert.ok(out.trimEnd().endsWith(SCOPE), `the run ends with the scope line:\n${out}`);
  assert.doesNotMatch(withoutScope(out), CANDIDACY_CLAIM);
});

test('an all-active run still exits 0 and prints the scope line', (t) => {
  const fx = fixtureRoot(t);
  const { status, out } = runChecker(fx, ['--no-record', URL.noCandidacy]);
  assert.equal(status, 0, out);
  assert.ok(out.includes(`\n${SCOPE}\n`));
});

test('batch-runner contract: `^Results: ` and the reason under `❌ expired` still parse', (t) => {
  // batch/batch-runner.sh liveness_gate_check greps `^Results: `, then takes
  // the line after `^❌ expired` as the reason. The scope line must not land
  // between them.
  const fx = fixtureRoot(t);
  const { out } = runChecker(fx, ['--no-record', '--no-fallback', URL.expired]);
  assert.match(out, /^Results: /m);
  const lines = out.split('\n');
  const at = lines.findIndex((l) => l.startsWith('❌ expired'));
  assert.ok(at >= 0, out);
  assert.equal(lines[at + 1].trim(), 'ATS API 404 — posting removed');
});

test('machine-readable verdicts and the liveness log keep their shape', async (t) => {
  // The verdict object every consumer reads (batch gate, scan --verify,
  // confirm-at-employer) is still exactly {result, code, reason}.
  const previous = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).endsWith('/404')
    ? new Response('not found', { status: 404 })
    : new Response('{"id":1}', { status: 200, headers: { 'content-type': 'application/json' } }));
  try {
    const open = await checkLivenessViaApi(URL.rejectedOpen);
    const gone = await checkLivenessViaApi(URL.expired);
    assert.deepEqual(Object.keys(open).sort(), ['code', 'reason', 'result']);
    assert.deepEqual(open, { result: 'active', code: 'greenhouse_api_ok', reason: 'ATS API returns the posting (live)' });
    assert.deepEqual(gone, { result: 'expired', code: 'greenhouse_api_gone', reason: 'ATS API 404 — posting removed' });
  } finally {
    globalThis.fetch = previous;
  }

  // A recording run keys the log by posting URL, with no candidacy column. A
  // conclusive row has three columns; an uncertain one, kept only while the
  // posting has no conclusive answer, adds its code (#8824).
  const fx = fixtureRoot(t);
  const { out } = runChecker(fx, ['--tracker', '--status=Evaluated,Applied,Rejected']);
  const logPath = join(fx.root, 'data', 'liveness-checks.tsv');
  assert.ok(existsSync(logPath), out);
  const log = readFileSync(logPath, 'utf-8').trim().split('\n');
  assert.equal(log[0], 'url\tchecked_at\tresult\tcode');
  const rows = log.slice(1).map((l) => l.split('\t'));
  for (const row of rows) assert.equal(row.length, row[2] === 'uncertain' ? 4 : 3, row.join(' | '));
  assert.deepEqual(
    rows.map(([url, , result, code]) => [url, result, code ?? '']).sort(),
    [
      [URL.appliedOpen, 'active', ''],
      [URL.expired, 'expired', ''],
      [URL.rejectedOpen, 'active', ''],
      [URL.uncertain, 'uncertain', 'ashby_api_unlisted'],
    ].sort(),
  );
});

test('a recording run never touches an inherited CAREER_OPS_SCAN_HISTORY', (t) => {
  const fx = fixtureRoot(t);
  const header = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation';
  const row = (day) => `${URL.expired}\t${day}\tgreenhouse\tBackend Engineer\tGlobex\tadded\tRemote`;
  // Outside the fixture root, and it knows the expired posting, so a run
  // that read it would append a skipped_expired row to it.
  const outsideDir = mkdtempSync(join(tmpdir(), 'career-ops-liveness-scope-outside-'));
  t.after(() => rmSync(outsideDir, { recursive: true, force: true }));
  const outside = join(outsideDir, 'scan-history.tsv');
  const outsideText = `${header}\n${row('2026-09-01')}\n`;
  writeFileSync(outside, outsideText);
  const fixtureHistory = join(fx.root, 'data', 'scan-history.tsv');
  writeFileSync(fixtureHistory, `${header}\n${row('2026-09-02')}\n`);

  const { out } = runChecker(fx, ['--tracker', '--status=Evaluated,Applied,Rejected'], { CAREER_OPS_SCAN_HISTORY: outside });
  assert.equal(readFileSync(outside, 'utf-8'), outsideText, `the inherited history was written:\n${out}`);
  assert.match(readFileSync(fixtureHistory, 'utf-8'), /\tskipped_expired\t/, `the fixture history records the verdict:\n${out}`);
});

test('an inherited CAREER_OPS_PORTALS does not change what a recording run writes', (t) => {
  const fx = fixtureRoot(t);
  // The expired posting closed once and was relisted. With no portals.yml the
  // old skipped_expired row still pins it, so this run writes nothing. An
  // outside portals.yml with recheck_after_days: 0 would release that row and
  // add a second one.
  const fixtureHistory = join(fx.root, 'data', 'scan-history.tsv');
  const historyText = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\n'
    + `${URL.expired}\t2026-09-02\tgreenhouse\tBackend Engineer\tGlobex\tskipped_expired\tRemote\n`
    + `${URL.expired}\t2026-10-02\tgreenhouse\tBackend Engineer\tGlobex\tadded\tRemote\n`;
  writeFileSync(fixtureHistory, historyText);
  const outsideDir = mkdtempSync(join(tmpdir(), 'career-ops-liveness-scope-portals-'));
  t.after(() => rmSync(outsideDir, { recursive: true, force: true }));
  const outsidePortals = join(outsideDir, 'portals.yml');
  writeFileSync(outsidePortals, 'scan_history:\n  recheck_after_days: 0\n');

  const { out } = runChecker(fx, ['--tracker', '--status=Evaluated,Applied,Rejected'], { CAREER_OPS_PORTALS: outsidePortals });
  assert.equal(readFileSync(fixtureHistory, 'utf-8'), historyText, `the inherited portals.yml changed the history write:\n${out}`);
});

test('--discard-expired --apply moves only the Evaluated expired row', (t) => {
  const fx = fixtureRoot(t);
  const before = readFileSync(fx.tracker, 'utf-8').split('\n');
  const { out } = runChecker(fx, ['--tracker', '--status=Evaluated,Applied,Rejected', '--discard-expired', '--apply', '--no-record']);
  const after = readFileSync(fx.tracker, 'utf-8').split('\n');
  assert.equal(after.length, before.length, out);
  for (let i = 0; i < before.length; i++) {
    if (before[i].startsWith('| 3 |')) {
      assert.match(after[i], /\| Discarded \|/, out);
      assert.match(after[i], /posting closed \d{4}-\d{2}-\d{2}/);
    } else {
      // The row recorded as Rejected whose posting is open, and both rows
      // recorded as Applied, are never rewritten by a liveness verdict.
      assert.equal(after[i], before[i], `line ${i + 1} changed:\n${out}`);
    }
  }
});

test('the web reads the same evidence, and only for rows with no recorded application', WEB, async (t) => {
  const { awaitingAge, ageLabels } = await import('../web/src/lib/home/awaiting-age.mjs');
  const { rowHiddenReason } = await import('../web/src/lib/pipeline-freshness.mjs');
  // The web's Today and inbox cards read data/liveness-checks.tsv, the log
  // check-liveness writes. Same verdicts in, same classes out: active is open,
  // expired is closed, and uncertain reads as uncertain, not unchecked (#8824).
  const fx = fixtureRoot(t);
  runChecker(fx, ['--no-record', URL.noCandidacy]);
  runChecker(fx, ['--tracker', '--status=Evaluated,Applied,Rejected']);
  const index = postingFactsIndex('', readFileSync(join(fx.root, 'data', 'liveness-checks.tsv'), 'utf-8'));
  const today = localToday();
  const state = (url) => awaitingAge(postingFactsForUrl(index, url), today).open.state;
  assert.equal(state(URL.rejectedOpen), 'open');
  assert.equal(state(URL.expired), 'closed');
  assert.equal(state(URL.uncertain), 'uncertain');
  assert.equal(state(URL.noCandidacy), 'unchecked', 'a --no-record run leaves no trace');
  assert.match(ageLabels(awaitingAge(postingFactsForUrl(index, URL.rejectedOpen), today)).open, /^Open, checked /);

  // A closed posting hides an undecided row, never one whose tracker status
  // records an application (Applied, Rejected, Interview), whatever the
  // posting says.
  const closed = { open: { state: 'closed' } };
  assert.equal(rowHiddenReason({ status: 'Evaluated', notes: '' }, closed), 'closed');
  for (const status of ['Applied', 'Rejected', 'Interview']) {
    assert.equal(rowHiddenReason({ status, notes: '' }, closed), null, status);
    assert.equal(rowHiddenReason({ status, notes: '' }, { open: { state: 'open' } }), null, status);
  }
});
