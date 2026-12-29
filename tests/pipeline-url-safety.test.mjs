// A board controls the URLs it lists, and the scanner copies them into
// data/pipeline.md and data/scan-history.tsv — files the agent then reads back
// as data. Only an absolute http(s) URL is a posting: a `javascript:` href,
// `file:`, a placeholder or free text must never become a row, and the markdown
// cell must not carry characters that break it (a backtick opens inline code,
// `<`/`>` can be read as HTML).
//
// Run:  node --test tests/pipeline-url-safety.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendToPipeline,
  appendToScanHistory,
  collectSeenUrls,
  formatPipelineOffer,
  formatScanHistoryRow,
  isOfferSeen,
  safePostingUrl,
} from '../scan.mjs';

test('safePostingUrl keeps http(s) and refuses every other scheme', () => {
  assert.equal(safePostingUrl('https://boards.example/jobs/1'), 'https://boards.example/jobs/1');
  assert.equal(safePostingUrl('  http://boards.example/jobs/2  '), 'http://boards.example/jobs/2');
  for (const bad of [
    'javascript:alert(document.domain)',
    'file:///etc/passwd',
    'mailto:jobs@example.com',
    'data:text/html,<script>alert(1)</script>',
    '//boards.example/jobs/3',
    '/jobs/4',
    'not a url',
    '',
    '   ',
  ]) {
    assert.equal(safePostingUrl(bad), '', `expected no posting URL for ${JSON.stringify(bad)}`);
  }
});

test('formatPipelineOffer writes no row for a URL that is not a posting', () => {
  assert.equal(formatPipelineOffer({ url: 'javascript:alert(1)', company: 'Acme', title: 'Dev' }), '');
  assert.equal(formatPipelineOffer({ url: 'file:///etc/passwd', company: 'Acme', title: 'Dev' }), '');
  assert.equal(formatPipelineOffer({ company: 'Acme', title: 'Dev' }), '');
});

test('a normal posting row is byte-identical to before', () => {
  assert.equal(
    formatPipelineOffer({ url: 'https://boards.example/jobs/42', company: 'Acme', title: 'Senior Dev' }),
    '- [ ] https://boards.example/jobs/42 | Acme | Senior Dev',
  );
  assert.equal(
    formatPipelineOffer({
      url: 'https://boards.example/jobs/42',
      company: 'Acme | Labs',
      title: 'Dev',
      location: 'Remote',
      salary: { min: 100000, max: 120000, currency: 'USD' },
    }),
    '- [ ] https://boards.example/jobs/42 | Acme / Labs | Dev | Remote | 100000-120000 USD',
  );
});

test('the pipeline cell cannot carry markdown-breaking characters', () => {
  const row = formatPipelineOffer({
    url: 'https://boards.example/a`b<c>d|e[f]',
    company: 'Acme',
    title: 'Dev',
  });
  assert.ok(row.includes('%60'), 'backtick is percent-encoded');
  assert.ok(row.includes('%3C') && row.includes('%3E'), 'angle brackets are percent-encoded');
  assert.ok(row.includes('%7C'), 'pipe is percent-encoded');
  assert.ok(row.includes('\\[f\\]'), 'brackets keep the existing escape');
  assert.ok(!row.includes('`'), 'no raw backtick survives into the row');
  assert.ok(!/[<>]/.test(row), 'no raw angle bracket survives into the row');
});

test('scan-history rows carry only a safe URL', () => {
  const bad = formatScanHistoryRow({ url: 'javascript:alert(1)', company: 'Acme', title: 'Dev' }, '2026-11-22');
  assert.equal(bad.split('\t')[0], '', 'the url cell is empty, so readers skip the row');
  const good = formatScanHistoryRow({ url: 'https://boards.example/jobs/7', company: 'Acme', title: 'Dev' }, '2026-11-22');
  assert.equal(good.split('\t')[0], 'https://boards.example/jobs/7');
});

test('appendToPipeline drops a hostile URL and still writes the valid offers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-url-safety-'));
  try {
    const pipelinePath = join(dir, 'pipeline.md');
    const scanHistoryPath = join(dir, 'scan-history.tsv');
    const offers = [
      { url: 'javascript:alert(document.domain)', company: 'Hostile', title: 'Dev' },
      { url: 'https://boards.example/jobs/9', company: 'Acme', title: 'Dev' },
    ];
    await appendToPipeline(offers, { pipelinePath, scanHistoryPath, historyPolicy: {} });
    const text = readFileSync(pipelinePath, 'utf-8');
    // Exact row equality rather than a substring check: this is the whole set
    // the file may contain, so it also proves the hostile offer never became a
    // line. A URL substring test is both weaker and a CodeQL pattern.
    const rows = text.split(/\r?\n/).filter((line) => line.startsWith('- [ ]'));
    assert.deepEqual(rows, ['- [ ] https://boards.example/jobs/9 | Acme | Dev']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('appendToPipeline reports the rows it wrote, so a refused offer is not counted as added', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-url-count-'));
  try {
    const pipelinePath = join(dir, 'pipeline.md');
    const scanHistoryPath = join(dir, 'scan-history.tsv');
    const options = { pipelinePath, scanHistoryPath, historyPolicy: {} };

    const written = await appendToPipeline([
      { url: 'https://boards.example/jobs/11', company: 'Acme', title: 'Dev' },
      { url: 'https://boards.example/jobs/12', company: 'Globex', title: 'SRE' },
    ], options);
    assert.equal(written, 2, 'both postings landed');
    assert.equal(await appendToPipeline([{ url: 'javascript:alert(1)', company: 'Hostile', title: 'Dev' }], options), 0);
    assert.equal(await appendToPipeline([], options), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a scanner-authored local: reference stays out of the pipeline, and the write reports it', async () => {
  // local:jds/... is how the deep-JD spec points at a captured description, and
  // the pipeline mode reads that prefix. It is not a posting this write boundary
  // may carry: the value would be board-controlled text telling the agent to
  // read a local path. So the offer is refused here and the scan summary reports
  // the drop instead of claiming the run saved it (#7740).
  assert.equal(safePostingUrl('local:jds/acme-1.md'), '');
  assert.equal(formatPipelineOffer({ url: 'local:jds/acme-1.md', company: 'Acme', title: 'Dev' }), '');

  const dir = mkdtempSync(join(tmpdir(), 'pipeline-local-jd-'));
  try {
    const written = await appendToPipeline(
      [{ url: 'local:jds/acme-1.md', company: 'Acme', title: 'Dev' }],
      { pipelinePath: join(dir, 'pipeline.md'), scanHistoryPath: join(dir, 'scan-history.tsv'), historyPolicy: {} },
    );
    assert.equal(written, 0, 'nothing was written, so the caller can report the drop');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('appendToScanHistory records only a safe URL, and an all-rejected batch leaves the file untouched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-history-url-safety-'));
  try {
    const historyPath = join(dir, 'scan-history.tsv');
    const written = await appendToScanHistory([
      { url: 'javascript:alert(document.domain)', company: 'Hostile', title: 'Dev' },
      { url: 'https://boards.example/jobs/10', company: 'Acme', title: 'Dev' },
    ], '2026-11-23', 'added', { historyPath, historyPolicy: {} });
    assert.equal(written, 1, 'only the safe offer is recorded');

    const lines = readFileSync(historyPath, 'utf-8').split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 2, 'header plus one data row');
    assert.equal(lines[1].split('\t')[0], 'https://boards.example/jobs/10');

    const before = readFileSync(historyPath);
    const appended = await appendToScanHistory(
      [{ url: 'file:///etc/passwd', company: 'X', title: 'Y' }],
      '2026-11-23',
      'added',
      { historyPath, historyPolicy: {} },
    );
    assert.equal(appended, 0);
    assert.deepEqual(readFileSync(historyPath), before, 'an all-rejected batch writes nothing');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The writer changes these URLs on the way in: `[`, `]` and `\` are escaped
// (read back unescaped) and `|` is stored as `%7C` (keyed alike). Either way
// the row has to key as the URL the board listed: a second scan otherwise
// appends it again, once the recheck window releases its scan-history row.
const WRITER_ALTERED_URLS = [
  'https://careers.example.com/jobs/Senior-PM-[Remote]-4471',
  'https://careers.example.com/jobs/ops|support-4472',
  'https://careers.example.com/jobs/a\\b-4473',
];

for (const url of WRITER_ALTERED_URLS) {
  test(`appendToPipeline does not append a URL the writer escaped or encoded a second time: ${url}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-url-escape-'));
    try {
      const options = { pipelinePath: join(dir, 'pipeline.md'), scanHistoryPath: join(dir, 'scan-history.tsv'), historyPolicy: {} };
      const offer = { url, company: 'Acme', title: 'Product Manager' };
      assert.equal(await appendToPipeline([offer], options), 1, 'first append writes the row');
      assert.equal(await appendToPipeline([offer], options), 0, 'second append finds it');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`a pending row the scanner wrote marks its posting seen: ${url}`, () => {
    const pipelineText = ['## Pending', formatPipelineOffer({ url, company: 'Acme', title: 'Product Manager' })].join('\n');
    const { seen } = collectSeenUrls({ pipelineText }, {});
    assert.equal(isOfferSeen({ url }, seen), true);
  });
}

test('a URL that already carries %7C in its path keys like one with a raw `|`', () => {
  const { seen } = collectSeenUrls({ pipelineText: '## Pending\n- [ ] https://careers.example.com/jobs/ops%7Csupport-4474 | Acme | PM' }, {});
  assert.equal(isOfferSeen({ url: 'https://careers.example.com/jobs/ops|support-4474' }, seen), true);
});
