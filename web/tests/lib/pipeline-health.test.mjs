// The pipeline health line must tell a quiet page from a broken scan. These
// pin how the three ledgers are read and which words each state gets.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseScanRuns,
  lastScanRun,
  widerRecentScan,
  latestPortalHealth,
  summarizePortals,
  portalStatusInfo,
  parseBatchState,
  scoreState,
  inboxScoreStates,
  agoText,
  scanIsStale,
  healthLine,
  mergeBatchStates,
  rowScoreState,
  browserAttemptStands,
  scoringFact,
  countsWithBrowser,
  browserEvaluations,
  healthWithBrowser,
  scoresMayChange,
  readBatchStates,
  readLedger,
  readRunner,
  refreshWhileVisible,
  runnerAlive,
  STALE_SCAN_HOURS,
} from '../../src/lib/pipeline-health.mjs';

const RUNS = [
  'timestamp\tstatus\tcompanies\tboards\tfound\tfiltered_title\tdupes\tnew_added\terrors\tfiltered_visa',
  '2026-11-16T04:30:00.000Z\tcompleted\t153\t0\t33819\t32457\t109\t10\t0\t0',
  '2026-11-17T04:31:00.000Z\tcompleted\t161\t0\t29574\t28707\t38\t2\t3\t0',
  'not-a-date\tcompleted\t9\t0\t1\t1\t0\t1\t0\t0',
].join('\n');

test('scan runs are read by header name, so added columns do not shift the counts', () => {
  const runs = parseScanRuns(RUNS);
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[1], { timestamp: '2026-11-17T04:31:00.000Z', status: 'completed', companies: 161, boards: 0, found: 29574, newAdded: 2, errors: 3 });
});

test('a CRLF ledger and a missing ledger both parse', () => {
  assert.equal(parseScanRuns(RUNS.replace(/\n/g, '\r\n')).length, 2);
  assert.deepEqual(parseScanRuns(null), []);
  assert.deepEqual(parseScanRuns('timestamp\tstatus\n'), []);
  assert.deepEqual(parseScanRuns('status\tcompanies\ncompleted\t4\n'), []);
});

test('the last scan is the newest timestamp, not the last line', () => {
  const runs = parseScanRuns(RUNS);
  assert.equal(lastScanRun([runs[1], runs[0]]).timestamp, '2026-11-17T04:31:00.000Z');
  assert.equal(lastScanRun([]), null);
});

test('a narrow latest run also names the widest run of the week', () => {
  const runs = parseScanRuns(RUNS);
  assert.equal(widerRecentScan(runs), null);
  const narrow = [...runs, { timestamp: '2026-11-17T05:31:00.000Z', status: 'completed', companies: 1, found: 0, newAdded: 0, errors: 0 }];
  assert.equal(widerRecentScan(narrow).companies, 161);
  const old = [{ ...runs[1], timestamp: '2026-11-01T04:31:00.000Z' }, narrow[2]];
  assert.equal(widerRecentScan(old), null);
  const facts = healthLine({
    lastScan: narrow[2],
    widerScan: widerRecentScan(narrow),
    portals: null,
    scoring: { counts: { unscored: 0, scoring: 0, paused: 0, held: 0, failed: 0, skipped: 0 } },
  }, Date.parse('2026-11-17T06:31:00.000Z'));
  assert.equal(facts[0].text, 'Last scan 1 h ago: 1 company checked, 0 new roles. Largest scan this week: 161 companies, 2 new roles, 2 h ago');
});

const HEALTH = [
  'timestamp\tcompany\tstatus',
  '2026-11-16T04:30:00.000Z\tAcme Health\tunverified_zero',
  '2026-11-16T04:30:00.000Z\tBeta Corp\treachable',
  '2026-11-17T04:31:00.000Z\tAcme Health\treachable',
  '2026-11-17T04:31:00.000Z\tBeta Corp\tauth',
  '2026-11-17T04:31:00.000Z\tCedar Labs\tpartial',
  '2026-11-17T04:31:00.000Z\tDelta Inc\tempty',
  '2026-11-17T04:31:00.000Z\tZeta Pay\tunverified_zero',
  '2026-11-17T04:31:00.000Z\tNewVendor\tteapot',
  '2026-09-01T04:31:00.000Z\tRemoved Co\tnetwork',
].join('\n');

test('each company keeps only its latest portal result', () => {
  const latest = latestPortalHealth(HEALTH);
  assert.equal(latest.get('Acme Health').status, 'reachable');
  assert.equal(latest.get('Beta Corp').status, 'auth');
  assert.equal(latest.has('timestamp'), false);
});

test('portal counts group statuses the way scan.mjs does', () => {
  const summary = summarizePortals(latestPortalHealth(HEALTH));
  // Removed Co was last checked months before the newest row: not current.
  assert.equal(summary.checked, 6);
  assert.equal(summary.ok, 2); // reachable + empty: a live board with 0 jobs answered
  assert.equal(summary.partial, 1);
  assert.equal(summary.unverified, 1);
  assert.equal(summary.failing, 2); // auth + a status this table does not know
  assert.equal(summary.asOf, '2026-11-17T04:31:00.000Z');
  assert.deepEqual(summary.problems.map((p) => p.company), ['Beta Corp', 'NewVendor', 'Zeta Pay']);
});

test('an unknown portal status is a failure, never healthy', () => {
  assert.equal(portalStatusInfo('teapot').group, 'failing');
  assert.equal(portalStatusInfo('').group, 'failing');
  assert.equal(portalStatusInfo('empty').group, 'ok');
  assert.equal(portalStatusInfo('unverified_zero').group, 'unverified');
});

test('portal counts can be limited to the watched companies', () => {
  const summary = summarizePortals(latestPortalHealth(HEALTH), { names: ['Beta Corp', 'Delta Inc', 'Never Scanned'] });
  assert.equal(summary.checked, 2);
  assert.equal(summary.failing, 1);
  assert.deepEqual(summarizePortals(new Map()), { checked: 0, ok: 0, partial: 0, unverified: 0, failing: 0, asOf: null, problems: [] });
});

const BATCH = [
  'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
  '1\thttps://a.example/1\tcompleted\t2026-11-17T01:00:00Z\t2026-11-17T01:04:00Z\t013\t2.8\t-\t0',
  '2\thttps://a.example/2\tfailed\t2026-11-17T01:05:00Z\t2026-11-17T01:06:00Z\t-\t-\tworker exited 1\t2',
  '3\thttps://a.example/3\tprocessing\t2026-11-17T01:07:00Z\t-\t014\t-\t-\t0',
  '4\thttps://a.example/4\tpaused_rate_limit\t2026-11-17T01:08:00Z\t-\t-\t-\tusage limit\t1',
  '5\thttps://a.example/5\tskipped\t2026-11-17T01:09:00Z\t2026-11-17T01:09:01Z\t-\t-\tdealbreaker: "Non-US roles: DQ"\t0',
  '6\thttps://a.example/2\tfailed\t2026-11-17T02:05:00Z\t2026-11-17T02:06:00Z\t-\t-\tworker exited 2\t3',
].join('\n');

test('batch state is keyed by URL and the last row for a URL wins', () => {
  const batch = parseBatchState(BATCH);
  assert.equal(batch.size, 5);
  assert.deepEqual(batch.get('https://a.example/2'), { status: 'failed', error: 'worker exited 2', startedAt: '2026-11-17T02:05:00Z', completedAt: '2026-11-17T02:06:00Z', retries: 3 });
  assert.equal(batch.get('https://a.example/3').completedAt, '');
  assert.equal(parseBatchState('').size, 0);
});

test('unscored, scoring, paused, failed and closed are five different states', () => {
  const batch = parseBatchState(BATCH);
  assert.equal(scoreState(undefined).state, 'unscored');
  assert.equal(scoreState(batch.get('https://a.example/1')).state, 'unscored');
  assert.equal(scoreState(batch.get('https://a.example/3')).state, 'scoring');
  assert.equal(scoreState(batch.get('https://a.example/4')).state, 'paused');
  assert.deepEqual(scoreState(batch.get('https://a.example/2')), { state: 'failed', detail: 'worker exited 2', startedAt: '2026-11-17T02:05:00Z' });
  assert.equal(scoreState(batch.get('https://a.example/5')).detail, 'dealbreaker: "Non-US roles: DQ"');
});

test('a held evaluation is a hold, not an unscored posting', () => {
  const batch = parseBatchState([
    'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
    '1\thttps://a.example/7\tneeds_confirmation\t2026-11-17T01:10:00Z\t2026-11-17T01:11:00Z\t-\t-\tWhich agency did this posting come through?\t0',
  ].join('\n'));
  assert.deepEqual(scoreState(batch.get('https://a.example/7')), { state: 'held', detail: 'Which agency did this posting come through?', startedAt: '2026-11-17T01:10:00Z' });
  const { counts, byUrl } = inboxScoreStates(['https://a.example/7'], batch);
  assert.deepEqual(counts, { ...zero, held: 1 });
  assert.equal(byUrl['https://a.example/7'].state, 'held');
  const facts = healthLine({ lastScan: null, portals: null, scoring: { counts } }, NOW);
  assert.equal(facts[2].text, '1 held for review');
});

test('inbox score states count every pending URL once', () => {
  const batch = parseBatchState(BATCH);
  const urls = ['https://a.example/2', 'https://a.example/3', 'https://a.example/4', 'https://a.example/5', 'https://never.example/9'];
  const { counts, byUrl } = inboxScoreStates(urls, batch);
  assert.deepEqual(counts, { ...zero, unscored: 1, scoring: 1, paused: 1, failed: 1, skipped: 1 });
  assert.equal(byUrl['https://never.example/9'], undefined);
  assert.equal(byUrl['https://a.example/2'].state, 'failed');
});

// A state file that lost its header row keeps the runner's fixed column order.
// Reading it that way keeps a skip's status and reason instead of "not scored yet".
const HEADERLESS = [
  '22\thttps://a.example/22\tskipped\t2026-12-02T12:19:58Z\t2026-12-02T12:20:46Z\t005\t-\tdealbreaker: "compensation.minimum $55k"\t0',
  '29\thttps://a.example/29\tskipped\t2026-12-02T12:23:49Z\t2026-12-02T12:24:17Z\t012\t-\tdealbreaker: "exclude roles with more than 25% travel"\t0',
  '30\thttps://a.example/30\tprocessing\t2026-12-02T12:24:19Z\t-\t013\t-\t-\t0',
].join('\n');

test('a batch state file without its header row still reports each skip and its reason', () => {
  const batch = parseBatchState(HEADERLESS);
  assert.equal(batch.size, 3);
  const { counts, byUrl } = inboxScoreStates(['https://a.example/22', 'https://a.example/29', 'https://a.example/30'], batch);
  assert.deepEqual(counts, { unscored: 0, scoring: 1, unconfirmed: 0, paused: 0, held: 0, failed: 0, skipped: 2, belowMinimum: 0, unrecorded: 0 });
  assert.equal(byUrl['https://a.example/22'].detail, 'dealbreaker: "compensation.minimum $55k"');
  assert.equal(byUrl['https://a.example/29'].detail, 'dealbreaker: "exclude roles with more than 25% travel"');
});

const NOW = Date.parse('2026-11-17T06:31:00.000Z');

test('agoText uses the largest whole unit and prints nothing for the future', () => {
  assert.equal(agoText('2026-11-17T06:30:40.000Z', NOW), 'just now');
  assert.equal(agoText('2026-11-17T06:01:00.000Z', NOW), '30 min ago');
  assert.equal(agoText('2026-11-17T04:31:00.000Z', NOW), '2 h ago');
  assert.equal(agoText('2026-11-14T06:31:00.000Z', NOW), '3 days ago');
  assert.equal(agoText('2026-11-18T06:31:00.000Z', NOW), '');
  assert.equal(agoText('nope', NOW), '');
});

test('a scan older than the stale limit is stale', () => {
  assert.equal(scanIsStale('2026-11-17T04:31:00.000Z', NOW), false);
  assert.equal(scanIsStale(new Date(NOW - (STALE_SCAN_HOURS + 1) * 3_600_000).toISOString(), NOW), true);
  assert.equal(scanIsStale(null, NOW), false);
});

const zero = { unscored: 0, scoring: 0, unconfirmed: 0, paused: 0, held: 0, failed: 0, skipped: 0, belowMinimum: 0, unrecorded: 0 };

test('the health line names the scan, the portals and the scoring backlog', () => {
  const facts = healthLine({
    lastScan: { timestamp: '2026-11-17T04:31:00.000Z', companies: 161, newAdded: 2, errors: 0 },
    portals: { checked: 161, failing: 4, unverified: 3, partial: 0 },
    scoring: { counts: { ...zero, unscored: 12, failed: 1 } },
  }, NOW);
  assert.deepEqual(facts.map((f) => [f.key, f.tone]), [['scan', 'ok'], ['portals', 'bad'], ['scoring', 'bad']]);
  assert.equal(facts[0].text, 'Last scan 2 h ago: 161 companies checked, 2 new roles');
  assert.equal(facts[1].text, '4 of 161 portals failing, 3 returned 0 jobs, not confirmed');
  assert.equal(facts[2].text, '12 roles not scored yet, 1 scoring failed');
});

test('a quiet pipeline says it is healthy in words, and singulars read right', () => {
  const facts = healthLine({
    lastScan: { timestamp: '2026-11-17T04:31:00.000Z', companies: 1, newAdded: 1, errors: 1 },
    portals: { checked: 1, failing: 0, unverified: 0, partial: 0 },
    scoring: { counts: zero },
  }, NOW);
  assert.equal(facts[0].text, 'Last scan 2 h ago: 1 company checked, 1 new role, 1 error');
  assert.equal(facts[0].tone, 'warn');
  assert.equal(facts[1].text, 'All 1 portal answered');
  assert.equal(facts[2].text, 'Every found role is scored');
});

test('an unconfirmed portal is not counted as answered', () => {
  const facts = healthLine({
    lastScan: null,
    portals: { checked: 3, failing: 0, unverified: 1, partial: 1 },
    scoring: { counts: zero },
  }, NOW);
  assert.equal(facts[1].text, '2 of 3 portals answered, 1 returned 0 jobs, not confirmed, 1 read only partly');
  assert.equal(facts[1].tone, 'warn');
});

test('no scan, no portal ledger and a stale scan are never shown as healthy', () => {
  const none = healthLine({ lastScan: null, portals: null, scoring: { counts: zero } }, NOW);
  assert.equal(none[0].text, 'No scan recorded yet');
  assert.equal(none[0].tone, 'warn');
  assert.equal(none[1].tone, 'idle');
  const stale = healthLine({
    lastScan: { timestamp: '2026-11-13T04:31:00.000Z', companies: 161, newAdded: 0, errors: 0 },
    portals: null,
    scoring: { counts: zero },
  }, NOW);
  assert.equal(stale[0].tone, 'warn');
  assert.equal(stale[0].text, 'Last scan 4 days ago. No scan has run since');
});

const HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
const row = (id, url, status, startedAt) => `${id}\t${url}\t${status}\t${startedAt}\t-\t-\t-\t-\t0`;

test('a browser evaluation that stopped at a gate reads as held, not unscored', () => {
  assert.equal(rowScoreState({ running: false, needsReview: true }, undefined).state, 'held');
  assert.equal(rowScoreState({ running: true, needsReview: false }, { state: 'failed' }).state, 'scoring');
  assert.equal(rowScoreState(undefined, { state: 'failed' }).state, 'failed');
  assert.equal(rowScoreState({ running: false, needsReview: false }, undefined).state, 'unscored');
});

test('a scan ledger row cut off part way is not the latest run', () => {
  const runs = parseScanRuns(`${RUNS}\n2026-11-18T04:31:00.000Z\tcompleted`);
  assert.equal(lastScanRun(runs).timestamp, '2026-11-17T04:31:00.000Z');
});

test('a failed scan is reported as failed, and never as the widest run', () => {
  const failed = { timestamp: '2026-11-17T05:31:00.000Z', status: 'failed', companies: 200, newAdded: 0, errors: 0 };
  const facts = healthLine({ lastScan: failed, portals: null, scoring: { counts: zero } }, NOW);
  assert.equal(facts[0].tone, 'bad');
  assert.equal(facts[0].text, 'Last scan 1 h ago failed before it finished');
  const narrow = { timestamp: '2026-11-17T06:00:00.000Z', status: 'completed', companies: 1, newAdded: 0, errors: 0 };
  assert.equal(widerRecentScan([failed, narrow]), null);
});

test('a watched board keeps its last result however old it is', () => {
  const summary = summarizePortals(latestPortalHealth(HEALTH), { names: ['Removed Co', 'Delta Inc'] });
  assert.equal(summary.checked, 2);
  assert.equal(summary.failing, 1);
});

test('an unreadable portals.yml is said on the portals fact', () => {
  const portals = { checked: 2, failing: 0, unverified: 0, partial: 0 };
  const [, fact] = healthLine({ lastScan: null, portals, portalsError: true, scoring: { counts: zero } }, NOW);
  assert.equal(fact.tone, 'warn');
  assert.equal(fact.text, 'All 2 portals answered, portals.yml could not be read, so removed boards may be counted');
});

test('a status named like an object property is still a failure', () => {
  assert.equal(portalStatusInfo('constructor').group, 'failing');
  assert.equal(portalStatusInfo('__proto__').group, 'failing');
});

test('the newest attempt for a URL wins whatever its place in the file', () => {
  const batch = parseBatchState([
    HEADER,
    row(1, 'https://a.example/8', 'processing', '2026-11-17T03:00:00Z'),
    row(2, 'https://a.example/8', 'failed', '2026-11-17T01:00:00Z'),
  ].join('\n'));
  assert.equal(batch.get('https://a.example/8').status, 'processing');
});

test('the inbox spelling of a URL finds the row the batch input normalized', () => {
  const batch = parseBatchState([HEADER, row(1, 'https://jobs.example.com/acme/1', 'failed', '2026-11-17T01:00:00Z')].join('\n'));
  const spelled = 'https://JOBS.example.com:443/acme/1';
  const { counts, byUrl } = inboxScoreStates([spelled], batch);
  assert.equal(counts.failed, 1);
  assert.equal(byUrl[spelled].state, 'failed');
});

test('batch state from the data root and the checkout is read together', () => {
  const data = parseBatchState([HEADER, row(1, 'https://a.example/1', 'failed', '2026-11-17T01:00:00Z'), row(2, 'https://a.example/2', 'failed', '2026-11-17T01:00:00Z')].join('\n'));
  const checkout = parseBatchState([HEADER, row(1, 'https://a.example/1', 'processing', '2026-11-17T02:00:00Z')].join('\n'));
  const merged = mergeBatchStates(data, null, checkout);
  assert.equal(merged.get('https://a.example/1').status, 'processing');
  assert.equal(merged.get('https://a.example/2').status, 'failed');
});

test('a processing row with no runner alive is not reported as scoring', () => {
  const batch = parseBatchState([HEADER, row(1, 'https://a.example/3', 'processing', '2026-11-17T01:00:00Z')].join('\n'));
  assert.equal(inboxScoreStates(['https://a.example/3'], batch, { runnerActive: false }).counts.unconfirmed, 1);
  assert.equal(inboxScoreStates(['https://a.example/3'], batch, { runnerActive: true }).counts.scoring, 1);
});

test('a PID file left by a killed runner is not a live runner', () => {
  const dead = () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); };
  const denied = () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); };
  assert.equal(runnerAlive('123\n', () => true), true);
  assert.equal(runnerAlive('123', dead), false);
  assert.equal(runnerAlive('123', denied), true);
  assert.equal(runnerAlive('', () => true), false);
  assert.equal(runnerAlive('-1', () => true), false);
});

test('a batch attempt newer than the browser hold wins', () => {
  const batch = { state: 'failed', startedAt: '2026-12-02T00:00:00Z' };
  const older = { needsReview: true, startedAt: Date.parse('2026-12-01T00:00:00Z') };
  const newer = { needsReview: true, startedAt: Date.parse('2026-12-03T00:00:00Z') };
  assert.equal(rowScoreState(older, batch).state, 'failed');
  assert.equal(rowScoreState(newer, batch).state, 'held');
  assert.equal(rowScoreState(older, null).state, 'held');
});

test('an unreadable state file is flagged and no other file stands in for it', () => {
  const read = (file) => {
    if (file === 'bad') throw Object.assign(new Error('denied'), { code: 'EACCES' });
    return new Map([['u', { startedAt: '2026-12-01T00:00:00Z' }]]);
  };
  const out = readBatchStates(['good', 'bad'], read);
  assert.equal(out.broken, true);
  assert.equal(out.batch.size, 0);
  assert.equal(readBatchStates(['good'], read).batch.size, 1);
  assert.match(healthLine({ batchError: true, lastScan: null, portals: null, scoring: { counts: { unscored: 0, scoring: 0, paused: 0, unconfirmed: 0, held: 0, failed: 0, skipped: 0 } } }, Date.now())[2].text, /batch-state\.tsv could not be read/);
});

test('an unreadable scan or portal ledger is named on its own fact', () => {
  const denied = () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
  assert.deepEqual(readLedger(denied), { value: null, broken: true });
  assert.deepEqual(readLedger(() => null), { value: null, broken: false });
  const facts = healthLine({ scanError: true, portalLedgerError: true, lastScan: null, portals: null, scoring: { counts: zero } }, NOW);
  assert.deepEqual(facts.map((f) => f.tone), ['warn', 'warn', 'ok']);
  assert.match(facts[0].text, /scan-runs\.tsv could not be read/);
  assert.match(facts[1].text, /portal-health\.tsv could not be read/);
});

test('an unreadable PID file is told apart from a missing one', () => {
  const fail = (code) => () => { throw Object.assign(new Error(code), { code }); };
  assert.deepEqual(readRunner(fail('ENOENT')), { active: false, broken: false });
  assert.deepEqual(readRunner(fail('EACCES')), { active: false, broken: true });
  assert.deepEqual(readRunner(() => '123', () => true), { active: true, broken: false });
  const text = (runnerError) => healthLine({ runnerError, lastScan: null, portals: null, scoring: { counts: { ...zero, unconfirmed: 1 } } }, NOW)[2].text;
  assert.equal(text(false), '1 may have stopped scoring');
  assert.equal(text(true), '1 may have stopped scoring (batch-runner.pid could not be read)');
});

test('a hold in the browser never shows the question of an older batch hold', () => {
  const batch = { state: 'held', detail: 'Which agency?', startedAt: '2026-12-02T00:00:00Z' };
  const at = (iso) => ({ needsReview: true, startedAt: Date.parse(iso) });
  assert.deepEqual(rowScoreState(at('2026-12-03T00:00:00Z'), batch), { state: 'held', detail: '' });
  assert.deepEqual(rowScoreState(at('2026-12-01T00:00:00Z'), batch), { state: 'held', detail: 'Which agency?' });
});

test('a completed batch attempt newer than the browser hold ends the hold', () => {
  const url = 'https://a.example/1';
  const { counts, byUrl } = inboxScoreStates([url], parseBatchState([HEADER, row(1, url, 'completed', '2026-12-02T00:00:00Z')].join('\n')));
  assert.equal(counts.unscored, 1);
  assert.equal(rowScoreState({ needsReview: true, startedAt: Date.parse('2026-12-01T00:00:00Z') }, byUrl[url]).state, 'unscored');
  assert.equal(rowScoreState({ needsReview: true, startedAt: Date.parse('2026-12-03T00:00:00Z') }, byUrl[url]).state, 'held');
});

test('a newer batch attempt frees the row for scoring, not only its chip', () => {
  const held = { needsReview: true, startedAt: Date.parse('2026-12-02T00:00:00Z') };
  const at = (startedAt) => ({ state: 'failed', startedAt });
  assert.equal(browserAttemptStands(held.startedAt, at('2026-12-03T00:00:00Z')), false);
  assert.equal(browserAttemptStands(held.startedAt, at('2026-12-01T00:00:00Z')), true);
  assert.equal(browserAttemptStands(held.startedAt, undefined), true);
  const triage = readFileSync(new URL('../../src/components/inbox/inbox-triage.tsx', import.meta.url), 'utf8');
  // The row's URL is normalized and the scoring states keep the inbox spelling.
  assert.match(triage, /batchStates = new PostingUrlMap\(Object\.entries\(scoreStates\)\)/);
  assert.ok(triage.includes('!browserAttemptStands(j.startedAt, batchStates.get(url))'), 'the row and its actions ignore stale browser attempts');
});

test('the inbox re-reads scoring state on a timer and on return, only while visible', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  let reads = 0;
  const stop = refreshWhileVisible(doc, () => { reads += 1; }, 1000);
  t.mock.timers.tick(1000);
  assert.equal(reads, 1);
  doc.visibilityState = 'hidden';
  t.mock.timers.tick(5000);
  assert.equal(reads, 1);
  doc.visibilityState = 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(reads, 2);
  stop();
  t.mock.timers.tick(5000);
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(reads, 2);
});

test('the inbox is re-read while a row can still change on disk', () => {
  for (const state of ['scoring', 'paused', 'unconfirmed', 'unknown']) assert.equal(scoresMayChange({ u: { state } }), true, state);
  for (const state of ['held', 'failed', 'skipped', 'unscored']) assert.equal(scoresMayChange({ u: { state } }), false, state);
  assert.equal(scoresMayChange({}), false);
  // The runner removes the posting in its last step, after the final row is finished.
  const now = Date.parse('2026-11-20T12:00:00Z');
  for (const state of ['unscored', 'skipped', 'belowMinimum', 'unrecorded']) {
    assert.equal(scoresMayChange({ u: { state, startedAt: '2026-11-20T11:30:00Z' } }, now), true, state);
    assert.equal(scoresMayChange({ u: { state, startedAt: '2026-11-20T08:00:00Z' } }, now), false, state);
  }
});

test('an unreadable batch state marks every pending row unknown, not unscored', () => {
  const urls = ['https://a.example/1', 'https://a.example/2'];
  const got = inboxScoreStates(urls, new Map(), { batchError: true });
  assert.deepEqual(urls.map((url) => got.byUrl[url]?.state), ['unknown', 'unknown']);
  assert.equal(rowScoreState(null, got.byUrl[urls[0]]).state, 'unknown');
  // A browser evaluation is still known.
  assert.equal(rowScoreState({ running: true }, got.byUrl[urls[0]]).state, 'scoring');
});

test('the latest browser evaluation per URL stands for that row', () => {
  const jobs = [
    { kind: 'evaluate', input: 'u', status: 'gated', startedAt: 1 },
    { kind: 'evaluate', input: 'u', status: 'running', startedAt: 2 },
    { kind: 'pdf', input: 'u', status: 'running', startedAt: 3 },
    { kind: 'evaluate', input: 'v', status: 'gated', startedAt: 1 },
  ];
  assert.deepEqual([...browserEvaluations(jobs)], [
    ['u', { running: true, needsReview: false, startedAt: 2, score: null, reportN: null, question: '' }],
    ['v', { running: false, needsReview: true, startedAt: 1, score: null, reportN: null, question: '' }],
  ]);
});

test('the scoring summary counts what the rows show while a browser evaluation runs or waits', () => {
  const urls = ['https://a.example/1', 'https://a.example/2', 'https://a.example/3'];
  const { counts, byUrl } = inboxScoreStates(urls, parseBatchState(''));
  const browser = new Map([
    [urls[0], { running: true, needsReview: false, startedAt: 5 }],
    [urls[1], { running: false, needsReview: true, startedAt: 5 }],
    ['https://a.example/not-pending', { running: true, needsReview: false, startedAt: 5 }],
  ]);
  const adjusted = countsWithBrowser(counts, byUrl, urls, browser);
  assert.equal(adjusted.unscored, 1);
  assert.equal(adjusted.scoring, 1);
  assert.equal(adjusted.held, 1);
  assert.equal(counts.unscored, 3, 'the server counts are not changed in place');
  assert.equal(scoringFact({ scoring: { counts: adjusted } }).text, '1 role not scored yet, 1 scoring now, 1 held for review');
  assert.equal(scoringFact({ scoring: { counts: adjusted }, batchError: true }).text, 'batch/batch-state.tsv could not be read, so scoring state is unknown');
});

test('a finished browser evaluation leaves the waiting counts, and a browser hold shows its own question', () => {
  const urls = ['https://a.example/scored', 'https://a.example/report', 'https://a.example/held'];
  const counts = { unscored: 2, scoring: 0, failed: 0, held: 1, skipped: 0, paused: 0, unconfirmed: 0 };
  const byUrl = { [urls[2]]: { state: 'held', detail: 'batch question?', startedAt: '2026-01-01T00:00:00Z' } };
  const browser = browserEvaluations([
    { kind: 'evaluate', input: urls[0], status: 'done', startedAt: 5, result: { score: 4.2 } },
    { kind: 'evaluate', input: urls[1], status: 'done', startedAt: 5, reportN: 7 },
    { kind: 'evaluate', input: urls[2], status: 'gated', startedAt: Date.parse('2026-01-02T00:00:00Z'), gate: { reason: 'needs_confirmation', message: 'Is the Berlin office an option?', confirmationRequired: true } },
  ]);
  const adjusted = countsWithBrowser(counts, byUrl, urls, browser);
  assert.deepEqual([adjusted.unscored, adjusted.held], [0, 1]);
  assert.deepEqual(rowScoreState(browser.get(urls[2]), byUrl[urls[2]]), { state: 'held', detail: 'Is the Berlin office an option?' });
});

test('a browser evaluation is found under any spelling of its posting URL', () => {
  const pending = 'https://jobs.lever.co/acme/123';
  const browser = browserEvaluations([
    { kind: 'evaluate', input: 'https://JOBS.LEVER.CO:443/acme/123', status: 'running', startedAt: 5 },
  ]);
  assert.equal(browser.get(pending)?.running, true);
  const { counts, byUrl } = inboxScoreStates([pending], parseBatchState(''));
  const adjusted = countsWithBrowser(counts, byUrl, [pending], browser);
  assert.deepEqual([adjusted.unscored, adjusted.scoring], [0, 1]);
});

test('a long evaluation that just finished keeps the inbox reading', () => {
  const now = Date.parse('2026-11-20T12:00:00Z');
  for (const status of ['completed', 'skipped']) {
    const row = { status, error: '', startedAt: '2026-11-20T09:00:00Z', completedAt: '2026-11-20T11:50:00Z' };
    assert.equal(scoresMayChange({ u: scoreState(row) }, now), true, status);
  }
});

test('a score state that changes during polling is announced', () => {
  const row = readFileSync(new URL('../../src/components/inbox/triage-row.tsx', import.meta.url), 'utf8');
  // The region outlives `evaluated`: one mounted with its message may not be read out.
  assert.match(row, /<span role="status" className="contents">\s*\{!evaluated && <ScoreStateChip /);
  assert.doesNotMatch(row, /!evaluated && \(\s*<span role="status"/);
});

test('a failed browser evaluation reads as failed, with its reason, unless a newer batch attempt exists', () => {
  const at = Date.parse('2026-12-02T00:00:00Z');
  const job = { kind: 'evaluate', input: 'u', status: 'error', startedAt: at, steps: [{ kind: 'status', label: 'Starting…' }, { kind: 'status', label: 'CLI exited 2' }] };
  const browser = browserEvaluations([job]).get('u');
  assert.deepEqual(rowScoreState(browser, undefined), { state: 'failed', detail: 'CLI exited 2' });
  assert.deepEqual(rowScoreState(browser, { state: 'held', detail: 'q', startedAt: '2026-12-01T00:00:00Z' }), { state: 'failed', detail: 'CLI exited 2' });
  assert.deepEqual(rowScoreState(browser, { state: 'scoring', startedAt: '2026-12-03T00:00:00Z' }), { state: 'scoring', detail: '' });
  assert.equal(countsWithBrowser({ unscored: 1, failed: 0 }, {}, ['u'], new Map([['u', browser]])).failed, 1);
});

// scan.mjs appends today's wider rows under the header the ledger already has.
// Under the 14-column one, which lacks filtered_posting_age, every cell from
// that column on is read one name off.
test('a wider row under the 14-column header keeps its date and shows no figures', () => {
  const header = ['timestamp', 'status', 'companies', 'boards', 'found', 'filtered_title',
    'filtered_tier', 'filtered_location', 'filtered_salary', 'filtered_content',
    'filtered_cooldown', 'dupes', 'new_added', 'errors'].join('\t');
  const old = '2026-11-16T04:30:00.000Z\tcompleted\t150\t0\t900\t800\t0\t0\t0\t0\t0\t90\t10\t2';
  const wide = '2026-11-17T04:30:00.000Z\tcompleted\t153\t0\t900\t118\t0\t0\t0\t0\t0\t0\t777\t5\t0\t0';
  const runs = parseScanRuns([header, old, wide].join('\n'));

  assert.equal(runs[0].newAdded, 10);
  assert.equal(runs[0].errors, 2);
  assert.deepEqual(runs[1], { timestamp: '2026-11-17T04:30:00.000Z', status: 'completed', companies: null, boards: null, found: null, newAdded: null, errors: null });
  assert.equal(widerRecentScan(runs), null);

  const scoring = { counts: { unscored: 0, scoring: 0, paused: 0, held: 0, failed: 0, skipped: 0 } };
  const line = (run) => healthLine({ lastScan: run, widerScan: null, portals: null, scoring }, Date.parse('2026-11-17T06:30:00.000Z'))[0];
  assert.equal(line(runs[1]).text, 'Last scan 2 h ago, error count unavailable');
  assert.equal(line(runs[1]).tone, 'warn');
  assert.equal(line({ ...runs[1], status: 'failed' }).text, 'Last scan 2 h ago failed before it finished, error count unavailable');
});

test('a browser evaluation adjusts the scoring fact from the pending URLs alone, on any tab', () => {
  const url = 'https://example.org/a';
  const { counts, byUrl } = inboxScoreStates([url], new Map());
  const scoringHealth = { counts, pendingUrls: [url], batchError: false, runnerError: false };
  const health = [{ key: 'scan', tone: 'ok', text: 'scan', href: '/portals' }, scoringFact({ scoring: { counts } })];
  const browser = browserEvaluations([{ kind: 'evaluate', input: url, status: 'running', startedAt: 1 }]);
  const { facts: out, skippedCount } = healthWithBrowser(health, scoringHealth, byUrl, browser);
  assert.equal(skippedCount, 0);
  assert.equal(out[0], health[0]);
  assert.equal(out[1].text, '1 scoring now');
});

test('the header and health line agree when a batch skip supersedes a cached score', () => {
  const url = 'https://example.org';
  const row = { status: 'skipped', error: 'expired', startedAt: '2026-12-02T00:00:00Z' };
  const { counts, byUrl } = inboxScoreStates([url], new Map([[url + "/", row]]));
  const health = [scoringFact({ scoring: { counts } })];
  const job = { kind: 'evaluate', input: url + '/', status: 'done', result: { score: 8 } };
  const view = (startedAt) => healthWithBrowser(health, { counts, pendingUrls: [url] }, byUrl, browserEvaluations([{ ...job, startedAt }]));
  const stale = view(Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(stale.skippedCount, 1);
  assert.match(stale.facts[0].text, /1 closed without a score/);
  const fresh = view(Date.parse('2026-12-03T00:00:00Z'));
  assert.equal(fresh.skippedCount, 0);
  assert.doesNotMatch(fresh.facts[0].text, /closed without a score/);
});

test('a finished score with no tracker row keeps its reason and is not "not scored"', () => {
  const error = 'no valid tracker addition: file is missing';
  const row = { status: 'completed', error, startedAt: '2026-01-01T00:00:00Z' };
  assert.deepEqual(scoreState(row), { state: 'unrecorded', detail: error, startedAt: row.startedAt });
  assert.equal(scoreState({ ...row, error: '-' }).state, 'unscored');
  const url = 'https://example.org/a';
  const { counts, byUrl } = inboxScoreStates([url], new Map([[url, row]]));
  assert.equal(byUrl[url].state, 'unrecorded');
  assert.equal(scoringFact({ scoring: { counts } }).text, '1 scored but missing from the tracker');
});

test('the shared pipeline view refreshes scoring even when inbox triage is unmounted', () => {
  const view = readFileSync(new URL('../../src/components/pipeline-view.tsx', import.meta.url), 'utf8');
  assert.ok(view.includes('scoresMayChange(scoreStates)'));
  assert.ok(view.includes('refreshWhileVisible(document, () => router.refresh())'));
  const triage = readFileSync(new URL('../../src/components/inbox/inbox-triage.tsx', import.meta.url), 'utf8');
  assert.ok(!triage.includes('refreshWhileVisible('));
});

test('only a newer browser score clears a missing tracker warning', () => {
  const counts = { unrecorded: 1 };
  const byUrl = { u: { state: 'unrecorded', startedAt: '2026-12-02T00:00:00Z' } };
  for (const [day, remaining] of [['01', 1], ['03', 0]]) {
    const startedAt = Date.parse('2026-12-' + day + 'T00:00:00Z');
    const browser = browserEvaluations([{ kind: 'evaluate', input: 'u', status: 'done', startedAt, result: { score: 4 } }]);
    assert.equal(countsWithBrowser(counts, byUrl, ['u'], browser).unrecorded, remaining);
  }
});

test('a score below the minimum is not counted as closed without a score', () => {
  const batch = parseBatchState([
    'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
    '1\thttps://a.example/1\tskipped\t2026-11-17T01:00:00Z\t2026-11-17T01:00:01Z\t7\t2.1\tbelow-min-score\t0',
  ].join('\n'));
  const { counts, byUrl } = inboxScoreStates(['https://a.example/1'], batch);
  assert.equal(byUrl['https://a.example/1'].state, 'belowMinimum');
  assert.deepEqual(counts, { ...zero, belowMinimum: 1 });
  assert.equal(healthLine({ lastScan: null, portals: null, scoring: { counts } }, NOW)[2].text, '1 scored below your minimum');
});

test('a keyword scan reports its searches, not 0 companies', () => {
  const [run] = parseScanRuns([
    'timestamp\tstatus\tcompanies\tboards\tfound\tnew_added\terrors\tfiltered_posting_age',
    '2026-11-17T05:31:00.000Z\tcompleted\t0\t4\t30\t6\t0\t0',
  ].join('\n'));
  const facts = healthLine({ lastScan: run, portals: null, scoring: { counts: zero } }, NOW);
  assert.equal(facts[0].text, 'Last scan 1 h ago: 4 boards or searches checked, 6 new roles');
});

test('a board-only scan does not imply a keyword search', () => {
  const lastScan = { timestamp: '2026-11-17T05:31:00.000Z', status: 'completed', companies: 0, boards: 1, newAdded: 6, errors: 0 };
  const [fact] = healthLine({ lastScan, portals: null, scoring: { counts: zero } }, NOW);
  assert.equal(fact.text, 'Last scan 1 h ago: 1 board or search checked, 6 new roles');
});

test('batch starts retain milliseconds for browser holds in the same second', () => {
  const runner = readFileSync(new URL('../../../batch/batch-runner.sh', import.meta.url), 'utf8');
  const assignment = runner.match(/^  started_at=.+$/m)[0];
  assert.match(assignment, /toISOString/);
  const batch = parseBatchState([HEADER, row(1, 'u', 'completed', '2026-11-17T01:10:00.700Z')].join('\n'));
  const { byUrl } = inboxScoreStates(['u'], batch);
  const browser = { needsReview: true, startedAt: Date.parse('2026-11-17T01:10:00.400Z') };
  assert.equal(rowScoreState(browser, byUrl.u).state, 'unscored');
});
