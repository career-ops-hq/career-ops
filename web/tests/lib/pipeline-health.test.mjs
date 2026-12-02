// The pipeline health line must tell a quiet page from a broken scan. These
// pin how the three ledgers are read and which words each state gets.

import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.deepEqual(runs[1], { timestamp: '2026-11-17T04:31:00.000Z', status: 'completed', companies: 161, found: 29574, newAdded: 2, errors: 3 });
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
  assert.deepEqual(counts, { unscored: 0, scoring: 0, paused: 0, held: 1, failed: 0, skipped: 0 });
  assert.equal(byUrl['https://a.example/7'].state, 'held');
  const facts = healthLine({ lastScan: null, portals: null, scoring: { counts } }, NOW);
  assert.equal(facts[2].text, '1 held for review');
});

test('inbox score states count every pending URL once', () => {
  const batch = parseBatchState(BATCH);
  const urls = ['https://a.example/2', 'https://a.example/3', 'https://a.example/4', 'https://a.example/5', 'https://never.example/9'];
  const { counts, byUrl } = inboxScoreStates(urls, batch);
  assert.deepEqual(counts, { unscored: 1, scoring: 1, paused: 1, held: 0, failed: 1, skipped: 1 });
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
  assert.deepEqual(counts, { unscored: 0, scoring: 1, paused: 0, held: 0, failed: 0, skipped: 2 });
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

const zero = { unscored: 0, scoring: 0, paused: 0, held: 0, failed: 0, skipped: 0 };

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
