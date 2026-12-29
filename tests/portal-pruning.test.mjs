import assert from 'node:assert/strict';
import { pass, fail } from './helpers.mjs';
import { computePortalRecommendations as recommend } from '../stats.mjs';

const now = Date.parse('2026-09-22T12:00:00Z');
const config = `tracked_companies:
  - {name: Never}
  - {name: Rot}
  - {name: Quiet}
  - {name: Recent}
  - {name: Disabled, enabled: false}
  - {name: Search, scan_method: websearch}
  - {name: Stale}
  - {name: Unknown}
`;
const scan = ['Rot', 'Quiet', 'Stale'].map(n => `https://example.com/${n}\t2026-07-01\tats\tEngineer\t${n}\tadded`).join('\n');
const health = [
  '2026-07-01\tNever\treachable', '2026-09-22\tNever\tempty',
  '2026-09-20\tRot\tslug_gone', '2026-09-21\tRot\tserver', '2026-09-22\tRot\tnetwork',
  '2026-09-22T10:00:00.000Z\tQuiet\treachable', '2026-09-22\tRecent\treachable',
  '2026-07-01\tStale\tslug_gone', '2026-07-02\tStale\tslug_gone', '2026-07-03\tStale\tslug_gone',
  ...['Disabled', 'Search'].flatMap(n => [`2026-07-01\t${n}\treachable`, `2026-09-22\t${n}\tempty`]),
].join('\r\n');
const check = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name}: ${e.message}`); } };
check('pruning separates never-produced, rotted and healthy quiet companies', () => {
  const r = recommend(config, scan, health, now);
  assert.deepEqual(r.neverProduced.map(x => x.company), ['Never']);
  assert.deepEqual(r.rotted.map(x => x.company), ['Rot']);
  assert.deepEqual(r.healthyButQuiet.map(x => x.company), ['Quiet']);
});

// The CLI streams a lifetime history and hands over the indexes instead of the
// text: that has to read the same as the whole-file call, or --prune silently
// stops recommending anything (CodeRabbit on #8671).
check('streamed indexes stand in for the history text', () => {
  const preScanned = {
    produced: new Set(['rot', 'quiet', 'stale']),
    lastMatch: new Map([['rot', '2026-07-01'], ['quiet', '2026-07-01'], ['stale', '2026-07-01']]),
  };
  const streamed = recommend(config, null, health, now, preScanned);
  const whole = recommend(config, scan, health, now);
  assert.deepEqual(streamed.neverProduced.map(x => x.company), whole.neverProduced.map(x => x.company));
  assert.deepEqual(streamed.rotted.map(x => x.company), whole.rotted.map(x => x.company));
  assert.deepEqual(streamed.healthyButQuiet.map(x => x.company), whole.healthyButQuiet.map(x => x.company));
});

// No history at all stays empty: the guard must still say "no evidence".
check('a missing history still yields no recommendations', () => {
  const r = recommend(config, null, health, now);
  assert.deepEqual([r.neverProduced, r.rotted, r.healthyButQuiet], [[], [], []]);
});

// A row the filters rejected never reached the pipeline, so it cannot date the
// board's last match and hide a healthy-but-quiet board (CodeRabbit on #8671).
check('a rejected observation does not advance the last match', () => {
  const rejected = [
    'https://example.com/Quiet\t2026-07-01\tats\tEngineer\tQuiet\tadded',
    'https://example.com/other\t2026-09-21\tats\tEngineer\tQuiet\tskipped_title',
  ].join('\n');
  const r = recommend(config, rejected, health, now);
  assert.deepEqual(r.healthyButQuiet.map(x => x.company), ['Quiet']);
});
check('pruning requires history and recent evidence, not configuration age guesses', () => {
  const r = recommend(config, null, null, now);
  assert.equal(r.neverProduced.length + r.rotted.length + r.healthyButQuiet.length, 0);
  assert.equal(recommend(config, null, health, now).neverProduced.length, 0);
  assert.equal(recommend('invalid: [', scan, health, now), null);
});
check('pruning honors thresholds and healthy streak resets', () => {
  assert.equal(recommend(config + 'portal_health_threshold: 4\n', scan, health, now).rotted.length, 0);
  assert.equal(recommend(config, scan, health + '\n2026-09-22\tRot\treachable', now).rotted.length, 0);
  assert.equal(recommend(config + 'portal_prune_quiet_days: 100\n', scan, health, now).neverProduced.length, 0);
});
check('a partial read resets the failure streak: the board answered, so it is not rotted', () => {
  const r = recommend(config, scan, health + '\n2026-09-22T11:00:00.000Z\tRot\tpartial', now);
  assert.equal(r.rotted.length, 0);
  assert.deepEqual(r.healthyButQuiet.map(x => x.company).sort(), ['Quiet', 'Rot']);
});
check('a board scan.mjs logged rate_limited counts and gets the rate-limit advice', () => {
  // verify-portals.mjs writes `rate_limit`; scan.mjs writes `rate_limited`.
  for (const kind of ['rate_limit', 'rate_limited']) {
    // After Quiet's 10:00 reachable row, so the streak starts fresh.
    const rows = ['11:00', '11:10', '11:20'].map(t => `2026-09-22T${t}:00.000Z\tQuiet\t${kind}`).join('\n');
    const r = recommend(config, scan, health + '\n' + rows, now);
    const rotted = r.rotted.find(x => x.company === 'Quiet');
    assert.ok(rotted, `${kind} rows count toward the streak`);
    assert.match(rotted.recommendation, /rate limit does not prove the slug is wrong/);
  }
});
check('pruning orders health evidence chronologically before computing the streak', () => {
  const reversed = [
    '2026-09-22\tRot\treachable',
    '2026-09-20T03:00:00.000Z\tRot\tnetwork',
    '2026-09-20T02:00:00.000Z\tRot\tserver',
    '2026-09-20T01:00:00.000Z\tRot\tslug_gone',
  ].join('\n');
  const r = recommend(config, scan, reversed, now);
  assert.equal(r.rotted.length, 0);
  assert.deepEqual(r.healthyButQuiet.map(x => x.company), ['Rot']);
  assert.equal(r.healthyButQuiet[0].lastObserved, '2026-09-22');
});
check('pruning tolerates torn/future rows and keeps exact name matching', () => {
  const r = recommend(config, scan.replace(/Quiet/g, 'Quiet Inc.'), health + '\n2027-01-01\tQuiet\tslug_gone\ntorn', now);
  assert.equal(r.healthyButQuiet.length, 0);
  assert.equal(r.rotted.length, 1);
});
