// tests/states-timeout-offline.test.mjs — Timeout and Offline are terminal
// tracker states (#9470).
//
// Design, from the issue: `timeout` is a row applied to with no answer for over
// six months; `offline` is a row applied to whose posting has since closed.
// Both are reached by hand, or when a follow-up/outcome review CONFIRMS it —
// never automatically when a read happens to see a closed posting, because a
// liveness check cannot tell "the posting closed" from "the ATS hides expired
// rows from bots".
//
// Funnel semantics are the part that has to be exact: both prove an application
// was sent (rank 1, counted in everApplied) and nothing more. Counting them in
// everResponded would invent a reply that never came; leaving them out of
// everApplied would hide real applications from the conversion rates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { funnelStageRank } from '../funnel-stages.mjs';
import { computeFunnel, computeFunnelWithHistory, computeTrackerStats } from '../stats.mjs';
import { loadCanonicalStates, resolveCanonicalState, resolveCanonicalStateId } from '../tracker-utils.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const states = loadCanonicalStates(join(ROOT, 'templates', 'states.yml'));

const TRACKER_HEAD = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];

/** One tracker row per [num, status] pair, in the shipped table layout. */
function tracker(rows) {
  return [
    ...TRACKER_HEAD,
    ...rows.map(([num, status, score = '4.0/5']) =>
      `| ${num} | 2026-06-01 | Acme ${num} | Engineer | ${score} | ${status} | ❌ | | |`),
  ].join('\n');
}

test('states.yml declares timeout and offline as terminal states', () => {
  for (const id of ['timeout', 'offline']) {
    const state = states.find((s) => s.id === id);
    assert.ok(state, `states.yml is missing the ${id} state`);
    assert.equal(state.terminal, true, `${id} must be terminal — nothing follows it in the lifecycle`);
    assert.ok(state.aliases.length > 0, `${id} needs aliases so a tracker row can spell it another way`);
    assert.match(state.description, /6 months|closed/i, `${id} description says when it applies`);
  }
});

test('the timeout and offline aliases resolve to their own state', () => {
  const cases = [
    ['timed out', 'Timeout'], ['no response', 'Timeout'], ['sin respuesta', 'Timeout'],
    ['已超时', 'Timeout'], ['sans réponse', 'Timeout'], ['yanıt yok', 'Timeout'],
    ['posting closed', 'Offline'], ['closed', 'Offline'], ['已下线', 'Offline'],
    ['offre fermée', 'Offline'],
  ];
  for (const [text, label] of cases) {
    assert.equal(resolveCanonicalState(text, states), label, `"${text}"`);
    assert.equal(resolveCanonicalStateId(text, states), label.toLowerCase(), `"${text}" by id`);
    // A real tracker row is capitalised and may carry bold AGENTS.md forbids.
    assert.equal(resolveCanonicalState(text.toUpperCase(), states), label, `"${text}" uppercased`);
  }
});

test('every pre-existing state keeps its label and alias count', () => {
  // The new states are additive: a renumbered or renamed existing state would
  // rewrite the tracker of anyone already using it.
  const expected = {
    evaluated: 'Evaluated', speculative: 'Speculative', applied: 'Applied',
    responded: 'Responded', assessment: 'Assessment', interview: 'Interview',
    offer: 'Offer', rejected: 'Rejected', discarded: 'Discarded', skip: 'SKIP',
    hired: 'Hired',
  };
  for (const [id, label] of Object.entries(expected)) {
    const state = states.find((s) => s.id === id);
    assert.ok(state, `${id} disappeared from states.yml`);
    assert.equal(state.label, label, `${id} label changed`);
  }
  // Order matters: states.yml's position is the non-terminal lifecycle order
  // that tracker-sync-check compares. The two new states are terminal, so they
  // may sit anywhere after the earlier stages without moving one.
  const order = states.filter((s) => !s.terminal).map((s) => s.id);
  assert.deepEqual(order, ['evaluated', 'speculative', 'applied', 'responded', 'assessment', 'interview']);
});

test('both new states rank like APPLIED in the funnel stage contract', () => {
  assert.equal(funnelStageRank('Timeout'), 1);
  assert.equal(funnelStageRank('TIMEOUT'), 1);
  assert.equal(funnelStageRank(' Offline '), 1);
  assert.equal(funnelStageRank('Applied'), funnelStageRank('Timeout'));
  assert.equal(funnelStageRank('Applied'), funnelStageRank('Offline'));
});

test('a tracker of Applied, Timeout, Offline, Rejected and Interview rows counts both in everApplied only', () => {
  const content = tracker([
    [1, 'Applied'], [2, 'Timeout'], [3, 'Offline'], [4, 'Rejected'], [5, 'Interview'],
  ]);
  const stats = computeTrackerStats(content);
  assert.equal(stats.byStatus.Timeout, 1);
  assert.equal(stats.byStatus.Offline, 1);
  // Terminal, not in flight: neither is a live application waiting on a reply.
  assert.equal(stats.activeApps, 2, 'only Applied and Interview are in flight');

  const funnel = computeFunnel(stats.byStatus);
  assert.equal(funnel.everApplied, 5, 'all five rows were applied to');
  assert.equal(funnel.everResponded, 2, 'Rejected and Interview replied; Timeout and Offline did not');
  assert.equal(funnel.everInterview, 1);
  assert.equal(funnel.everOffer, 0);
  assert.equal(funnel.responseRate, 40);
});

test('with a ledger, both new states still prove only the application', () => {
  // A row that went Applied -> Timeout proves the submission and no reply. A
  // row that reached Interview and then went Offline keeps its interview.
  const statusByNum = new Map([[1, 'Timeout'], [2, 'Offline'], [3, 'Timeout']]);
  const ledger = [
    { num: 1, from: 'Evaluated', to: 'Applied' },
    { num: 1, from: 'Applied', to: 'Timeout' },
    { num: 2, from: 'Applied', to: 'Interview' },
    { num: 2, from: 'Interview', to: 'Offline' },
  ];
  const funnel = computeFunnelWithHistory(statusByNum, ledger);
  assert.equal(funnel.everApplied, 3);
  assert.equal(funnel.everResponded, 1, 'only row 2 ever had a reply');
  assert.equal(funnel.everInterview, 1, 'Offline does not erase the interview row 2 reached');
});

test('a row spelled with an alias lands in the canonical bucket, not Unknown', () => {
  const stats = computeTrackerStats(tracker([
    [1, 'no response'], [2, 'posting closed'], [3, '**Timeout**'], [4, '已超时'],
  ]));
  assert.equal(stats.byStatus.Timeout, 3, 'the alias, the bolded label and the translation all count as Timeout');
  assert.equal(stats.byStatus.Offline, 1);
  assert.equal(stats.byStatus.Unknown ?? 0, 0);
});

test('neither state is counted as in flight or as a pursued-score row it is not', () => {
  // avgScoreApplied covers rows the user actually pursued — both new states are
  // terminal outcomes of a real application, so they carry a score into it,
  // while a SKIP row must not.
  const content = tracker([
    [1, 'Timeout', '5.0/5'], [2, 'Offline', '3.0/5'], [3, 'SKIP', '1.0/5'],
  ]);
  const stats = computeTrackerStats(content);
  assert.equal(stats.avgScoreApplied, 4, 'the two applied rows average 4.0; the SKIP is excluded');
});
