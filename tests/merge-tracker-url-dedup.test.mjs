// tests/merge-tracker-url-dedup.test.mjs — URL-keyed deterministic dedup.
//
// Drives the REAL merge-tracker.mjs CLI end-to-end against a temp tracker via
// the CAREER_OPS_TRACKER / CAREER_OPS_ADDITIONS env hooks — the merge path is
// where the bug lived, so asserting on the resulting tracker rows is what
// actually proves the fix. normalizeUrl's own unit cases live in
// tests/url-key.test.mjs.
import { pass, fail, isolatedBatchStatePath } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// The written cell is a markdown link since #3516; the KEY is its href, so the
// assertions below read the href and check the rendering separately.
import { extractCellUrl, extractReqNumber } from '../tracker-parse.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MERGE = join(HERE, '..', 'merge-tracker.mjs');
const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

// ───────────────────────── merge-tracker (integration) ─────────────────────────
const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const SEP = '|---|---|---|---|---|---|---|---|---|---|';

function makeEnv() {
  const base = mkdtempSync(join(tmpdir(), 'merge-url-test-'));
  const dataDir = join(base, 'data');
  const addDir = join(base, 'additions');
  const reportsDir = join(base, 'reports');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(addDir, { recursive: true });
  mkdirSync(reportsDir, { recursive: true });
  const tracker = join(dataDir, 'applications.md');
  return { base, dataDir, addDir, reportsDir, tracker };
}
function writeTracker(env, rows) {
  writeFileSync(env.tracker, ['# Applications Tracker', '', HEADER, SEP, ...rows, ''].join('\n'));
}
function addTsv(env, name, cols) {
  writeFileSync(join(env.addDir, name), cols.join('\t'));
}
function runMerge(env, args = []) {
  // Pin the data root and the batch state to the fixture and drop every other
  // CAREER_OPS_* override, the way merge-tracker-cli-roots.test.mjs does.
  // Spreading process.env alone let CAREER_OPS_ROOT, CAREER_OPS_DATA_DIR,
  // CAREER_OPS_BATCH_STATE and CAREER_OPS_CODE_ROOT through from whoever ran the
  // suite, so a developer's real batch-state could decide whether a fixture row
  // merged. Unset, the batch state is the checkout's, which has the same effect.
  const childEnv = {
    ...process.env,
    CAREER_OPS_ROOT: env.base,
    CAREER_OPS_TRACKER: env.tracker,
    CAREER_OPS_ADDITIONS: env.addDir,
    CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(env.addDir),
  };
  delete childEnv.CAREER_OPS_DATA_DIR;
  delete childEnv.CAREER_OPS_CODE_ROOT;
  // The shipped aggregator list decides whether a pair is one posting on two
  // boards; a developer's override without a board these cases name splits them.
  delete childEnv.CAREER_OPS_AGGREGATOR_DOMAINS;
  // CSV-import mode turns off the fuzzy company+title tier these cases test.
  delete childEnv.CAREER_OPS_MERGE_CSV_IMPORT;
  return execFileSync('node', [MERGE, '--allow-headerless', ...args], { encoding: 'utf-8', env: childEnv });
}
function trackerRows(env) {
  // Exclude the markdown separator PRECISELY (not any `---`) so rows whose URL
  // contains `---` (Workday slugs) are counted — same bug class as the merge.
  return readFileSync(env.tracker, 'utf-8').split('\n').filter(l => l.startsWith('|') && !/^\|[\s|:-]+\|\s*$/.test(l) && !/^\|\s*#\s*\|/.test(l));
}
// Read the URL cell EXACTLY rather than substring-matching the row. A
// `row.includes(url)` assertion passes when the URL lands in any column — the
// Notes cell, say — so it cannot tell "the key was written" from "the key ended
// up somewhere else". Comparing the parsed cell is what these tests actually
// mean, and it is also what stops CodeQL flagging the URL-substring pattern.
function urlCell(row) {
  const cells = row.split('|').map(s => s.trim());
  // split() yields a leading and trailing empty from the surrounding pipes.
  return cells[cells.length - 2] ?? '';
}
/** The posting URL the row keys on, whichever form the cell is written in. */
function urlHref(row) {
  return extractCellUrl(urlCell(row));
}
const cleanup = (env) => rmSync(env.base, { recursive: true, force: true });

console.log('\nmerge-tracker — deterministic URL dedup');

ok('THE BUG: two distinct same-company roles with different URLs stay two rows', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Google | Strategy and Operations Lead | 3.8/5 | Evaluated | ❌ | [1](reports/1-google-2026-06-01.md) | n | https://www.google.com/about/careers/applications/jobs/results/111-strategy-and-operations-lead |',
    ]);
    // different posting (gTech), fuzzy-matches "strategy operations" but different URL
    addTsv(env, '2-google.tsv', ['2', '2026-06-25', 'Google', 'Strategy and Operations Senior Associate, gTech Ads', 'Evaluated', '3.9/5', '❌', '[2](reports/2-google-2026-06-25.md)', 'n', 'https://www.google.com/about/careers/applications/jobs/results/222-gtech-ads']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 2, `expected 2 rows, got ${rows.length}`);
  } finally { cleanup(env); }
});

ok('a NEW row is written WITH its URL (the key must exist to ever match)', () => {
  const env = makeEnv();
  try {
    const url = 'https://boards.greenhouse.io/acme/jobs/9001';
    writeTracker(env, []);
    addTsv(env, '1-acme.tsv', ['1', '2026-06-25', 'Acme', 'Corporate Strategy Manager', 'Evaluated', '4.1/5', '❌', '[1](reports/1-acme.md)', 'n', url]);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1);
    assert.equal(urlHref(rows[0]), url, 'new row carries its posting URL');
    // ...and carries it as a labelled link (#3516) rather than a bare 141-char
    // URL. The label is derived, so it is asserted exactly: a hand-rolled one
    // could contain a pipe and shift every later column.
    assert.equal(urlCell(rows[0]), `[greenhouse](${url})`, 'new row renders the URL as a labelled markdown link');

    // …and the key is live immediately: a second TSV for a DIFFERENT posting at
    // the same company, with a fuzzy-matching title, must not collapse into it.
    addTsv(env, '2-acme.tsv', ['2', '2026-06-26', 'Acme', 'Corporate Strategy Manager, Growth', 'Evaluated', '4.2/5', '❌', '[2](reports/2-acme.md)', 'n', 'https://boards.greenhouse.io/acme/jobs/9002']);
    runMerge(env);
    assert.equal(trackerRows(env).length, 2, 'Pass 0 keeps the two postings apart on the very next run');
  } finally { cleanup(env); }
});

ok('THE REGRESSION: a 9-col re-eval UPDATES a URL-bearing row, never duplicates it', () => {
  const env = makeEnv();
  try {
    const url = 'https://boards.greenhouse.io/acme/jobs/9001';
    writeTracker(env, [
      `| 1 | 2026-06-01 | Acme | Strategy Manager | 4.0/5 | Applied | ✅ | [1](reports/1-acme.md) | n | ${url} |`,
    ]);
    // The DOCUMENTED nine-column TSV: no url field at all. An absent key must
    // not read as "different posting" — same report number, same company.
    addTsv(env, '1-acme.tsv', ['1', '2026-06-20', 'Acme', 'Strategy Manager', 'Applied', '4.4/5', '✅', '[1](reports/1-acme.md)', 're-eval']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1, `expected the row to be UPDATED, got ${rows.length} rows (duplicate)`);
    assert.ok(rows[0].includes('4.4/5'), 're-eval score written through');
    // The row was written in the PRE-#3516 bare form and the addition carries
    // no url at all: the key must survive both the missing field and the cell's
    // change of form.
    assert.equal(urlHref(rows[0]), url, 'the row kept its key');
  } finally { cleanup(env); }
});

ok('a placeholder **URL:** never becomes a key (no cross-company collapse)', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Strategy Manager | 4.0/5 | Applied | ✅ | [1](reports/1-acme.md) | n |  |',
      '| 2 | 2026-06-02 | Globex | Finance Lead | 3.9/5 | Applied | ✅ | [2](reports/2-globex.md) | n |  |',
    ]);
    // One report has an EMPTY header (the \s* bug captured the next line), the
    // other a legitimate recruiter-sourced placeholder.
    writeFileSync(join(env.reportsDir, '1-acme.md'), '**Score:** 4.0/5\n**URL:**\n**Legitimacy:** verified\n');
    writeFileSync(join(env.reportsDir, '2-globex.md'), '**Score:** 3.9/5\n**URL:** N/A\n**Legitimacy:** verified\n');
    const out = runMerge(env, ['--backfill-urls']);
    assert.match(out, /0 filled/, 'neither row is fillable — both reports lack a real URL');
    const rows = trackerRows(env);
    for (const r of rows) {
      assert.ok(!r.includes('**Legitimacy:**'), 'never captures the following header line');
      assert.ok(!/\|\s*(N\/A|TBD)\s*\|\s*$/i.test(r), 'never writes a placeholder as a key');
    }
  } finally { cleanup(env); }
});

ok('an update keeps the URL cell (key survives a re-eval)', () => {
  const env = makeEnv();
  try {
    const url = 'https://job-boards.greenhouse.io/doordashusa/jobs/8027044';
    writeTracker(env, [
      `| 4 | 2026-06-01 | DoorDash | Senior Associate, Finance & Strategy | 4.0/5 | Evaluated | ❌ | [4](reports/4-dd.md) | good | ${url} |`,
    ]);
    addTsv(env, '4-dd.tsv', ['4', '2026-06-25', 'DoorDash', 'Senior Associate, Finance & Strategy', 'Evaluated', '4.4/5', '❌', '[4](reports/4-dd.md)', 're-eval', url]);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1);
    assert.equal(urlHref(rows[0]), url, 'update path did not blank the URL cell');
    assert.ok(rows[0].includes('4.4/5'), 're-eval score written through');
  } finally { cleanup(env); }
});

ok('control: same two WITHOUT urls collapse (legacy fuzzy fallback)', () => {
  const env = makeEnv();
  try {
    // The pair must be one roleFuzzyMatch STILL considers the same opening.
    // Upstream tightened the matcher (#1881 / #793): the original pair here
    // ("…Lead" vs "…Senior Associate gTech") matched at v1.14 and correctly
    // does not at v1.21, so it no longer exercises the fuzzy fallback. An
    // ampersand/word variant of one title does.
    writeTracker(env, [
      '| 1 | 2026-06-01 | Google | Strategy and Operations Lead | 3.8/5 | Evaluated | ❌ | [1](reports/1-google.md) | n |  |',
    ]);
    addTsv(env, '2-google.tsv', ['2', '2026-06-25', 'Google', 'Strategy & Operations Lead', 'Evaluated', '3.9/5', '❌', '[2](reports/2-google.md)', 'n']);
    runMerge(env);
    assert.equal(trackerRows(env).length, 1, 'no-URL rows still collapse via fuzzy (fallback)');
  } finally { cleanup(env); }
});

ok('URL match → last-write-wins, even when the new score is LOWER', () => {
  const env = makeEnv();
  try {
    const url = 'https://explore.jobs.netflix.net/careers/job/790316748684';
    writeTracker(env, [
      `| 5 | 2026-06-01 | Netflix | Associate, Product FP&A | 4.4/5 | Evaluated | ❌ | [5](reports/5-netflix.md) | stale wrong-high | ${url} |`,
    ]);
    addTsv(env, '5-netflix.tsv', ['5', '2026-06-25', 'Netflix', 'Associate, Product FP&A', 'Evaluated', '2.8/5', '❌', '[5](reports/5-netflix.md)', 'corrected', url]);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1, 'same URL → one row');
    assert.ok(rows[0].includes('2.8/5'), 'LWW: corrected lower score wins (not pinned at 4.4)');
    assert.ok(!rows[0].includes('4.4/5'), 'stale wrong-high score is gone');
  } finally { cleanup(env); }
});

ok('URL match → status never downgrades (monotonic funnel)', () => {
  const env = makeEnv();
  try {
    const url = 'https://job-boards.greenhouse.io/doordashusa/jobs/8027044';
    writeTracker(env, [
      `| 7 | 2026-06-01 | DoorDash | Senior Associate, Finance & Strategy | 4.0/5 | Interview | ✅ | [7](reports/7-dd.md) | n | ${url} |`,
    ]);
    addTsv(env, '7-dd.tsv', ['7', '2026-06-25', 'DoorDash', 'Senior Associate, Finance & Strategy', 'Evaluated', '4.3/5', '❌', '[7](reports/7-dd.md)', 're-eval', url]);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1);
    assert.ok(rows[0].includes('Interview'), 'status stays Interview, not downgraded to Evaluated');
    assert.ok(rows[0].includes('4.3/5'), 'score advances via LWW');
    assert.ok(rows[0].includes('✅'), 'PDF ✅ is not lost to a ❌ re-evaluation (monotonic)');
  } finally { cleanup(env); }
});

ok('terminal status (Rejected) is absorbing — re-eval cannot revive it', () => {
  const env = makeEnv();
  try {
    const url = 'https://jobs.ashbyhq.com/openai/abc';
    writeTracker(env, [
      `| 9 | 2026-06-01 | OpenAI | GTM Strategy & Operations | 3.4/5 | Rejected | ❌ | [9](reports/9-openai.md) | n | ${url} |`,
    ]);
    addTsv(env, '9-openai.tsv', ['9', '2026-06-25', 'OpenAI', 'GTM Strategy & Operations', 'Evaluated', '3.6/5', '❌', '[9](reports/9-openai.md)', 're-eval', url]);
    runMerge(env);
    assert.ok(trackerRows(env)[0].includes('Rejected'), 'Rejected stays Rejected');
  } finally { cleanup(env); }
});

ok('9-col TSV (no url) still parses + inserts (backward compat)', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    addTsv(env, '3-acme.tsv', ['3', '2026-06-25', 'Acme', 'Strategy Manager', 'Evaluated', '4.0/5', '❌', '[3](reports/3-acme.md)', 'note']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1);
    assert.ok(rows[0].includes('Acme') && rows[0].includes('4.0/5'));
  } finally { cleanup(env); }
});

ok('--backfill-urls fills empty url from the linked report, idempotently', () => {
  const env = makeEnv();
  try {
    writeFileSync(join(env.reportsDir, '11-snap-2026-06-25.md'),
      '# Eval\n**URL:** https://snapchat.wd1.myworkdayjobs.com/snap/job/LA/Senior-Specialist_R1\n');
    writeTracker(env, [
      '| 11 | 2026-06-25 | Snap | Senior Specialist, Product S&O | 3.8/5 | Evaluated | ❌ | [11](../reports/11-snap-2026-06-25.md) | n |  |',
    ]);
    runMerge(env, ['--backfill-urls']);
    let rows = trackerRows(env);
    assert.ok(rows[0].includes('myworkdayjobs.com/snap/job/LA/Senior-Specialist_R1'), 'url backfilled from report');
    // idempotent: a second run changes nothing
    const before = readFileSync(env.tracker, 'utf-8');
    runMerge(env, ['--backfill-urls']);
    assert.equal(readFileSync(env.tracker, 'utf-8'), before, 'second backfill is a no-op');
  } finally { cleanup(env); }
});

// NOTE: an earlier revision of this PR also guarded against an unscoreable
// re-evaluation (N/A → parseScore 0) overwriting a real score on a URL match. That
// guard is gone, deliberately: the hazard is neither URL-specific nor this
// PR's. On pristine main an N/A re-eval already overwrites a real score through
// the report-number tier — #2411 made re-evals write through in both
// directions, and parseScore('N/A') is 0, so an absent score is
// indistinguishable from a downgrade to zero. Fixing that inside the URL branch
// would have hidden a general bug behind a new key and left the fuzzy tiers
// exposed. Reported separately instead.

ok('no-URL addition does NOT clobber a URL-bearing row (over-dedup guard)', () => {
  const env = makeEnv();
  try {
    const url = 'https://stripe.com/jobs/listing/company-strategy/111';
    writeTracker(env, [
      `| 6 | 2026-06-01 | Stripe | Company Strategy & Operations | 4.0/5 | Applied | ✅ | [6](reports/6-stripe.md) | tracked | ${url} |`,
    ]);
    // same company+role, but NO url on the addition → must not seize the known posting's row
    addTsv(env, '7-stripe.tsv', ['7', '2026-06-25', 'Stripe', 'Company Strategy & Operations', 'Evaluated', '4.5/5', '❌', '[7](reports/7-stripe.md)', 'different posting']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 2, 'inserts a new row instead of clobbering the URL-bearing one');
    const orig = rows.find(r => r.includes('[6]') || r.includes('| 6 |'));
    assert.ok(orig && orig.includes('Applied') && orig.includes('✅') && orig.includes('4.0/5'), 'original Applied row untouched');
  } finally { cleanup(env); }
});

ok('buildRow round-trips a Location + URL layout (COLMAP-driven)', () => {
  const env = makeEnv();
  try {
    const H = '| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes | URL |';
    const S = '|---|---|---|---|---|---|---|---|---|---|---|';
    const url = 'https://snapchat.wd1.myworkdayjobs.com/snap/job/LA/Sr_R1';
    writeFileSync(env.tracker, ['# T', '', H, S,
      `| 8 | 2026-06-01 | Snap | Sr Specialist, S&O | Los Angeles | 3.8/5 | Interview | ✅ | [8](reports/8-snap.md) | n | ${url} |`, ''].join('\n'));
    addTsv(env, '8-snap.tsv', ['8', '2026-06-25', 'Snap', 'Sr Specialist, S&O', 'Evaluated', '4.0/5', '❌', '[8](reports/8-snap.md)', 're-eval', url]);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].split('|').length, H.split('|').length, 'same column count as header (no misalignment)');
    assert.ok(rows[0].includes('Los Angeles'), 'Location preserved across the re-eval');
    assert.ok(rows[0].includes('4.0/5') && rows[0].includes('Interview') && rows[0].includes('✅'), 'LWW score, status kept, PDF kept');
  } finally { cleanup(env); }
});

ok('legacy 9-col tracker (no URL column) still merges; URL is dropped, no crash', () => {
  const env = makeEnv();
  try {
    const H = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
    const S = '|---|---|---|---|---|---|---|---|---|';
    writeFileSync(env.tracker, ['# T', '', H, S, ''].join('\n'));
    addTsv(env, '9-acme.tsv', ['9', '2026-06-25', 'Acme', 'Strategy Manager', 'Evaluated', '4.0/5', '❌', '[9](reports/9-acme.md)', 'n', 'https://acme.com/jobs/9']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].split('|').length, H.split('|').length, 'row stays 9-col');
    assert.ok(!/https?:\/\//.test(rows[0]), 'URL dropped (no column to hold it)');
    assert.ok(rows[0].includes('4.0/5') && rows[0].includes('Acme'));
  } finally { cleanup(env); }
});

ok('--backfill-urls resolves a ROOT-relative reports/ link (the P0 regression)', () => {
  const env = makeEnv();
  try {
    writeFileSync(join(env.reportsDir, '13-figma-2026-06-25.md'),
      '# Eval\n**URL:** https://job-boards.greenhouse.io/figma/jobs/13\n');
    // root-relative link (the common real-tracker style), data/ layout
    writeTracker(env, [
      '| 13 | 2026-06-25 | Figma | Strategy & Ops | 3.5/5 | Evaluated | ❌ | [13](reports/13-figma-2026-06-25.md) | n |  |',
    ]);
    runMerge(env, ['--backfill-urls']);
    assert.ok(trackerRows(env)[0].includes('greenhouse.io/figma/jobs/13'), 'root-relative link resolved + url backfilled');
  } finally { cleanup(env); }
});

// ─────────────── aggregator URLs are not requisition identities ───────────────
//
// The four cases below are one controlled contrast: same company, same role
// title, different row and report numbers, so the fuzzy company+role tier is
// the ONLY tier that can fire and the URL pair is the single variable. An
// aggregator re-lists a requisition the employer hosts elsewhere, so a mismatch
// involving one says nothing about whether the rows are the same opening.
function mergeTwoWithUrls(existingUrl, additionUrl, existingStatus = 'Evaluated') {
  const env = makeEnv();
  try {
    writeTracker(env, [
      `| 1 | 2026-06-01 | Acme | Director of Marketing | 4.0/5 | ${existingStatus} | ❌ | [1](reports/1-acme.md) | n |${existingUrl ? ` ${existingUrl} ` : '  '}|`,
    ]);
    const cols = ['2', '2026-06-03', 'Acme', 'Director of Marketing', 'Evaluated', '4.1/5', '❌', '[2](reports/2-acme.md)', 'n'];
    if (additionUrl) cols.push(additionUrl);
    addTsv(env, '2-acme.tsv', cols);
    runMerge(env);
    return trackerRows(env);
  } finally { cleanup(env); }
}

// A merge is not a row count. `rows.length === 1` alone is satisfied just as
// well by merge-tracker SKIPPING the addition outright — the one surviving row
// is then the ORIGINAL, and the case passes while asserting nothing about the
// behaviour it exists to pin. The addition's own score and report link are what
// only a real merge can produce, so assert those too. Cells are read by index
// rather than searched for in the row: `2-acme.md` sitting in the Notes cell
// would satisfy a row-wide match and mean nothing.
function assertMerged(rows, why) {
  assert.equal(rows.length, 1, `${why}: expected the row to be UPDATED, got ${rows.length} rows (duplicate)`);
  const cells = rows[0].split('|').map(s => s.trim());
  assert.equal(cells[5], '4.1/5',
    `${why}: merged row must carry the ADDITION's score 4.1/5, not the original's 4.0/5 — a skipped addition also leaves exactly one row`);
  // Substring, not equality: merge-tracker rewrites the link relative to the
  // tracker's own directory, so this reads `[2](../reports/2-acme.md)` here.
  assert.ok(cells[8].includes('2-acme.md'),
    `${why}: merged row must carry the addition's report link 2-acme.md, got ${cells[8]}`);
}

ok('two Jobspresso listings stay TWO rows; one listing stays ONE row', () => {
  // A Jobspresso listing is /job/{slug}/. Two listings at one title differ only
  // in the slug, so without that identity a fuzzy title match folds them.
  assert.equal(mergeTwoWithUrls(
    'https://jobspresso.co/job/director-of-marketing-acme/',
    'https://jobspresso.co/job/director-of-marketing-acme-2/').length, 2, 'two slugs are two listings');
  assertMerged(mergeTwoWithUrls(
    'https://jobspresso.co/job/director-of-marketing-acme-2/',
    'https://www.jobspresso.co/job/director-of-marketing-acme-2'), 'same slug');
});

ok('aggregator vs aggregator: one requisition, two boards, stays ONE row', () => {
  const rows = mergeTwoWithUrls(
    'https://www.linkedin.com/jobs/view/4001',
    'https://www.indeed.com/viewjob?jk=abc123');
  assertMerged(rows, 'one requisition re-listed on two aggregator boards');
});

ok('aggregator vs employer board: same requisition, stays ONE row', () => {
  const rows = mergeTwoWithUrls(
    'https://www.linkedin.com/jobs/view/4001',
    'https://boards.greenhouse.io/acme/jobs/7001');
  assertMerged(rows, 'aggregator vs employer board, same requisition');
});

// The domains list is only as good as its coverage of the boards this repo
// actually scans. It named thirteen hosts that no provider emits, so every row
// arriving through scan then pipeline then evaluate still hit #3652. These two
// pin the scanner's own multi-employer boards, keyed on hosts that
// providers/remoteok.mjs, providers/himalayas.mjs and providers/remotive.mjs
// really produce.
ok('scanner board vs scanner board: one requisition on two of our own boards stays ONE row', () => {
  const rows = mergeTwoWithUrls(
    'https://remoteok.com/remote-jobs/4001',
    'https://himalayas.app/jobs/acme-director-of-marketing');
  assertMerged(rows, 'one requisition re-listed on two boards this repo scans');
});

ok('scanner board vs employer board: same requisition, stays ONE row', () => {
  const rows = mergeTwoWithUrls(
    'https://remotive.com/remote-jobs/marketing/director-of-marketing-4001',
    'https://boards.greenhouse.io/acme/jobs/7001');
  assertMerged(rows, 'scanner board vs employer board, same requisition');
});

ok('REGRESSION: two employer-board URLs are still proof of two distinct openings', () => {
  const rows = mergeTwoWithUrls(
    'https://boards.greenhouse.io/acme/jobs/7001',
    'https://boards.greenhouse.io/acme/jobs/7002');
  assert.equal(rows.length, 2, 'employer-controlled URLs still block the fuzzy tier');
});

ok('one Workday posting with and without its /en-US/ locale stays ONE row', () => {
  const rows = mergeTwoWithUrls(
    'https://acme.wd5.myworkdayjobs.com/External/job/Remote-USA/Director-of-Marketing_R123',
    'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-USA/Director-of-Marketing_R123');
  assertMerged(rows, 'one Workday posting as the scanner stores it and as a browser shows it');
});

ok('one Greenhouse posting on boards. and job-boards.greenhouse.io stays ONE row', () => {
  const rows = mergeTwoWithUrls(
    'https://boards.greenhouse.io/acme/jobs/7001',
    'https://job-boards.greenhouse.io/acme/jobs/7001');
  assertMerged(rows, 'one Greenhouse id on its old and current board host');
});

ok('one posting with and without a channel param stays ONE row', () => {
  const WD = 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-USA/Director-of-Marketing_R7001';
  assertMerged(mergeTwoWithUrls(WD, `${WD}?source=LinkedIn`), 'a Workday posting with ?source=LinkedIn');
  const LV = 'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902';
  assertMerged(mergeTwoWithUrls(LV, `${LV}?lever-source%5B%5D=LinkedIn`), 'a Lever posting with lever-source[]');
  const IC = 'https://careers-acme.icims.com/jobs/7001/director-of-marketing/job';
  assertMerged(mergeTwoWithUrls(IC, `${IC}?in_iframe=1`), 'an iCIMS posting with ?in_iframe=1');
  const AB = 'https://jobs.ashbyhq.com/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902';
  assertMerged(mergeTwoWithUrls(AB, `${AB}?utm_source=x&source=LinkedIn`), 'an Ashby posting with a source param');
  assert.equal(mergeTwoWithUrls(WD, `${WD.replace('R7001', 'R7002')}?source=LinkedIn`).length, 2,
    'another Workday requisition with a channel param is still a second row');
});

ok('a re-evaluation of the same report updates the row across a channel param', () => {
  const env = makeEnv();
  try {
    const LV = 'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902';
    writeTracker(env, [
      `| 1 | 2026-06-01 | Acme | Director of Marketing | 4.0/5 | Applied | ❌ | [1](reports/1-acme.md) | n | ${LV} |`,
    ]);
    addTsv(env, '1-acme.tsv', ['1', '2026-06-03', 'Acme', 'Director of Marketing', 'Evaluated', '4.1/5', '❌',
      '[1](reports/1-acme.md)', 're-eval', `${LV}?lever-source=LinkedIn`]);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1, `expected the row to be UPDATED through the report number, got ${rows.length} rows`);
    assert.ok(rows[0].includes('4.1/5'), 're-eval score written through');
  } finally { cleanup(env); }
});

ok('a re-evaluation of the same report updates the row across two spellings of one posting', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Marketing | 4.0/5 | Applied | ❌ | [1](reports/1-acme.md) | n | https://boards.greenhouse.io/acme/jobs/7001 |',
    ]);
    addTsv(env, '1-acme.tsv', ['1', '2026-06-03', 'Acme', 'Director of Marketing', 'Evaluated', '4.1/5', '❌',
      '[1](reports/1-acme.md)', 're-eval', 'https://careers.acme.example/jobs?gh_jid=7001']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1, `expected the row to be UPDATED through the report number, got ${rows.length} rows`);
    assert.ok(rows[0].includes('4.1/5'), 're-eval score written through');
  } finally { cleanup(env); }
});

ok('UNCHANGED: an addition with no URL cannot claim a row whose posting is known', () => {
  const rows = mergeTwoWithUrls('https://www.linkedin.com/jobs/view/4001', '');
  assert.equal(rows.length, 2, 'an absent key stays UNKNOWN, so the unkeyed addition inserts');
});

// ─────────────── a seniority word on one title across two boards ───────────────
//
// The aggregator rule above leaves the fuzzy title match as the only evidence
// for a pair of URLs from two different boards. That match lets "Senior" or
// "Principal" stand on one title alone, because a repost of one opening often
// adds or drops it. With the URL unable to say either way, that leniency folded
// a DIFFERENT posting into the row: the second posting never got a row, its
// evaluation took over the first row's report link or URL, and it sat under
// the first row's Discarded or SKIP status. Across two boards the seniority
// words must agree.
function mergeTitledPair(existing, addition) {
  const env = makeEnv();
  try {
    writeTracker(env, [
      `| 1 | 2026-06-01 | Acme | ${existing.role} | 4.0/5 | ${existing.status ?? 'Evaluated'} | ❌ | [1](reports/1-acme.md) | ${existing.notes ?? 'n'} |${existing.url ? ` ${existing.url} ` : '  '}|`,
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-03', 'Acme', addition.role, 'Evaluated', '4.1/5', '❌',
      '[2](reports/2-acme.md)', 'n', addition.url]);
    runMerge(env);
    return trackerRows(env);
  } finally { cleanup(env); }
}

/** The row numbered `num`, read by its first cell. */
const rowNumbered = (rows, num) => rows.find(r => r.split('|')[1].trim() === String(num));

/** Two rows, with the original row's score, report and URL left as they were. */
function assertKeptApart(rows, existingUrl, why) {
  assert.equal(rows.length, 2, `${why}: expected a second row, got ${rows.length} (the addition was folded in)`);
  const original = rowNumbered(rows, 1);
  assert.ok(original, `${why}: the original row #1 is still there`);
  const cells = original.split('|').map(s => s.trim());
  assert.equal(cells[5], '4.0/5', `${why}: original score kept, got ${cells[5]}`);
  assert.ok(cells[8].includes('1-acme.md'), `${why}: original report link kept, got ${cells[8]}`);
  assert.equal(urlHref(original), existingUrl, `${why}: original URL cell kept`);
}

ok('employer row with a req number vs a Built In row with "Senior" on one title only: TWO rows', () => {
  const workday = 'https://acme.wd5.myworkdayjobs.com/jobs/job/Remote-US/Senior-Technical-Account-Manager_R-000111-1';
  const rows = mergeTitledPair(
    { role: 'Senior Technical Account Manager', status: 'Discarded', notes: 'req R-000111; posting closed', url: workday },
    { role: 'Technical Account Manager', url: 'https://builtin.com/job/technical-account-manager/10000001' });
  assertKeptApart(rows, workday, 'employer vs aggregator, seniority on one side');
});

ok('Jobicy row vs a LinkedIn row with "Principal" on one title only: TWO rows', () => {
  const jobicy = 'https://jobicy.com/jobs/100001-customer-success-manager';
  const rows = mergeTitledPair(
    { role: 'Customer Success Manager', status: 'SKIP', url: jobicy },
    { role: 'Principal Customer Success Manager', url: 'https://www.linkedin.com/jobs/view/4000000001' });
  assertKeptApart(rows, jobicy, 'aggregator vs aggregator, seniority on one side');
});

ok('UNCHANGED: the same seniority on both titles across two boards stays ONE row', () => {
  const rows = mergeTitledPair(
    { role: 'Senior Technical Account Manager', url: 'https://boards.greenhouse.io/acme/jobs/7001' },
    { role: 'Senior Technical Account Manager (Remote)', url: 'https://www.linkedin.com/jobs/view/4001' });
  assertMerged(rows, 'one requisition seen on an aggregator, seniority on both titles');
});

ok('"Sr." on an aggregator and "Senior" on the employer board stay ONE row', () => {
  const rows = mergeTitledPair(
    { role: 'Senior Technical Account Manager', url: 'https://boards.greenhouse.io/acme/jobs/7001' },
    { role: 'Sr. Technical Account Manager', url: 'https://www.linkedin.com/jobs/view/4001' });
  assertMerged(rows, 'an abbreviated seniority word is the same word');
});

ok('a row keyed only by its report\'s URL line is kept apart the same way', () => {
  const env = makeEnv();
  try {
    const employer = 'https://boards.greenhouse.io/acme/jobs/7001';
    writeFileSync(join(env.reportsDir, '1-acme.md'), `# Acme\n**URL:** ${employer}\n`);
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Senior Technical Account Manager | 4.0/5 | Evaluated | ❌ | [1](../reports/1-acme.md) | n |  |',
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-03', 'Acme', 'Technical Account Manager', 'Evaluated', '4.1/5', '❌',
      '[2](reports/2-acme.md)', 'n', 'https://builtin.com/job/technical-account-manager/10000001']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 2, `expected a second row, got ${rows.length} (the addition was folded in)`);
    assert.ok(rowNumbered(rows, 1).includes('| 4.0/5 |'), 'original score kept');
  } finally { cleanup(env); }
});

ok('a row added earlier in the same run is kept apart the same way', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    addTsv(env, '1-acme.tsv', ['1', '2026-06-01', 'Acme', 'Senior Technical Account Manager', 'Evaluated', '4.0/5', '❌',
      '[1](reports/1-acme.md)', 'n', 'https://boards.greenhouse.io/acme/jobs/7001']);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-03', 'Acme', 'Technical Account Manager', 'Evaluated', '4.1/5', '❌',
      '[2](reports/2-acme.md)', 'n', 'https://builtin.com/job/technical-account-manager/10000001']);
    runMerge(env);
    assert.equal(trackerRows(env).length, 2, 'two postings queued in one run stay two rows');
  } finally { cleanup(env); }
});

ok('UNCHANGED: one board with no id extractor, "Senior" on one title only, stays ONE row', () => {
  // Dice has no posting-id rule in url-key.mjs and normalizeUrl keeps `src`, so
  // these two spellings of one posting differ as keys. They are on ONE board,
  // so the seniority check for a pair across two boards does not apply.
  const rows = mergeTitledPair(
    { role: 'Senior Technical Account Manager', url: 'https://www.dice.com/job-detail/acme-tam-0001' },
    { role: 'Technical Account Manager', url: 'https://www.dice.com/job-detail/acme-tam-0001?src=32' });
  assertMerged(rows, 'two URLs on the same aggregator board are not a cross-board pair');
});

ok('UNCHANGED: one LinkedIn job id with "Senior" on one title only stays ONE row', () => {
  const rows = mergeTitledPair(
    // Seven digits: a shorter number after a slug reads as a year, not a job id
    // (lib/linkedin-url.mjs).
    { role: 'Senior Technical Account Manager', url: 'https://www.linkedin.com/jobs/view/4000001' },
    { role: 'Technical Account Manager', url: 'https://www.linkedin.com/jobs/view/senior-technical-account-manager-at-acme-4000001' });
  assertMerged(rows, 'the same aggregator id proves one posting');
});

ok('UNCHANGED: a row with no URL still takes an aggregator re-eval with "Senior" on one title only', () => {
  const rows = mergeTitledPair(
    { role: 'Senior Technical Account Manager', url: '' },
    { role: 'Technical Account Manager', url: 'https://www.linkedin.com/jobs/view/4001' });
  assertMerged(rows, 'an unkeyed row has no URL pair to compare');
});

// ─────────────── which URL the merged row keys on ───────────────
//
// The cases above prove WHETHER an aggregator sighting merges. These pin which
// URL the merged row is left keyed on. The employer URL is canonical, so an
// aggregator sighting of an employer-keyed row must not take over the URL cell:
// it goes to Notes, and the employer URL stays the dedup key.
const notesCell = (row) => row.split('|').map(s => s.trim())[9];

ok('THE BUG (#6621): an aggregator sighting keeps the employer URL as the key', () => {
  const employer = 'https://boards.greenhouse.io/acme/jobs/7001';
  const aggregator = 'https://www.linkedin.com/jobs/view/4001';
  const rows = mergeTwoWithUrls(employer, aggregator, 'Applied');
  assertMerged(rows, 'employer row, aggregator sighting');
  assert.equal(urlHref(rows[0]), employer, 'the employer URL stays in the URL column');
  assert.ok(notesCell(rows[0]).endsWith(`Also listed at ${aggregator}`),
    `the aggregator URL is recorded in Notes, got: ${notesCell(rows[0])}`);
  assert.ok(rows[0].includes('Applied'), 'status is untouched');
});

ok('WHY IT MATTERS: after a sighting, a different employer opening still gets its own row', () => {
  // Re-keyed on LinkedIn, the Applied row reads as UNKNOWN against any employer
  // URL, so a second opening with the same title fuzzy-matched it and rewrote
  // its score, report and URL to the other job, still marked Applied.
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Marketing | 4.0/5 | Applied | ❌ | [1](reports/1-acme.md) | n | https://boards.greenhouse.io/acme/jobs/7001 |',
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-03', 'Acme', 'Director of Marketing', 'Evaluated', '4.1/5', '❌',
      '[2](reports/2-acme.md)', 'n', 'https://www.linkedin.com/jobs/view/4001']);
    runMerge(env);
    addTsv(env, '3-acme.tsv', ['3', '2026-06-05', 'Acme', 'Director of Marketing', 'Evaluated', '3.1/5', '❌',
      '[3](reports/3-acme.md)', 'second opening', 'https://boards.greenhouse.io/acme/jobs/7002']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 2, `the second opening must get its own row, got ${rows.length}`);
    const applied = rows.find(r => r.split('|')[1].trim() === '1');
    assert.equal(urlHref(applied), 'https://boards.greenhouse.io/acme/jobs/7001', 'the Applied row still names the job applied to');
    assert.ok(applied.includes('4.1/5') && applied.includes('Applied'), 'the Applied row is not overwritten by the other opening');
  } finally { cleanup(env); }
});

ok('UNCHANGED: an employer URL replaces an aggregator key', () => {
  const employer = 'https://boards.greenhouse.io/acme/jobs/7001';
  const rows = mergeTwoWithUrls('https://www.linkedin.com/jobs/view/4001', employer);
  assertMerged(rows, 'aggregator row, employer sighting');
  assert.equal(urlHref(rows[0]), employer, 'the row moves to the employer key');
  assert.ok(!notesCell(rows[0]).includes('Also listed at'), 'no sighting note in this direction');
});

ok('an empty URL cell keeps the employer URL from the row\'s report', () => {
  const env = makeEnv();
  try {
    const employer = 'https://boards.greenhouse.io/acme/jobs/7001';
    writeFileSync(join(env.reportsDir, '1-acme.md'), `# Eval\n**URL:** ${employer}\n`);
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Marketing | 4.0/5 | Applied | ❌ | [1](reports/1-acme.md) | n |  |',
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-03', 'Acme', 'Director of Marketing', 'SKIP', '4.1/5', '❌',
      '[2](reports/2-acme.md)', 'n', 'https://www.linkedin.com/jobs/view/4001']);
    runMerge(env);
    const rows = trackerRows(env);
    assertMerged(rows, 'report-keyed row, aggregator sighting');
    // The update replaces the report link, so without this the employer URL
    // the row keyed on through report 1 would be gone from the row entirely.
    assert.equal(urlHref(rows[0]), employer, 'the report\'s employer URL is written into the cell');
  } finally { cleanup(env); }
});

ok('a repeated aggregator sighting is recorded in Notes once', () => {
  const env = makeEnv();
  try {
    const aggregator = 'https://www.linkedin.com/jobs/view/4001';
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Marketing | 4.0/5 | Evaluated | ❌ | [1](reports/1-acme.md) | n | https://boards.greenhouse.io/acme/jobs/7001 |',
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-03', 'Acme', 'Director of Marketing', 'Evaluated', '4.1/5', '❌',
      '[2](reports/2-acme.md)', 'n', aggregator]);
    runMerge(env);
    addTsv(env, '3-acme.tsv', ['3', '2026-06-05', 'Acme', 'Director of Marketing', 'Evaluated', '4.2/5', '❌',
      '[3](reports/3-acme.md)', 'n', aggregator]);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1, `expected one row, got ${rows.length}`);
    assert.ok(rows[0].includes('4.2/5'), 'the second sighting merged too');
    assert.equal(notesCell(rows[0]).split(`Also listed at ${aggregator}`).length - 1, 1,
      `the sighting is noted once, got: ${notesCell(rows[0])}`);
  } finally { cleanup(env); }
});

ok('a sighting already in a Re-eval clause is not noted again', () => {
  // mergeNotes() writes an addition's own Notes as `Re-eval {date} (…): {text}`.
  // When that text is the sighting clause, it is already recorded: in the same
  // update, and in every later one.
  const env = makeEnv();
  try {
    const aggregator = 'https://www.linkedin.com/jobs/view/4001';
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Marketing | 4.0/5 | Evaluated | ❌ | [1](reports/1-acme.md) | n | https://boards.greenhouse.io/acme/jobs/7001 |',
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-03', 'Acme', 'Director of Marketing', 'Evaluated', '4.1/5', '❌',
      '[2](reports/2-acme.md)', `Also listed at ${aggregator}`, aggregator]);
    runMerge(env);
    let rows = trackerRows(env);
    assertMerged(rows, 'employer row, sighting stated in the addition\'s Notes');
    const count = (row) => notesCell(row).split(`Also listed at ${aggregator}`).length - 1;
    assert.equal(count(rows[0]), 1, `same update: noted once, got: ${notesCell(rows[0])}`);
    addTsv(env, '3-acme.tsv', ['3', '2026-06-05', 'Acme', 'Director of Marketing', 'Evaluated', '4.2/5', '❌',
      '[3](reports/3-acme.md)', 'n', aggregator]);
    runMerge(env);
    rows = trackerRows(env);
    assert.equal(rows.length, 1, `expected one row, got ${rows.length}`);
    assert.ok(rows[0].includes('4.2/5'), 'the later sighting merged too');
    assert.equal(count(rows[0]), 1, `later update: still noted once, got: ${notesCell(rows[0])}`);
    assert.equal(urlHref(rows[0]), 'https://boards.greenhouse.io/acme/jobs/7001', 'the employer URL stays the key');
  } finally { cleanup(env); }
});

ok('a sighting is recorded even when an earlier noted URL contains it', () => {
  // Notes are compared by clause, not substring: `…/jobs/view/4001` is inside
  // `…/jobs/view/40010`, and the two are different listings.
  const env = makeEnv();
  try {
    const noted = 'https://www.linkedin.com/jobs/view/40010';
    const aggregator = 'https://www.linkedin.com/jobs/view/4001';
    writeTracker(env, [
      `| 1 | 2026-06-01 | Acme | Director of Marketing | 4.0/5 | Evaluated | ❌ | [1](reports/1-acme.md) | n. Also listed at ${noted} | https://boards.greenhouse.io/acme/jobs/7001 |`,
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-03', 'Acme', 'Director of Marketing', 'Evaluated', '4.1/5', '❌',
      '[2](reports/2-acme.md)', 'n', aggregator]);
    runMerge(env);
    const rows = trackerRows(env);
    assertMerged(rows, 'employer row, a second LinkedIn sighting');
    assert.equal(urlHref(rows[0]), 'https://boards.greenhouse.io/acme/jobs/7001', 'the employer URL stays the key');
    const notes = notesCell(rows[0]);
    assert.ok(notes.includes(`Also listed at ${noted}.`), `the earlier sighting stays, got: ${notes}`);
    assert.ok(notes.endsWith(`Also listed at ${aggregator}`), `the new sighting is recorded, got: ${notes}`);
  } finally { cleanup(env); }
});

ok('a sighting URL that reads as a req number is noted by host, not planted as a req', () => {
  // LinkedIn builds its slug from the posting title, so a "Jr." title yields
  // `/jobs/view/jr-…-4001`, which extractReqNumber() reads as the label `jr`
  // followed by an id. Planted in Notes, it would become this row's req number
  // and block every later fuzzy match against an addition carrying a real one.
  // (The slug's title need not match the TSV role: matching reads the role cell.)
  const aggregator = 'https://www.linkedin.com/jobs/view/jr-data-analyst-at-acme-4001';
  assert.ok(extractReqNumber(`Also listed at ${aggregator}`), 'precondition: the full URL reads as a req number');
  const rows = mergeTwoWithUrls('https://boards.greenhouse.io/acme/jobs/7001', aggregator);
  assertMerged(rows, 'employer row, LinkedIn "Jr." slug sighting');
  assert.equal(urlHref(rows[0]), 'https://boards.greenhouse.io/acme/jobs/7001', 'the employer URL stays the key');
  assert.ok(notesCell(rows[0]).endsWith('Also listed at www.linkedin.com'), `got: ${notesCell(rows[0])}`);
  assert.equal(extractReqNumber(notesCell(rows[0])), null, 'Notes carry no req number');
});

ok('a sighting whose host also reads as a req number is noted without the host', () => {
  // `jobg8.com` reads as the label `job` followed by the id `g8`, so naming the
  // host would plant the same req number the host-only fallback above avoids.
  const aggregator = 'https://www.jobg8.com/jobs/4001';
  assert.ok(extractReqNumber('Also listed at www.jobg8.com'), 'precondition: the host reads as a req number');
  const rows = mergeTwoWithUrls('https://boards.greenhouse.io/acme/jobs/7001', aggregator);
  assertMerged(rows, 'employer row, JobG8 sighting');
  assert.equal(urlHref(rows[0]), 'https://boards.greenhouse.io/acme/jobs/7001', 'the employer URL stays the key');
  assert.ok(notesCell(rows[0]).endsWith('Also listed on an aggregator board'), `got: ${notesCell(rows[0])}`);
  assert.equal(extractReqNumber(notesCell(rows[0])), null, 'Notes carry no req number');
});

// ─────────────── …but the POSTING ID on one aggregator still is ───────────────
//
// "Aggregator on either side → unknown" was too coarse. Two DIFFERENT job IDs
// on the SAME aggregator are not two spellings of one requisition: they are two
// requisitions, and folding them rewrites an Applied row's URL to a posting the
// user never applied to and orphans the report it was applied from — the silent,
// unrecoverable direction merge-tracker exists to avoid. So the evidence is the
// extracted posting ID, not the host: same ID (or none extractable) stays
// UNKNOWN and the fuzzy tier decides, preserving #3652.

ok('THE OVER-MERGE: two different LinkedIn job IDs stay TWO rows, Applied row intact', () => {
  const rows = mergeTwoWithUrls(
    'https://www.linkedin.com/jobs/view/4001',
    'https://www.linkedin.com/jobs/view/4002', 'Applied');
  assert.equal(rows.length, 2, 'two job IDs on one aggregator are two requisitions');
  const applied = rows.find(r => urlCell(r) === 'https://www.linkedin.com/jobs/view/4001');
  assert.ok(applied, 'the posting actually applied to keeps its own URL');
  assert.ok(applied.includes('Applied'), 'its status is untouched');
  assert.ok(applied.includes('1-acme.md'), 'its report is not orphaned');
});

ok('different IDs across the /jobs/view and ?currentJobId= shapes stay TWO rows', () => {
  const rows = mergeTwoWithUrls(
    'https://www.linkedin.com/jobs/view/4001',
    'https://www.linkedin.com/jobs/search/?currentJobId=4002&keywords=marketing');
  assert.equal(rows.length, 2, 'the id is the evidence, not the URL shape it arrived in');
});

ok('slug-vs-id spellings of ONE LinkedIn posting still collapse to ONE row', () => {
  const rows = mergeTwoWithUrls(
    'https://www.linkedin.com/jobs/view/4000001',
    'https://www.linkedin.com/jobs/view/director-of-marketing-at-acme-4000001');
  assertMerged(rows, 'same posting id → not evidence → fuzzy tier decides');
});

ok('uk. vs www. host variants of ONE Indeed posting still collapse to ONE row', () => {
  const rows = mergeTwoWithUrls(
    'https://uk.indeed.com/viewjob?jk=abc123',
    'https://www.indeed.com/viewjob?jk=abc123');
  assertMerged(rows, 'same posting id across regional hosts');
});

ok('two Himalayas postings at one company stay TWO rows, Applied row intact (#4469)', () => {
  // The scanner path: providers/himalayas.mjs emits applicationLink (utm param
  // included). Two different job slugs are two postings, however close the titles.
  const rows = mergeTwoWithUrls(
    'https://himalayas.app/companies/acme/jobs/director-of-marketing?utm_source=api',
    'https://himalayas.app/companies/acme/jobs/director-of-marketing-emea?utm_source=api', 'Applied');
  assert.equal(rows.length, 2, 'two job slugs at one company are two requisitions');
  const applied = rows.find(r => urlHref(r).includes('/jobs/director-of-marketing?'));
  assert.ok(applied && applied.includes('Applied') && applied.includes('1-acme.md'),
    'the posting applied to keeps its URL, status and report');
});

ok('one Himalayas posting with and without the feed\'s utm param still collapses to ONE row', () => {
  const rows = mergeTwoWithUrls(
    'https://himalayas.app/companies/acme/jobs/director-of-marketing',
    'https://himalayas.app/companies/acme/jobs/director-of-marketing?utm_source=api');
  assertMerged(rows, 'same company and job slug → not evidence → fuzzy tier decides');
});

ok('two Jobicy job ids stay TWO rows; one id stays ONE row (#4469)', () => {
  assert.equal(mergeTwoWithUrls(
    'https://jobicy.com/jobs/161691-director-of-marketing',
    'https://jobicy.com/jobs/161692-director-of-marketing').length, 2, 'two feed ids are two postings');
  assertMerged(mergeTwoWithUrls(
    'https://jobicy.com/jobs/161691-director-of-marketing',
    'https://www.jobicy.com/jobs/161691-director-of-marketing/'), 'same feed id');
});

ok('two builtin.com job ids stay TWO rows; one id stays ONE row', () => {
  // The national site puts the job id last, as the city sites do. Before it had
  // an id rule, two requisitions at one title folded into one tracker row.
  assert.equal(mergeTwoWithUrls(
    'https://builtin.com/job/senior-customer-success-manager/3300392',
    'https://builtin.com/job/senior-customer-success-manager/3300417').length, 2, 'two job ids are two postings');
  assertMerged(mergeTwoWithUrls(
    'https://builtin.com/job/senior-customer-success-manager/3300417',
    'https://www.builtin.com/job/senior-customer-success-manager/3300417/'), 'same job id');
});

ok('KNOWN LIMITATION: an unmapped aggregator id shape over-merges two requisitions', () => {
  // This pins today's behaviour; it does not endorse it. JV_1 and JV_2 are two
  // DIFFERENT listings, and with no extractable id they fold into ONE row — the
  // over-merge direction, which loses the second posting. It is accepted here
  // only because the alternative available today is a guessed regex, whose own
  // failure mode is splitting one posting into two rows: the outcome the
  // cross-host gate was rejected for. url-key.mjs extracts only ids it can
  // point at a verified shape for, so the fix is a verified Glassdoor shape,
  // and the workaround meanwhile is the req-id-in-notes rule (#1524). Pinned so
  // that adding that shape is a deliberate change with a failing test behind it
  // rather than a silent behavioural flip.
  const rows = mergeTwoWithUrls(
    'https://www.glassdoor.com/job-listing/director-of-marketing-acme-JV_1.htm',
    'https://www.glassdoor.com/job-listing/director-of-marketing-acme-JV_2.htm');
  assertMerged(rows, 'no id rule for this board yet → fuzzy tier still decides');
});

// ─────────────── a language param on one URL of a pair ───────────────
//
// An ATS that serves every language version of one posting at one URL tells
// them apart by a param (Recruitee `?lang=`, Personio `?language=`). The bare
// URL is the posting's default version, whose language it does not say. So a
// bare URL against one with a param is not proof of two postings — the report
// tiers still match across it — but not proof of one either, so the fuzzy
// company+role tier stays blocked. Two known, different languages are two
// language versions and stay two rows.

ok('a SKIPped bare row does not swallow a new evaluation of the English version', () => {
  const rows = mergeTwoWithUrls(
    'https://acme.recruitee.com/o/director-of-marketing',
    'https://acme.recruitee.com/o/director-of-marketing?lang=en', 'SKIP');
  assert.equal(rows.length, 2, 'the English evaluation gets its own row');
  const skipped = rows.find(r => r.split('|')[1].trim() === '1');
  assert.ok(skipped && skipped.includes('SKIP') && skipped.includes('4.0/5') && skipped.includes('1-acme.md'),
    'the SKIP row is untouched');
});

ok('bare URL vs ?lang= with a new report is not folded by title (both directions)', () => {
  assert.equal(mergeTwoWithUrls(
    'https://acme.recruitee.com/o/director-of-marketing',
    'https://acme.recruitee.com/o/director-of-marketing?lang=de').length, 2, 'bare row, ?lang= addition');
  assert.equal(mergeTwoWithUrls(
    'https://acme.jobs.personio.de/job/7001?language=en',
    'https://acme.jobs.personio.de/job/7001').length, 2, '?language= row, bare addition');
});

ok('two known, different languages of one page stay TWO rows', () => {
  const rows = mergeTwoWithUrls(
    'https://acme.recruitee.com/o/director-of-marketing?lang=de',
    'https://acme.recruitee.com/o/director-of-marketing?lang=en');
  assert.equal(rows.length, 2, 'two language versions of one posting are two rows');
});

ok('a language param does not hide a different page: still TWO rows', () => {
  const rows = mergeTwoWithUrls(
    'https://acme.recruitee.com/o/director-of-marketing',
    'https://acme.recruitee.com/o/head-of-marketing?lang=de');
  assert.equal(rows.length, 2, 'different paths are different postings, whatever the language');
});

ok('a re-evaluation of the same report updates the row across bare URL vs ?lang=', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Marketing | 4.0/5 | Evaluated | ❌ | [1](reports/1-acme.md) | n | https://acme.recruitee.com/o/director-of-marketing?lang=en |',
    ]);
    addTsv(env, '1-acme.tsv', ['1', '2026-06-03', 'Acme', 'Director of Marketing', 'Evaluated', '4.1/5', '❌',
      '[1](reports/1-acme.md)', 're-eval', 'https://acme.recruitee.com/o/director-of-marketing']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1, `expected the row to be UPDATED through the report number, got ${rows.length} rows`);
    assert.ok(rows[0].includes('4.1/5'), 're-eval score written through');
  } finally { cleanup(env); }
});

ok('row with `---` in its URL (Workday slug) stays visible to dedup', () => {
  const env = makeEnv();
  try {
    // Workday URLs encode `&`/spaces as `--`/`---`; the merge must not mistake
    // such a data row for the markdown separator and drop it from existingApps.
    const url = 'https://snapchat.wd1.myworkdayjobs.com/snap/job/LA/Senior-Specialist--Product-Strategy---Operations_R1';
    writeTracker(env, [
      `| 20 | 2026-06-01 | Snap | Senior Specialist, Product S&O | 3.0/5 | Evaluated | ❌ | [20](reports/20-snap.md) | n | ${url} |`,
    ]);
    addTsv(env, '20-snap.tsv', ['20', '2026-06-25', 'Snap', 'Senior Specialist, Product S&O', 'Evaluated', '4.0/5', '❌', '[20](reports/20-snap.md)', 're-eval', url]);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1, 'updated in place, not duplicated, despite --- in the URL');
    assert.ok(rows[0].includes('4.0/5'), 'the row was found and LWW-updated');
  } finally { cleanup(env); }
});

// runMerge spreads process.env and overrides only CAREER_OPS_TRACKER and
// CAREER_OPS_ADDITIONS, so CAREER_OPS_ROOT, CAREER_OPS_DATA_DIR,
// CAREER_OPS_BATCH_STATE and CAREER_OPS_CODE_ROOT leak in from whatever shell
// runs the suite. merge-tracker.mjs:68 says CAREER_OPS_BATCH_STATE exists "used
// by tests", and this suite was the one not using it.
//
// The leak is observable because a batch-state row marked `failed` for a report
// number blocks that TSV from merging at all, by design: the worker's JSON
// status is the authority on whether an offer was really read. So an inherited
// batch-state can make a correct merge fail, for a reason nothing in the
// fixture explains.
ok('the merge ignores a batch-state inherited from the environment', () => {
  const env = makeEnv();
  const canary = join(env.base, '..', `leaked-batch-state-${process.pid}.tsv`);
  const saved = process.env.CAREER_OPS_BATCH_STATE;
  try {
    // Six columns, status 'failed' at index 2 and the report number at index 5,
    // which is the shape loadFailedReportNumbers() reads.
    writeFileSync(canary, ['id\tx\tstatus\tx\tx\treport', 'w1\t-\tfailed\t-\t-\t7'].join('\n'));
    process.env.CAREER_OPS_BATCH_STATE = canary;

    writeTracker(env, []);
    addTsv(env, '7-acme.tsv', ['7', '2026-06-25', 'Acme', 'Head of Marketing', 'Evaluated', '4.0/5', '❌',
      '[7](reports/7-acme-2026-06-25.md)', 'n', 'https://boards.greenhouse.io/acme/jobs/7']);
    runMerge(env);

    const rows = trackerRows(env);
    assert.equal(rows.length, 1, 'the row merged, so the inherited batch-state was not consulted');
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_BATCH_STATE;
    else process.env.CAREER_OPS_BATCH_STATE = saved;
    rmSync(canary, { force: true });
    cleanup(env);
  }
});

// #9097: normalizeUrl drops a fragment that is not a recognized posting
// route, so two hash-routed postings on one board key to the same host root.
// Pass 0 read that shared key as one posting, and a new evaluation renamed and
// relinked the existing row, Applied included, to a different job. A key that
// lost a fragment, or is an index page, now needs the role to agree as well.
const roleCell = (row) => row.split('|').map(s => s.trim())[4];
const statusCell = (row) => row.split('|').map(s => s.trim())[6];
const reportCell = (row) => row.split('|').map(s => s.trim())[8];

ok('#9097: two SPA postings on one host root with different roles stay two rows', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Platform Engineering | 4.3/5 | Applied | ✅ | [1](reports/1-acme-2026-06-01.md) | n | https://careers.acme.example/#/position/101 |',
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-25', 'Acme', 'Senior Data Scientist', 'Evaluated', '3.6/5', '❌',
      '[2](reports/2-acme-2026-06-25.md)', 'n', 'https://careers.acme.example/#/position/202']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 2, `expected 2 rows, got ${rows.length}`);
    const applied = rowNumbered(rows, 1);
    assert.equal(roleCell(applied), 'Director of Platform Engineering', 'the Applied row keeps its role');
    assert.equal(statusCell(applied), 'Applied', 'the Applied row keeps its status');
    assert.equal(reportCell(applied), '[1](reports/1-acme-2026-06-01.md)', 'the Applied row keeps its report link');
  } finally { cleanup(env); }
});

ok('two SPA postings named in the query of a #/jobs/ route stay two rows', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Platform Engineering | 4.3/5 | Applied | ✅ | [1](reports/1-acme-2026-06-01.md) | n | https://careers.acme.example/#/jobs/detail?id=101 |',
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-25', 'Acme', 'Senior Data Scientist', 'Evaluated', '3.6/5', '❌',
      '[2](reports/2-acme-2026-06-25.md)', 'n', 'https://careers.acme.example/#/jobs/detail?id=202']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 2, `expected 2 rows, got ${rows.length}`);
    assert.equal(roleCell(rowNumbered(rows, 1)), 'Director of Platform Engineering', 'the Applied row keeps its role');
    assert.equal(reportCell(rowNumbered(rows, 1)), '[1](reports/1-acme-2026-06-01.md)', 'the Applied row keeps its report link');
  } finally { cleanup(env); }
});

// The second link is another spelling of the first, not another posting.
for (const link of ['#/jobs/detail?id=101&team=a(b)', '#!/job/%64etail/?team=a%28b%29&utm_source=x&id=101']) {
  ok(`the same #/jobs/ link with its id in the query updates its own row under a new title (${link})`, () => {
    const env = makeEnv();
    try {
      writeTracker(env, [
        '| 1 | 2026-06-01 | Acme | Director of Platform Engineering | 4.3/5 | Applied | ✅ | [1](reports/1-acme-2026-06-01.md) | n | https://careers.acme.example/#/jobs/detail?id=101&team=a(b) |',
        '| 2 | 2026-06-02 | Acme | Senior Data Scientist | 4.0/5 | Evaluated | ✅ | [2](reports/2-acme-2026-06-02.md) | n |  |',
      ]);
      addTsv(env, '3-acme.tsv', ['3', '2026-06-25', 'Acme', 'Senior Data Scientist', 'Evaluated', '3.6/5', '❌',
        '[3](reports/3-acme-2026-06-25.md)', 'n', `https://careers.acme.example/${link}`]);
      runMerge(env);
      const rows = trackerRows(env);
      assert.equal(rows.length, 2, `expected 2 rows, got ${rows.length}`);
      assert.match(rowNumbered(rows, 1), /3\.6\/5/, 'the row with this link took the new score');
      assert.equal(reportCell(rowNumbered(rows, 2)), '[2](reports/2-acme-2026-06-02.md)', 'the row without a link keeps its report');
    } finally { cleanup(env); }
  });
}

ok('two roles linked to the same #openings list stay two rows', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Platform Engineering | 4.3/5 | Applied | ✅ | [1](reports/1-acme-2026-06-01.md) | n | https://careers.acme.example/#openings |',
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-25', 'Acme', 'Senior Data Scientist', 'Evaluated', '3.6/5', '❌',
      '[2](reports/2-acme-2026-06-25.md)', 'n', 'https://careers.acme.example/#openings']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 2, `expected 2 rows, got ${rows.length}`);
    assert.equal(roleCell(rowNumbered(rows, 1)), 'Director of Platform Engineering', 'the Applied row keeps its role');
  } finally { cleanup(env); }
});

ok('#9097: a re-evaluation of the same SPA posting still updates its row', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Platform Engineering | 4.3/5 | Evaluated | ❌ | [1](reports/1-acme-2026-06-01.md) | n | https://careers.acme.example/#/position/101 |',
    ]);
    addTsv(env, '9-acme.tsv', ['9', '2026-06-25', 'Acme', 'Director of Platform Engineering', 'Evaluated', '4.5/5', '❌',
      '[9](reports/9-acme-2026-06-25.md)', 'n', 'https://careers.acme.example/#/position/101']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 1, `expected 1 row, got ${rows.length}`);
    assert.match(rows[0], /4\.5\/5/, 'the row took the new score');
  } finally { cleanup(env); }
});

ok('#9097: two roles linked to the same careers index page stay two rows', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Director of Platform Engineering | 4.3/5 | Applied | ✅ | [1](reports/1-acme-2026-06-01.md) | n | https://careers.acme.example/ |',
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-25', 'Acme', 'Senior Data Scientist', 'Evaluated', '3.6/5', '❌',
      '[2](reports/2-acme-2026-06-25.md)', 'n', 'https://careers.acme.example/']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 2, `expected 2 rows, got ${rows.length}`);
    assert.equal(roleCell(rowNumbered(rows, 1)), 'Director of Platform Engineering', 'the Applied row keeps its role');
  } finally { cleanup(env); }
});

ok('a similar title does not join two SPA postings that differ after the #', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Senior Data Engineer | 4.3/5 | Applied | ✅ | [1](reports/1-acme-2026-06-01.md) | n | https://careers.acme.example/#/position/101 |',
    ]);
    addTsv(env, '2-acme.tsv', ['2', '2026-06-25', 'Acme', 'Senior Data Engineer', 'Evaluated', '4.6/5', '❌',
      '[2](reports/2-acme-2026-06-25.md)', 'n', 'https://careers.acme.example/#/position/202']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 2, `expected 2 rows, got ${rows.length}`);
    const applied = rowNumbered(rows, 1);
    assert.equal(statusCell(applied), 'Applied');
    assert.equal(reportCell(applied), '[1](reports/1-acme-2026-06-01.md)', 'the Applied row keeps its report link');
  } finally { cleanup(env); }
});

ok('a re-evaluation finds its own SPA row behind another row with the same title', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [
      '| 1 | 2026-06-01 | Acme | Senior Data Engineer | 4.3/5 | Applied | ✅ | [1](reports/1-acme-2026-06-01.md) | n | https://careers.acme.example/#/position/101 |',
      '| 2 | 2026-06-02 | Acme | Senior Data Engineer | 3.6/5 | Evaluated | ❌ | [2](reports/2-acme-2026-06-02.md) | n | https://careers.acme.example/#/position/202 |',
    ]);
    addTsv(env, '9-acme.tsv', ['9', '2026-06-25', 'Acme', 'Senior Data Engineer', 'Evaluated', '4.6/5', '❌',
      '[9](reports/9-acme-2026-06-25.md)', 'n', 'https://careers.acme.example/#/position/202?utm_source=x']);
    runMerge(env);
    const rows = trackerRows(env);
    assert.equal(rows.length, 2, `expected 2 rows, got ${rows.length}`);
    assert.match(rowNumbered(rows, 1), /4\.3\/5/, 'the other posting keeps its score');
    assert.match(rowNumbered(rows, 2), /4\.6\/5/, 'the evaluated posting took the new score');
  } finally { cleanup(env); }
});
