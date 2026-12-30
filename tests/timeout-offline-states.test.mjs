// tests/timeout-offline-states.test.mjs
// Verifies Timeout and Offline terminal states (#9470):
//   - templates/states.yml declares both as terminal states with aliases
//   - funnelStageRank places both at rank 1 (everApplied, NOT everResponded/everInterview)
//   - computeFunnel and computeFunnelWithHistory count both in everApplied without inflating response/interview rates
//   - computeTrackerStats counts both as canonical statuses and pursued statuses (avgScoreApplied)
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { loadCanonicalStates, resolveCanonicalState } = await import(
  pathToFileURL(join(ROOT, 'tracker-utils.mjs')).href
);
const { funnelStageRank, recoverFunnelStages } = await import(
  pathToFileURL(join(ROOT, 'funnel-stages.mjs')).href
);
const { computeFunnel, computeFunnelWithHistory, computeTrackerStats } = await import(
  pathToFileURL(join(ROOT, 'stats.mjs')).href
);
const { classifyOutcome, withOutcomeRates } = await import(
  pathToFileURL(join(ROOT, 'analyze-patterns.mjs')).href
);
const { computeResponsiveness, buildCompanyCards } = await import(
  pathToFileURL(join(ROOT, 'company-history.mjs')).href
);
const hasWeb = existsSync(join(ROOT, 'web', 'src'));
const { classifyLeaf } = hasWeb
  ? await import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', 'pipeline-sankey.mjs')).href)
  : {};

test('states.yml declares Timeout and Offline as terminal states with working aliases', () => {
  const states = loadCanonicalStates(join(ROOT, 'templates', 'states.yml'));
  const timeout = states.find((s) => s.id === 'timeout');
  const offline = states.find((s) => s.id === 'offline');

  assert.ok(timeout, 'timeout state exists');
  assert.equal(timeout.label, 'Timeout');
  assert.equal(timeout.terminal, true);

  assert.ok(offline, 'offline state exists');
  assert.equal(offline.label, 'Offline');
  assert.equal(offline.terminal, true);

  for (const alias of ['timeout', 'timed_out', 'timed out', 'no_response', 'no response', 'no_reply', 'no reply', 'sin respuesta', '已超时', '已超時', '超时', '超時', 'sans réponse', 'sans_reponse', 'yanıt yok', 'yanit_yok', 'yanit yok']) {
    assert.equal(resolveCanonicalState(alias, states), 'Timeout', `alias "${alias}" -> Timeout`);
  }
  for (const alias of ['offline', 'closed', 'expired', 'position closed', 'posting_closed', 'posting closed', '已下线', '已下線', '下线', '下線', 'offre fermée', 'offre_fermee']) {
    assert.equal(resolveCanonicalState(alias, states), 'Offline', `alias "${alias}" -> Offline`);
  }
});

test('Timeout and Offline sit at funnel rank 1 (everApplied only, never everResponded/everInterview)', () => {
  assert.equal(funnelStageRank('Applied'), 1);
  assert.equal(funnelStageRank('Timeout'), 1);
  assert.equal(funnelStageRank('Offline'), 1);
  assert.equal(funnelStageRank('timeout'), 1);
  assert.equal(funnelStageRank('offline'), 1);
  assert.equal(funnelStageRank('Responded'), 2);
  assert.equal(funnelStageRank('Rejected'), 2);

  const byStatus = {
    Applied: 2,
    Timeout: 3,
    Offline: 1,
    Responded: 1,
    Interview: 1,
    Offer: 0,
    Hired: 0,
    Rejected: 2,
    Evaluated: 5,
    Discarded: 4,
    SKIP: 3,
  };
  const f = computeFunnel(byStatus);
  assert.equal(f.everApplied, 10);
  assert.equal(f.everResponded, 4);
  assert.equal(f.everInterview, 1);
  assert.equal(f.everOffer, 0);
  assert.equal(f.responseRate, 40);
  assert.equal(f.interviewRate, 10);
  assert.equal(f.smallSample, false);
});

test('computeFunnelWithHistory preserves earlier reached stages while keeping Timeout/Offline at rank 1', () => {
  const statusByNum = new Map([
    [1, 'Timeout'],
    [2, 'Offline'],
    [3, 'Timeout'],
    [4, 'Rejected'],
  ]);
  // Row 3 actually had an interview before going silent/Timeout; rows 1 & 2 never got a reply.
  const ledger = [
    { num: 1, from: 'Applied', to: 'Timeout' },
    { num: 2, from: 'Applied', to: 'Offline' },
    { num: 3, from: 'Interview', to: 'Timeout' },
  ];
  const reached = recoverFunnelStages(statusByNum, ledger);
  assert.equal(reached.get(1), 1);
  assert.equal(reached.get(2), 1);
  assert.equal(reached.get(3), 4);
  assert.equal(reached.get(4), 2);

  const fh = computeFunnelWithHistory(statusByNum, ledger);
  assert.equal(fh.everApplied, 4);
  assert.equal(fh.everResponded, 2);
  assert.equal(fh.everInterview, 1);
  assert.equal(fh.everOffer, 0);
  assert.equal(fh.basis, 'ledger');
});

test('computeTrackerStats recognizes Timeout and Offline as canonical pursued statuses', () => {
  const md = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-01-01 | Acme | Backend | 4.0/5 | Timeout | ✅ | [r](reports/1.md) | 6m silent |',
    '| 2 | 2026-02-01 | Beta | Fullstack | 5.0/5 | Offline | ❌ | [r](reports/2.md) | closed |',
    '| 3 | 2026-03-01 | Gamma | SRE | 2.0/5 | SKIP | ❌ | [r](reports/3.md) | skip |',
  ].join('\n');
  const stats = computeTrackerStats(md);
  assert.equal(stats.byStatus.Timeout, 1);
  assert.equal(stats.byStatus.Offline, 1);
  assert.equal(stats.byStatus.Unknown ?? 0, 0);
  assert.equal(stats.activeApps, 0);
  assert.equal(stats.avgScoreApplied, 4.5);
});

test('analyze-patterns counts Timeout and Offline in submitted denominator without reporting them as awaiting', () => {
  assert.equal(classifyOutcome('Timeout'), 'no_response');
  assert.equal(classifyOutcome('Offline'), 'no_response');
  assert.equal(classifyOutcome('Applied'), 'awaiting');

  const rates = withOutcomeRates({ positive: 1, negative: 1, awaiting: 1, no_response: 2, discarded: 0, self_filtered: 0, pending: 3 });
  assert.equal(rates.submitted, 5);
  assert.equal(rates.decided, 2);
  assert.equal(rates.awaiting, 1);
  assert.equal(rates.conversionRate, 20);
  assert.equal(rates.decidedRate, 50);
});

test('pipeline-sankey classifies Timeout and Offline under submitted outcomes and preserves interview history', { skip: !hasWeb }, () => {
  assert.equal(classifyLeaf({ n: 1, status: 'Timeout' }, []), 'rejectedApply');
  assert.equal(classifyLeaf({ n: 2, status: 'Offline' }, []), 'rejectedApply');
  assert.equal(
    classifyLeaf({ n: 3, status: 'Timeout' }, [{ num: 3, from: 'Interview', to: 'Timeout' }]),
    'rejectedInterview',
  );
});

test('company-history keeps Timeout rows as silence but excludes them from agedApplied hygiene', () => {
  const rows = [
    { num: 1, date: '2026-01-01', company: 'SilentCo', role: 'Backend', status: 'Timeout', notes: '' },
    { num: 2, date: '2026-01-01', company: 'WaitingCo', role: 'Frontend', status: 'Applied', notes: '' },
  ];
  const resp = computeResponsiveness(rows.slice(0, 1), new Map(), { now: '2026-04-01' });
  assert.equal(resp.label, 'silent-on-you');
  assert.equal(resp.facts.length, 1);
  assert.equal(resp.facts[0].num, 1);
  assert.equal(resp.facts[0].status, 'Timeout');
  assert.ok(resp.facts[0].silentDays >= 60);

  const cards = buildCompanyCards(
    {
      trackerRows: rows,
      followupRows: [],
      repostClusters: [],
      sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false },
      statusLogAppliedByNum: null,
      aggregators: new Map(),
      medianResponseDays: null,
    },
    { now: '2026-04-01' },
  );
  const silentCard = cards.companies.find((c) => c.company === 'SilentCo');
  assert.equal(silentCard?.responsiveness.label, 'silent-on-you');
  assert.equal(silentCard?.responsiveness.facts[0]?.num, 1);
  const agedNums = cards.hygiene.agedApplied.map((e) => e.num);
  assert.deepEqual(agedNums, [2], 'only Applied row belongs in hygiene.agedApplied, never resolved Timeout');
});

test('dedup-tracker preserves Timeout and Offline against Applied and Speculative in both row orders', () => {
  const runDedup = (rows) => {
    const dir = mkdtempSync(join(tmpdir(), 'co-dedup-to-'));
    try {
      const tracker = join(dir, 'applications.md');
      const followups = join(dir, 'follow-ups.md');
      const statusLog = join(dir, 'status-log.tsv');
      const md = [
        '# Applications Tracker',
        '',
        '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
        '|---|---|---|---|---|---|---|---|---|',
        ...rows,
      ].join('\n');
      writeFileSync(tracker, md, 'utf-8');
      writeFileSync(followups, '', 'utf-8');
      const env = {
        ...process.env,
        CAREER_OPS_ROOT: dir,
        CAREER_OPS_TRACKER: tracker,
        CAREER_OPS_FOLLOWUPS: followups,
        CAREER_OPS_STATUS_LOG: statusLog,
      };
      execFileSync(process.execPath, [join(ROOT, 'dedup-tracker.mjs')], { env, encoding: 'utf-8' });
      return readFileSync(tracker, 'utf-8');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const survivingRows = (md) => md.split(/\r?\n/).filter((line) => line.includes('reports/001-acme.md'));

  for (const terminal of ['Timeout', 'Offline']) {
    for (const preResponse of ['Applied', 'Speculative', 'Evaluated']) {
      // Kept row is higher-scored terminal, duplicate is pre-response
      const keptTerminal = survivingRows(runDedup([
        `| 1 | 2026-01-01 | Acme | Engineer | 4.5/5 | ${terminal} | ❌ | [1](reports/001-acme.md) | t |`,
        `| 2 | 2026-01-02 | Acme | Engineer | 3.0/5 | ${preResponse} | ❌ | [1](reports/001-acme.md) | p |`,
      ]));
      assert.equal(keptTerminal.length, 1, `expected single merged survivor for ${terminal} vs ${preResponse}`);
      assert.match(keptTerminal[0], new RegExp(`\\| ${terminal} \\|`), `${terminal} kept over ${preResponse} duplicate`);

      // Kept row is higher-scored pre-response, duplicate is terminal
      const keptPre = survivingRows(runDedup([
        `| 1 | 2026-01-01 | Acme | Engineer | 4.5/5 | ${preResponse} | ❌ | [1](reports/001-acme.md) | p |`,
        `| 2 | 2026-01-02 | Acme | Engineer | 3.0/5 | ${terminal} | ❌ | [1](reports/001-acme.md) | t |`,
      ]));
      assert.equal(keptPre.length, 1, `expected single merged survivor for ${preResponse} vs ${terminal}`);
      assert.match(keptPre[0], new RegExp(`\\| ${terminal} \\|`), `${terminal} beats ${preResponse} keeper`);
    }
  }
});
