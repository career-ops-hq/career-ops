// scan-history is read by streaming, never as one string. A long-running
// install's file is hundreds of MB, almost all of it observational rows, and
// reading it whole (then parsing every row) took gigabytes. These tests pin
// that the streamed readers give exactly what the text readers give.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SCAN_HISTORY_COLUMNS,
  forEachScanHistoryLine,
  parseScanHistoryLine,
  scanHistoryCell,
  scanHistoryDataLines,
} from '../lib/scan-history-columns.mjs';
import {
  collectFingerprintHistory,
  collectSeenCompanyRoles,
  collectSeenUrls,
  loadDedupSnapshot,
  loadFingerprintHistory,
  loadSeenCompanyRoles,
  loadSeenUrls,
  unrecordedOffers,
  unrecordedOffersInHistory,
} from '../scan.mjs';
import { loadHistoryAtsSeeds, parseScanHistoryAtsSeeds } from '../history-ats-seeds.mjs';
import { knownBoards } from '../confirm-at-employer.mjs';

const HEADER = SCAN_HISTORY_COLUMNS.join('\t');
const fold = (name) => String(name ?? '').trim().toLowerCase();

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-history-stream-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function streamedLines(text, chunkBytes) {
  return withDir((dir) => {
    const file = join(dir, 'scan-history.tsv');
    writeFileSync(file, text);
    const lines = [];
    forEachScanHistoryLine(file, (line) => lines.push(line), { chunkBytes });
    return lines;
  });
}

const row = (cells) => cells.join('\t');

const LINE_CASES = {
  'header and rows': `${HEADER}\n${row(['https://a.example/1', '2026-11-01', 'p', 'Dev', 'Acme', 'added'])}\nhttps://a.example/2\t2026-11-02\n`,
  headerless: 'https://a.example/1\t2026-11-01\tp\tDev\tAcme\tadded\nhttps://a.example/2\n',
  CRLF: `${HEADER}\r\nhttps://a.example/1\t2026-11-01\r\nhttps://a.example/2\t2026-11-02\r\n`,
  'no final newline': `${HEADER}\nhttps://a.example/1\t2026-11-01`,
  'a CR on the unterminated last line stays': 'https://a.example/1\r',
  'multi-byte text': `${HEADER}\nhttps://a.example/é\t2026-11-01\tp\tDéveloppeur·se 日本語 🚀\tSociété Générale\tskipped_title\nhttps://a.example/ß\tx\n`,
  'blank lines': `${HEADER}\n\nhttps://a.example/1\n\n\n`,
  empty: '',
  'header only': `${HEADER}\n`,
  'a line longer than a chunk': `https://a.example/${'x'.repeat(300)}\t${'ü'.repeat(200)}\nshort\n`,
};

for (const [name, text] of Object.entries(LINE_CASES)) {
  test(`forEachScanHistoryLine gives scanHistoryDataLines' lines: ${name}`, () => {
    const want = scanHistoryDataLines(text);
    // 1-3 bytes cut every multi-byte character and every CRLF somewhere.
    for (const chunkBytes of [1, 2, 3, 5, 7, 64, 8 * 1024 * 1024]) {
      assert.deepEqual(streamedLines(text, chunkBytes), want, `chunkBytes=${chunkBytes}`);
    }
  });
}

test('forEachScanHistoryLine reads nothing from a missing file and throws on a directory', () => {
  withDir((dir) => {
    const lines = [];
    forEachScanHistoryLine(join(dir, 'missing.tsv'), (line) => lines.push(line));
    assert.deepEqual(lines, []);
    mkdirSync(join(dir, 'a-dir'));
    assert.throws(() => forEachScanHistoryLine(join(dir, 'a-dir'), () => {}), { code: 'EISDIR' });
  });
});

test('scanHistoryCell reads each column as parseScanHistoryLine does', () => {
  const lines = [
    row(SCAN_HISTORY_COLUMNS.map((name, i) => (i % 3 === 0 ? `'=${name}` : `${name}-v`))),
    'https://a.example/short\t2026-11-01\tp',
    '',
    "'=HYPERLINK(1)\t'+1\t\t\t'@x\tadded",
  ];
  for (const line of lines) {
    const parsed = parseScanHistoryLine(line);
    for (const column of SCAN_HISTORY_COLUMNS) {
      assert.equal(scanHistoryCell(line, column), parsed[column], `${column} of ${JSON.stringify(line)}`);
    }
  }
  assert.throws(() => scanHistoryCell('x', 'nope'), /unknown column/);
});

// A history mixing every reader's rows: observational rows with and without a
// fingerprint or posting attributes, pinned rows, a duplicate spelling, and
// attributes recorded only on an observational row of a URL the pipeline holds.
function fixtureHistory() {
  const cells = (url, date, status, { title = 'Engineer', company = 'Acme', location = 'Remote', fingerprint = '', req = '', lang = '', listing = '' } = {}) =>
    row([url, date, 'greenhouse', title, company, status, location, fingerprint, '', '', '', fold(company), req, lang, listing, '', '']);
  return [
    HEADER,
    cells('https://boards.greenhouse.io/acme/jobs/42', '2026-11-01', 'added', { fingerprint: 'a'.repeat(16), req: 'REQ-1', lang: 'en', listing: 'gh:acme:42' }),
    cells('https://job-boards.greenhouse.io/acme/jobs/42?gh_src=x', '2026-11-02', 'added'),
    cells('https://jobs.example.com/skip', '2026-11-03', 'skipped_title', { title: 'Intern', fingerprint: 'b'.repeat(16), lang: 'fr' }),
    cells('https://jobs.example.com/queued', '2026-11-03', 'skipped_location', { title: 'Analyst', company: 'Hooli', req: 'R-9', lang: 'de' }),
    cells('https://jobs.example.com/queued', '2026-11-04', 'skipped_age', { title: 'Analyst', company: 'Hooli', lang: 'es' }),
    cells('https://jobs.example.com/live', '2026-11-04', 'added', { title: 'Analyst', company: 'Hooli', location: 'Austin', fingerprint: 'c'.repeat(16), lang: 'de' }),
    cells('https://jobs.example.com/dead', '2026-11-05', 'skipped_expired', { title: 'Ops', company: 'Initech' }),
    cells('https://jobs.example.com/dup', '2026-11-05', 'skipped_dup', { title: 'Ops', company: 'Initech' }),
    cells('https://jobs.example.com/old', '2025-01-01', 'added', { title: 'Old', company: 'Globex', req: 'G-1' }),
    cells('https://jobs.example.com/unrelated', '2026-11-06', 'skipped_title', { title: 'Chef', company: 'Diner', req: 'D-1', lang: 'it' }),
  ].join('\n') + '\n';
}

const PIPELINE = [
  '# Pipeline',
  '',
  '## Pending',
  '',
  '- [ ] https://jobs.example.com/queued | Hooli | Analyst',
  '- [ ] https://jobs.example.com/never-recorded | Umbrella | Researcher',
  '',
  '## Processed',
  '',
  '- [x] https://jobs.example.com/old | Globex | Old',
  '',
].join('\n');

const APPLICATIONS = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-11-01 | Acme | Engineer | 4.2/5 | Applied | ❌ | — | https://boards.greenhouse.io/acme/jobs/42 |',
].join('\n');

for (const [label, policy] of [['no recheck window', {}], ['a recheck window', { recheckAfterDays: 30, today: '2026-11-20' }]]) {
  for (const includeLocation of [false, true]) {
    test(`loadDedupSnapshot streamed equals the text readers (${label}, includeLocation=${includeLocation})`, () => {
      withDir((dir) => {
        const historyText = fixtureHistory();
        const paths = {
          scanHistoryPath: join(dir, 'scan-history.tsv'),
          pipelinePath: join(dir, 'pipeline.md'),
          applicationsPath: join(dir, 'applications.md'),
          reportsDir: join(dir, 'reports'),
        };
        writeFileSync(paths.scanHistoryPath, historyText);
        writeFileSync(paths.pipelinePath, PIPELINE);
        writeFileSync(paths.applicationsPath, APPLICATIONS);
        const snap = loadDedupSnapshot(policy, fold, { ...paths, includeLocation });

        const sources = { scanHistoryText: historyText, pipelineText: PIPELINE, applicationsText: APPLICATIONS };
        const urls = collectSeenUrls(sources, policy, { extraTokensFor: (_u, _p, key) => (key ? `listing:${key}` : null) });
        const maps = {
          locatedBases: new Set(),
          requisitionsByBase: new Map(),
          locatedRequisitionsByBase: new Map(),
          languagesByBase: new Map(),
          locatedLanguagesByBase: new Map(),
        };
        // No report names the ticked row, so the window alone decides on it.
        const freesTickedRow = policy.recheckAfterDays ? (key) => urls.released.has(key) : null;
        const roles = collectSeenCompanyRoles(sources, policy, fold, { includeLocation, ...maps, freesTickedRow });
        assert.equal(roles.has('globex::old'), !policy.recheckAfterDays, 'fixture exercises a ticked row the window released');

        assert.deepEqual(snap.seen, urls.seen);
        assert.equal(snap.recheckEligible, urls.recheckEligible);
        assert.deepEqual(snap.identityPromotableUrls, urls.identityPromotableUrls);
        assert.deepEqual(snap.seenUrlVariants, urls.variants);
        assert.deepEqual(snap.seenCompanyRoles, roles);
        assert.deepEqual(snap.seenCompanyRoleBases, maps.locatedBases);
        assert.deepEqual(snap.seenCompanyRoleRequisitions, maps.requisitionsByBase);
        assert.deepEqual(snap.locatedRequisitionsByBase, maps.locatedRequisitionsByBase);
        assert.deepEqual(snap.seenCompanyRoleLanguages, maps.languagesByBase);
        assert.deepEqual(snap.locatedLanguagesByBase, maps.locatedLanguagesByBase);
        assert.deepEqual(snap.fingerprintHistory, collectFingerprintHistory(historyText));
        // The observational rows' attributes still reach the queued pipeline row.
        // The queued pipeline row's requisition is recorded only on observational rows.
        const plain = (value) => JSON.stringify(value, (_k, v) => (v instanceof Map || v instanceof Set ? [...v] : v));
        assert.match(plain(maps.requisitionsByBase), /r-9/i, 'fixture exercises an attribute from an observational row');

        assert.deepEqual(loadSeenUrls(policy, paths).seen, collectSeenUrls(sources, policy).seen);
        assert.deepEqual(
          loadSeenCompanyRoles(paths.applicationsPath, fold, { policy, scanHistoryPath: paths.scanHistoryPath, pipelinePath: paths.pipelinePath, includeLocation }),
          collectSeenCompanyRoles(sources, policy, fold, { includeLocation }),
        );
        assert.deepEqual(loadFingerprintHistory(paths.scanHistoryPath), collectFingerprintHistory(historyText));
      });
    });
  }
}

test('unrecordedOffersInHistory checks several buckets in one pass, as unrecordedOffers does', () => {
  withDir((dir) => {
    const historyText = fixtureHistory();
    const file = join(dir, 'scan-history.tsv');
    writeFileSync(file, historyText);
    const title = [{ url: 'https://jobs.example.com/skip' }, { url: 'https://jobs.example.com/new' }, { url: 'https://jobs.example.com/new' }];
    const location = [{ url: 'https://jobs.example.com/queued' }, { url: 'https://jobs.example.com/skip' }];
    const age = [];
    const buckets = [['skipped_title', title], ['skipped_location', location], ['skipped_age', age], ['skipped_title', title]];
    assert.deepEqual(
      unrecordedOffersInHistory(buckets, file),
      buckets.map(([status, offers]) => unrecordedOffers(offers, status, historyText)),
    );
    assert.deepEqual(unrecordedOffersInHistory([['skipped_title', title]], join(dir, 'missing.tsv')), [unrecordedOffers(title, 'skipped_title', '')]);
  });
});

test('loadHistoryAtsSeeds streams the history to the seeds the text parser finds', () => {
  withDir((dir) => {
    const historyText = fixtureHistory();
    const scanHistoryPath = join(dir, 'scan-history.tsv');
    writeFileSync(scanHistoryPath, historyText);
    const seeds = loadHistoryAtsSeeds({ dataRoot: dir, trackerPath: join(dir, 'applications.md'), scanHistoryPath });
    const unique = new Map();
    for (const seed of parseScanHistoryAtsSeeds(historyText)) {
      const key = `${seed.vendor}\t${seed.careersUrl}`;
      if (!unique.has(key)) unique.set(key, seed);
    }
    assert.deepEqual(seeds, [...unique.values()]);
    assert.ok(seeds.length > 0);
  });
});

test('knownBoards reads a history path as it reads the same text', () => {
  withDir((dir) => {
    const historyText = fixtureHistory();
    const historyPath = join(dir, 'scan-history.tsv');
    writeFileSync(historyPath, historyText);
    assert.deepEqual(knownBoards('Acme', { historyPath }), knownBoards('Acme', { historyText }));
    assert.ok(knownBoards('Acme', { historyPath }).length > 0);
    assert.deepEqual(knownBoards('Acme', { historyPath: join(dir, 'missing.tsv') }), []);
    assert.equal(readFileSync(historyPath, 'utf8'), historyText, 'reading never writes');
  });
});
