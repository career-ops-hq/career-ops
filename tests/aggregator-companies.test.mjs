// tests/aggregator-companies.test.mjs — a company marked `aggregator: true` in
// portals.yml is a multi-employer board, so its "same title twice" is many
// different employers rather than one employer re-listing. The detector skips
// it, and the report has to say the check was SKIPPED rather than that it found
// nothing (#2703).
//
// Every assertion below is paired against the same input without the flag,
// because the failure mode this guards is a false negative: rows that never
// clustered anyway would make "no clusters for the aggregator" pass on a build
// where the flag does nothing at all.

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { pass, fail } from './helpers.mjs';
import {
  parseScanHistory, detectReposts, loadAggregatorCompanies, companyKey,
} from '../detect-reposts.mjs';
import {
  computePostingChurn, buildCompanyCards, isAggregatorCompany, loadRepostClusters,
} from '../company-history.mjs';

console.log('\naggregator companies — skipped, and visibly skipped');

const HEADER = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\tfingerprint\tposted_at\ttrust_score\ttrust_flags\tnormalized_company\trequisition_id\tlanguage\tlisting_key';
const row = (url, date, title, company) =>
  [url, date, 'greenhouse', title, company, 'added', 'Remote', '', '', '', '', '', '', '', ''].join('\t');

// One board, one title, two URLs, two scan dates a week apart: a cluster by
// every rule the detector has — which is exactly why the flag has to be what
// stops it.
const HISTORY = [
  HEADER,
  row('https://board.example/jobs/1', '2026-07-01', 'Account Manager', 'Jobs Board Inc'),
  row('https://board.example/jobs/2', '2026-07-08', 'Account Manager', 'Jobs Board Inc'),
  row('https://acme.example/jobs/9', '2026-07-01', 'Platform Engineer', 'Acme'),
  row('https://acme.example/jobs/7', '2026-07-08', 'Platform Engineer', 'Acme'),
].join('\n');

const rows = parseScanHistory(HISTORY);

// ── 1. The loader reads the flag, and only the flag ──────────────────
const dir = mkdtempSync(join(tmpdir(), 'career-ops-aggregators-'));
try {
  const portals = join(dir, 'portals.yml');
  writeFileSync(portals, [
    'tracked_companies:',
    '  - name: Jobs Board Inc',
    '    aggregator: true',
    '  - name: Acme',
    '  - name: Marked False',
    '    aggregator: false',
    '',
  ].join('\n'));

  const loaded = loadAggregatorCompanies(portals);
  const hasBoard = isAggregatorCompany('Jobs Board Inc', loaded);
  const hasAcme = isAggregatorCompany('Acme', loaded);
  const hasFalse = isAggregatorCompany('Marked False', loaded);
  if (hasBoard && !hasAcme && !hasFalse) {
    pass('loadAggregatorCompanies picks up `aggregator: true` and nothing else');
  } else {
    fail(`aggregator flag misread: board=${hasBoard} acme=${hasAcme} explicitFalse=${hasFalse}`);
  }

  // A missing file is a normal state, not a crash: portals.yml is user layer.
  if (loadAggregatorCompanies(join(dir, 'nope.yml')).size === 0) {
    pass('a missing portals.yml yields an empty set rather than throwing');
  } else {
    fail('loadAggregatorCompanies did not degrade to empty on a missing file');
  }

  // A board belongs under `job_boards` at least as often as under
  // `tracked_companies` — that is what the section is for — so the loader has to
  // read both. The fixture above uses `tracked_companies`; this one uses
  // `job_boards`.
  const boards = join(dir, 'boards.yml');
  writeFileSync(boards, [
    'job_boards:',
    '  - name: board.example',
    '    aggregator: true',
    '  - name: Ordinary Board',
    '',
  ].join('\n'));
  const fromBoards = loadAggregatorCompanies(boards);
  if (isAggregatorCompany('board.example', fromBoards) && !isAggregatorCompany('Ordinary Board', fromBoards)) {
    pass('a flagged entry under job_boards is loaded, not only under tracked_companies');
  } else {
    fail(`job_boards flag not honoured: size=${fromBoards.size}`);
  }
  // The raw names have to survive, by value: this returns a Map rather than a
  // Set so a card reads "board.example" instead of the normalized key, and
  // every flagged name under a shared key is kept (arrays, not first-wins).
  // Checked by exact value: a regex for punctuation would accept any flagged
  // entry that happens to have some.
  if ([...fromBoards.values()].flat().includes('board.example')) {
    pass('a flagged board keeps its raw name exactly as written in portals.yml');
  } else {
    fail(`raw name lost or rewritten: ${JSON.stringify([...fromBoards.values()])}`);
  }

  // Membership is by normalized name, so the report can ask with whatever
  // spelling the tracker happens to carry.
  const spellings = ['jobs board inc', 'Jobs Board, Inc.', '  Jobs Board Inc  '];
  const missed = spellings.filter((s) => !isAggregatorCompany(s, loaded));
  if (missed.length === 0) {
    pass('membership survives the spelling variants a tracker row carries');
  } else {
    fail(`aggregator lookup missed spellings: ${JSON.stringify(missed)}`);
  }

  // ── 2. The detector skips it — and would not, without the flag ──────
  const withoutFlag = detectReposts(rows, undefined, undefined, null);
  const withFlag = detectReposts(rows, undefined, undefined, loaded);
  const boardKey = companyKey({ company: 'Jobs Board Inc', normCompany: '' });
  const boardWithout = withoutFlag.filter((c) => companyKey({ company: c.company, normCompany: '' }) === boardKey);
  const boardWith = withFlag.filter((c) => companyKey({ company: c.company, normCompany: '' }) === boardKey);
  const acmeWith = withFlag.filter((c) => String(c.company).toLowerCase().includes('acme'));

  if (boardWithout.length > 0 && boardWith.length === 0) {
    pass('the flag is what removes the aggregator cluster — the same rows cluster without it');
  } else {
    fail(`flag did not decide the cluster: without=${boardWithout.length} with=${boardWith.length}`);
  }
  if (acmeWith.length > 0) {
    pass('a normal company alongside the aggregator still clusters');
  } else {
    fail('flagging one company suppressed an unflagged one too');
  }

  // ── 3. Skipped is not the same claim as clean ───────────────────────
  // `none-detected` asserts a negative result from a check that ran. For an
  // aggregator the check never ran, so the label has to say so.
  const skipped = computePostingChurn([], true, true);
  const clean = computePostingChurn([], true, false);
  const noData = computePostingChurn([], false, false);
  if (skipped.label === 'aggregator-not-evaluated' && clean.label === 'none-detected' && noData.label === 'no-scan-data') {
    pass('an aggregator reports as not-evaluated, distinct from none-detected and no-scan-data');
  } else {
    fail(`churn labels wrong: aggregator=${skipped.label} clean=${clean.label} noData=${noData.label}`);
  }

  // ── 4. It must not vanish from the report ───────────────────────────
  // The regression this pins: an aggregator usually has no tracker rows (you do
  // not apply to a board) and now no clusters either, so it falls out of the
  // key union and disappears from --summary. A company absent from the report
  // reads as "nothing to say", which is indistinguishable from a clean result
  // — and it is a regression, because before the flag it appeared.
  const built = buildCompanyCards({
    trackerRows: [],
    followupRows: [],
    repostClusters: withFlag,
    aggregators: loaded,
    sourcesLoaded: { tracker: true, followups: true, scanHistory: true, statusLog: false },
  }, { now: '2026-07-15' });

  const card = built.companies.find((c) => String(c.company).toLowerCase().includes('jobs board'));
  if (card) {
    pass('a flagged aggregator with no tracker rows and no clusters still gets a card');
  } else {
    fail(`the aggregator vanished from the report: ${JSON.stringify(built.companies.map((c) => c.company))}`);
  }
  if (card && card.postingChurn?.label === 'aggregator-not-evaluated') {
    pass('and that card says the check was skipped rather than clean');
  } else {
    fail(`aggregator card carries the wrong churn label: ${card?.postingChurn?.label}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// ── KK vs GK: a flag on one legal entity is not the other's ─────────
{
  const dirCjk = mkdtempSync(join(tmpdir(), 'career-ops-aggregators-cjk-'));
  try {
    const portals = join(dirCjk, 'portals.yml');
    writeFileSync(portals, [
      'tracked_companies:',
      '  - name: 株式会社ボード',
      '    aggregator: true',
      '',
    ].join('\n'));
    const loaded = loadAggregatorCompanies(portals);
    if (isAggregatorCompany('株式会社ボード', loaded)
      && !isAggregatorCompany('合同会社ボード', loaded)
      && isAggregatorCompany('ボード', loaded)) {
      pass('an aggregator flag on a KK covers it and a bare name, never the GK sharing its stripped key');
    } else {
      fail('aggregator lookup merged a KK flag onto a GK, or lost the bare-name match');
    }
  } finally {
    rmSync(dirCjk, { recursive: true, force: true });
  }
}

// ── Card scoping: a KK card must not inherit a GK's rows or clusters ──
{
  const dirCard = mkdtempSync(join(tmpdir(), 'career-ops-card-cjk-'));
  try {
    mkdirSync(join(dirCard, 'data'));
    const hist = join(dirCard, 'data', 'scan-history.tsv');
    writeFileSync(hist, [
      HEADER,
      row('https://kk.example/1', '2026-07-01', 'Platform Engineer', '株式会社アカネ'),
      row('https://kk.example/2', '2026-07-08', 'Platform Engineer', '株式会社アカネ'),
      row('https://gk.example/1', '2026-07-01', 'Platform Engineer', '合同会社アカネ'),
      row('https://gk.example/2', '2026-07-08', 'Platform Engineer', '合同会社アカネ'),
    ].join('\n'));
    const { clusters } = loadRepostClusters(dirCard, hist, join(dirCard, 'portals.yml'), '株式会社アカネ');
    const urls = clusters.flatMap((c) => (c.appearances || []).map((a) => a.url));
    if (clusters.length === 1 && urls.every((u) => u.startsWith('https://kk.example/'))) {
      pass('a KK company card keeps only the KK rows and their cluster');
    } else {
      fail(`KK card scoping leaked the GK entity: ${JSON.stringify(clusters)}`);
    }
  } finally {
    rmSync(dirCard, { recursive: true, force: true });
  }
}

// ── Abbreviated-form rows reach the bare-name card (CodeRabbit round 3) ──
{
  const dirAbbr = mkdtempSync(join(tmpdir(), 'career-ops-card-abbr-'));
  try {
    mkdirSync(join(dirAbbr, 'data'));
    const hist = join(dirAbbr, 'data', 'scan-history.tsv');
    writeFileSync(hist, [
      HEADER,
      row('https://abbr.example/1', '2026-07-01', 'Platform Engineer', 'アカネ（株）'),
      row('https://abbr.example/2', '2026-07-08', 'Platform Engineer', 'アカネ（株）'),
    ].join('\n'));
    const { clusters } = loadRepostClusters(dirAbbr, hist, join(dirAbbr, 'portals.yml'), 'アカネ');
    if (clusters.length === 1 && clusters[0].repostCount === 2) {
      pass('a bare-name card keeps rows written with the abbreviated form (アカネ（株）)');
    } else {
      fail(`abbreviated-form rows dropped from the bare-name card: ${JSON.stringify(clusters)}`);
    }
  } finally {
    rmSync(dirAbbr, { recursive: true, force: true });
  }
}

// ── A flag on the KK must not silence the GK's repost analysis ──────────
{
  const dirSkip = mkdtempSync(join(tmpdir(), 'career-ops-skip-cjk-'));
  try {
    mkdirSync(join(dirSkip, 'data'));
    const hist = join(dirSkip, 'data', 'scan-history.tsv');
    writeFileSync(hist, [
      HEADER,
      row('https://kk.example/1', '2026-07-01', 'Platform Engineer', '株式会社ボード'),
      row('https://kk.example/2', '2026-07-08', 'Platform Engineer', '株式会社ボード'),
      row('https://gk.example/1', '2026-07-01', 'Platform Engineer', '合同会社ボード'),
      row('https://gk.example/2', '2026-07-08', 'Platform Engineer', '合同会社ボード'),
    ].join('\n'));
    const portals = join(dirSkip, 'portals.yml');
    writeFileSync(portals, [
      'tracked_companies:',
      '  - name: 株式会社ボード',
      '    aggregator: true',
      '',
    ].join('\n'));
    const { clusters } = loadRepostClusters(dirSkip, hist, portals);
    const companies = clusters.map((c) => c.company);
    if (companies.length === 1 && companies[0] === '合同会社ボード') {
      pass('an aggregator flag on the KK skips only its rows; the GK is still analyzed');
    } else {
      fail(`KK flag silenced the GK entity (or kept the KK): ${JSON.stringify(companies)}`);
    }
  } finally {
    rmSync(dirSkip, { recursive: true, force: true });
  }
}

// ── Both flagged names under one stripped key keep their flags ──────────
{
  const dirBoth = mkdtempSync(join(tmpdir(), 'career-ops-aggregators-both-'));
  try {
    const portals = join(dirBoth, 'portals.yml');
    writeFileSync(portals, [
      'tracked_companies:',
      '  - name: 株式会社ボード',
      '    aggregator: true',
      '  - name: 合同会社ボード',
      '    aggregator: true',
      '',
    ].join('\n'));
    const loaded = loadAggregatorCompanies(portals);
    if (isAggregatorCompany('株式会社ボード', loaded) && isAggregatorCompany('合同会社ボード', loaded)) {
      pass('two flagged companies sharing a stripped key both keep their flag');
    } else {
      fail('the second flagged company under a shared key lost its flag');
    }
  } finally {
    rmSync(dirBoth, { recursive: true, force: true });
  }
}
