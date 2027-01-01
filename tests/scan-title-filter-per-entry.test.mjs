// tests/scan-title-filter-per-entry.test.mjs — #7244 through the real scan.
//
// A tracked_companies / job_boards entry's own title_filter replaces the global
// filter for that entry only, including global negatives.
import { pass, fail, ROOT, NODE, rmSync } from './helpers.mjs';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import { buildTitleFilter, entryTitleFilterConfig } from '../scan.mjs';

console.log('\nscan.mjs — per-entry title_filter (#7244)');

// ── 1. The filter an entry ends up with ─────────────────────────────────────
// The titles the fixture board lists, through the two calls main() makes for
// an entry: entryTitleFilterConfig, then buildTitleFilter. Section 2 runs the
// scan itself.
const TITLES = ['Contract Compliance Specialist', 'Software Engineer', 'Senior Contract Developer', 'Librarian'];
const SOFTWARE = { positive: ['Software'] };

for (const [label, entry, global, want] of [
  ['an entry without its own title_filter uses the global one', undefined, SOFTWARE, [2]],
  ['an entry without its own title_filter uses the global negatives', undefined, { positive: ['Contract'], negative: ['Compliance'] }, [3]],
  ['an entry\'s positives replace the global positives', { positive: ['Librarian'] }, SOFTWARE, [4]],
  ['an entry\'s own negatives drop matching titles', { positive: ['Contract'], negative: ['Senior'] }, { positive: ['Contract'] }, [1]],
  ['an entry with negatives only keeps the global positives', { negative: ['Contract'] }, SOFTWARE, [2]],
  ['an entry with negatives only drops a title the global positives match', { negative: ['Engineer'] }, SOFTWARE, []],
  ['blank-string positives fall back to the global positives', { positive: ['', '   '], negative: ['Contract'] }, SOFTWARE, [2]],
  ['blank-string positives with no negatives fall back to the global positives', { positive: ['', '   '] }, SOFTWARE, [2]],
]) {
  const filter = buildTitleFilter(entry ? entryTitleFilterConfig(entry, global) : global);
  const got = TITLES.flatMap((title, i) => (filter(title) ? [i + 1] : []));
  if (JSON.stringify(got) === JSON.stringify(want)) pass(label);
  else fail(`${label}: kept jobs ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

// ── 2. The scan reads it ────────────────────────────────────────────────────
function runScan(portalsContent) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-title-filter-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
`);
    const pipeline = join(dir, 'data', 'pipeline.md');
    const scanHistory = join(dir, 'data', 'scan-history.tsv');
    writeFileSync(pipeline, '# Pipeline\n\n');
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, portalsContent);
    const stdout = execFileSync(NODE, [join(ROOT, 'scan.mjs')], {
      cwd: dir,
      env: {
        ...process.env,
        CAREER_OPS_ROOT: dir,
        CAREER_OPS_DATA_DIR: '',
        CAREER_OPS_PORTALS: portals,
        CAREER_OPS_PIPELINE: pipeline,
        CAREER_OPS_SCAN_HISTORY: scanHistory,
      },
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const urls = existsSync(pipeline)
      ? readFileSync(pipeline, 'utf-8').split('\n').filter(l => /^- \[[ x]\]\s+https?:\/\//.test(l))
      : [];
    return { stdout, urls };
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Under OS temp directory; handle locks on Windows should never crash the test suite
    }
  }
}

const kept = urls => [1, 2, 3, 4].filter(n => urls.some(u => u.includes(`/jobs/${n}`)));

// 2a. An entry whose title_filter targets a title dropped by a global negative
//     wins for that entry only, because the per-entry filter replaces the global
//     negatives (#7244 / @Schlaflied test). Both entries list the same four jobs,
//     so the count tells them apart: the entry's own filter removes 2 titles and
//     the global one, still in force for the other entry, removes 3.
{
  const portals = `title_filter:
  positive:
    - "Contract"
  negative:
    - "Compliance"
tracked_companies:
  - name: Override Board
    careers_url: https://example.invalid/jobs
    title_filter:
      positive:
        - "Contract"
    parser:
      command: node
      script: tests/fixtures/title-filter-board.mjs
  - name: Default Board
    careers_url: https://example.invalid/jobs
    parser:
      command: node
      script: tests/fixtures/title-filter-board.mjs
`;
  const { stdout, urls } = runScan(portals);
  if (JSON.stringify(kept(urls)) === '[1,3]') {
    pass('per-entry title_filter replaces the global negative list for its entry');
  } else {
    fail(`expected jobs 1 and 3 kept by the override board, got: ${JSON.stringify(urls)}`);
  }
  if (/Filtered by title:\s+5 removed/.test(stdout)) {
    pass('the other entry keeps the global filter, and the summary counts both entries\' rejections');
  } else {
    fail(`expected "Filtered by title: 5 removed":\n${stdout}`);
  }
}

// 2b. Misspelled key in entry title_filter (e.g. positve:) is rejected at startup.
{
  const portals = `title_filter:
  positive:
    - "Software"
tracked_companies:
  - name: Bad Entry Board
    careers_url: https://example.invalid/jobs
    title_filter:
      positve:
        - "Librarian"
    parser:
      command: node
      script: tests/fixtures/title-filter-board.mjs
`;
  try {
    runScan(portals);
    fail('expected invalid title_filter key to be rejected');
  } catch (err) {
    const stderr = String(err.stderr ?? '') + String(err.stdout ?? '');
    if (/title_filter\.positve is not a recognized key/.test(stderr)) {
      pass('an unknown key in entry title_filter is rejected by name');
    } else {
      fail(`expected config error for title_filter.positve, got:\n${stderr}`);
    }
  }
}

// 2c. content_filter.rescue_title_misses reads the entry's own negative filter.
{
  const portals = `title_filter:
  positive:
    - "Software"
  negative:
    - "Specialist"
content_filter:
  rescue_title_misses: true
  positive:
    - "Procurement"
tracked_companies:
  - name: Entry Rescue Board
    careers_url: https://example.invalid/jobs
    title_filter:
      positive:
        - "Developer"
    parser:
      command: node
      script: tests/fixtures/title-filter-board.mjs
`;
  const { urls } = runScan(portals);
  // Job 1: "Contract Compliance Specialist", description: "Procurement role".
  // The entry filter has positive: ["Developer"] (which misses Job 1) and no negatives.
  // Since the entry filter replaces global negatives, "Specialist" does not veto Job 1.
  // With rescue_title_misses: true, description matches "Procurement" -> rescued!
  if (urls.some(u => u.includes('/jobs/1'))) {
    pass('content_filter.rescue_title_misses reads the entry filter negatives to gate rescue');
  } else {
    fail(`expected job 1 to be rescued under entry filter, got: ${JSON.stringify(urls)}`);
  }
}

// 2d. content_filter.by_title_keyword reads the entry's own matched title keywords.
{
  const portals = `title_filter:
  positive:
    - "Software"
content_filter:
  positive:
    - "development"
  by_title_keyword:
    Developer:
      positive:
        - "MissingKeyword"
tracked_companies:
  - name: Entry ByTitleKeyword Board
    careers_url: https://example.invalid/jobs
    title_filter:
      positive:
        - "Developer"
    parser:
      command: node
      script: tests/fixtures/title-filter-board.mjs
`;
  const { urls } = runScan(portals);
  // Job 3: "Senior Contract Developer", description: "Contract development".
  // Matches entry positive keyword "Developer".
  // by_title_keyword["Developer"] demands "MissingKeyword" in description.
  // Description lacks it -> dropped by content filter!
  if (!urls.some(u => u.includes('/jobs/3'))) {
    pass('matchedTitleKeywords reads entry positive keywords to scope content_filter.by_title_keyword');
  } else {
    fail(`expected job 3 to be dropped by by_title_keyword scoped to entry keyword "Developer", got: ${JSON.stringify(urls)}`);
  }
}
