// tests/scan-posting-age-history.test.mjs — max_posting_age_days judges a
// posting on the earliest date scan-history knows for its URL (#8748).
//
// A board that bumps or refreshes a listing gives the same URL a newer
// postedAt. The age filter used to read only that date, and the `skipped_age`
// row an earlier scan wrote is observational (it pins nothing), so the listing
// came back under ## Pending as new. The history already holds the older date:
// its first `posted_at` and its earliest `first_seen`. A listing can't be newer
// than the first day the scanner saw it.
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import {
  buildPostingAgeFilter,
  earliestHistoryDates,
  formatScanHistoryRow,
  historyDayBound,
  isOfferSeen,
  loadDedupSnapshot,
  seenJobKey,
  unrecordedOffers,
} from '../scan.mjs';
import { SCAN_HISTORY_COLUMNS } from '../lib/scan-history-columns.mjs';
import { localToday } from '../lib/local-today.mjs';

console.log('\nscan.mjs — the posting-age filter reads the dates scan-history already holds');

const DAY = 86_400_000;
const HEADER = SCAN_HISTORY_COLUMNS.join('\t');
const NOW = Date.parse('2026-11-20T12:00:00Z');

function check(ok, label, detail = '') {
  if (ok) pass(label); else fail(detail ? `${label}: ${detail}` : label);
}

// ── 1. The filter ───────────────────────────────────────────────────
{
  const filter = buildPostingAgeFilter(30, NOW);
  const fresh = NOW - 2 * DAY;
  const old = NOW - 40 * DAY;

  check(filter.cutoff === NOW - 30 * DAY, 'the filter exposes its cutoff');
  check(buildPostingAgeFilter(undefined, NOW).cutoff === null, 'no max_posting_age_days → no cutoff, nothing to read');
  check(filter(fresh, undefined, old) === false,
    'a fresh postedAt with an older history date outside the window is too old');
  check(filter(fresh, undefined, undefined) === true && filter(old, undefined, undefined) === false,
    'with no history date the filter behaves as before');
  check(filter(fresh, undefined, NOW - DAY) === true,
    'a history date newer than the provider date changes nothing (fresh posting)');
  check(filter(old, undefined, NOW - DAY) === false,
    'a history date newer than the provider date changes nothing (old posting)');
  check(filter(undefined, undefined, NOW - 10 * DAY) === true,
    'a posting with no provider date and a history date inside the window passes');
  check(filter(undefined, undefined, undefined) === true,
    'a posting with no date anywhere still passes');
  check(filter(undefined, 31, undefined) === false && filter(undefined, 30, NOW - DAY) === true,
    'the minAgeDays lower bound (#7514) is unchanged');
  check(buildPostingAgeFilter(undefined, NOW)(fresh, undefined, old) === true,
    'without max_posting_age_days a history date rejects nothing');
}

// ── 2. A history day is read as the latest moment it can end ────────
{
  // first_seen is a local day and posted_at a UTC one: the bound must not be
  // earlier than any instant of that date in any time zone.
  const bound = historyDayBound('2026-11-01');
  check(bound >= Date.parse('2026-11-01T23:59:59-12:00'), 'a history day is not read as earlier than its end at UTC-12');
  check(bound < Date.parse('2026-11-03T00:00:00Z'), 'a history day is not read as a later day');
  check(['', 'x', '2026-02-31', '2026-13-01', '26-11-01', null, undefined].every((d) => Number.isNaN(historyDayBound(d))),
    'a missing or impossible day yields no bound');

  // A posting at the window's edge, whose history row carries the same day as
  // its own date, stays in: the day's bound is later than the posting.
  const edge = NOW - 30 * DAY + 60 * 60 * 1000;
  const sameDay = historyDayBound(new Date(edge).toISOString().slice(0, 10));
  check(buildPostingAgeFilter(30, NOW)(edge, undefined, sameDay) === true,
    'a same-day history row does not push a posting at the edge out of the window');
}

// ── 3. Reading the dates from scan-history lines ─────────────────────
{
  const cutoff = NOW - 30 * DAY;
  const line = (url, firstSeen, status, postedAt) =>
    formatScanHistoryRow({ url, title: 'Engineer', company: 'Acme', location: 'Berlin', source: 'p', postedAt }, firstSeen, status);
  const { add, dates } = earliestHistoryDates(cutoff);
  // A: re-dated; the first posted_at is the old one.
  add(line('https://a.example/jobs/1', '2026-11-18', 'skipped_age', Date.parse('2026-10-01T09:00:00Z')));
  add(line('https://a.example/jobs/1', '2026-11-19', 'added', Date.parse('2026-11-17T09:00:00Z')));
  // B: no posted_at at all; first seen long ago.
  add(line('https://b.example/jobs/2', '2026-09-15', 'skipped_title', undefined));
  // C: a skipped_dup row's posted_at is not this listing's; its first_seen is recent.
  add(line('https://c.example/jobs/3', '2026-11-19', 'skipped_dup', Date.parse('2026-08-01T09:00:00Z')));
  // D: every date inside the window — nothing to keep.
  add(line('https://d.example/jobs/4', '2026-11-10', 'added', Date.parse('2026-11-05T09:00:00Z')));

  check(dates.get(seenJobKey('https://a.example/jobs/1')) === historyDayBound('2026-10-01'),
    'the earliest posted_at across a URL\'s rows is kept');
  check(dates.get(seenJobKey('https://b.example/jobs/2')) === historyDayBound('2026-09-15'),
    'first_seen dates a listing the board never dated');
  check(!dates.has(seenJobKey('https://c.example/jobs/3')),
    'a skipped_dup row\'s posted_at is ignored, as in lib/posting-facts.mjs');
  check(!dates.has(seenJobKey('https://d.example/jobs/4')),
    'a URL whose dates are all inside the window is not kept');
  check(dates.get(seenJobKey('https://a.example/jobs/1/?utm_source=x')) === historyDayBound('2026-10-01'),
    'dates are keyed like the seen set, so a tracking parameter or trailing slash still matches');

  const dir = mkdtempSync(join(tmpdir(), 'scan-age-history-snapshot-'));
  try {
    const file = join(dir, 'scan-history.tsv');
    writeFileSync(file, `${HEADER}\n${line('https://a.example/jobs/1', '2026-11-18', 'skipped_age', Date.parse('2026-10-01T09:00:00Z'))}\n`);
    const paths = { scanHistoryPath: file, pipelinePath: join(dir, 'none.md'), applicationsPath: join(dir, 'none.md') };
    const withAge = loadDedupSnapshot({}, undefined, { ...paths, ageCutoff: cutoff });
    const withoutAge = loadDedupSnapshot({}, undefined, paths);
    check(withAge.historyDates.get(seenJobKey('https://a.example/jobs/1')) === historyDayBound('2026-10-01'),
      'loadDedupSnapshot returns the dates from its single streamed pass');
    check(withoutAge.historyDates.size === 0, 'with no age cutoff the snapshot keeps no dates');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 4. A real scan over a board that re-dated its listing ────────────
const SCANNER_PATH_VARS = [
  'CAREER_OPS_PORTALS',
  'CAREER_OPS_PROFILE',
  'CAREER_OPS_PIPELINE',
  'CAREER_OPS_SCAN_HISTORY',
  'CAREER_OPS_ROOT',
  'CAREER_OPS_DATA_DIR',
];
const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
`;
const URL_8748 = 'https://boards.example.com/redated/8748';
const portalsYaml = ({ maxAge = 30, recheck = null } = {}) => `${maxAge ? `max_posting_age_days: ${maxAge}\n` : ''}${recheck !== null ? `scan_history:\n  recheck_after_days: ${recheck}\n` : ''}title_filter:
  positive:
    - "Engineer"
tracked_companies:
  - name: Fixture Redate
    careers_url: https://boards.example.com/redated
    parser:
      command: node
      script: tests/fixtures/redated-board.mjs
`;

function scanLane({ portals, historyRows = [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-age-history-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), TRACKER);
    if (historyRows.length) writeFileSync(join(dir, 'data', 'scan-history.tsv'), `${HEADER}\n${historyRows.join('\n')}\n`);
    writeFileSync(join(dir, 'portals.yml'), portals);
    const env = { ...process.env };
    for (const name of SCANNER_PATH_VARS) delete env[name];
    const out = execFileSync(NODE, [join(ROOT, 'scan.mjs')], {
      cwd: dir,
      env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: join(dir, 'portals.yml') },
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const pipelineFile = join(dir, 'data', 'pipeline.md');
    const pending = existsSync(pipelineFile) && readFileSync(pipelineFile, 'utf-8').includes(URL_8748);
    const history = readFileSync(join(dir, 'data', 'scan-history.tsv'), 'utf-8');
    return { out, pending, added: history.split('\n').some((l) => l.startsWith(`${URL_8748}\t`) && l.split('\t')[5] === 'added') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The row an earlier scan wrote when the board still dated the posting 40 days ago.
const DAYS_AGO = (n) => localToday(new Date(Date.now() - n * DAY));
const seeded = (status, firstSeenDaysAgo, postedDaysAgo) => formatScanHistoryRow({
  url: URL_8748,
  title: 'Platform Engineer',
  company: 'Fixture Redate',
  location: 'Berlin, Germany',
  source: 'local-parser',
  postedAt: postedDaysAgo === null ? undefined : Date.now() - postedDaysAgo * DAY,
}, DAYS_AGO(firstSeenDaysAgo), status);

try {
  const redated = scanLane({ portals: portalsYaml(), historyRows: [seeded('skipped_age', 8, 40)] });
  check(!redated.pending && !redated.added && /Filtered by age:\s+1 removed/.test(redated.out),
    'a URL skipped for age and later re-dated by its board stays skipped',
    `pending: ${redated.pending}, added row: ${redated.added}`);
} catch (err) {
  fail(`scan over the re-dated fixture failed: ${err.message}`);
}

// A search hit rejected on title was never opened, so it does not show the posting existed.
{
  const row = (portal, status) => formatScanHistoryRow({ url: 'https://jobs.example/1', source: portal, title: 'Clerk', company: 'Acme' }, '2026-09-01', status);
  const dates = (line) => { const ages = earliestHistoryDates(NOW - 30 * DAY); ages.add(line); return ages.dates.size; };
  check(dates(row('websearch-api', 'skipped_title')) === 0, 'a title-rejected search hit dates no posting');
  check(dates(row('greenhouse-api', 'skipped_title')) === 1, 'a title-rejected native posting still does');
  check(dates(row('websearch-api', 'skipped_location')) === 0, 'a location-rejected search hit dates no posting');
  check(dates(row('greenhouse-api', 'skipped_location')) === 1, 'a location-rejected native posting still does');
  const native = [{ url: 'https://jobs.example/1', source: 'greenhouse-api', title: 'Clerk' }];
  check(unrecordedOffers(native, 'skipped_location', row('websearch-api', 'skipped_location')).length === 1,
    'a location-rejected search hit does not stop the native rejection being recorded');
  check(unrecordedOffers(native, 'skipped_location', row('greenhouse-api', 'skipped_location')).length === 0,
    'a recorded native location rejection is not written twice');
}

// ── 5. The same listing under other histories and settings ───────────
// The two decisions main() makes for a re-dated listing, over a history file:
// is the URL already seen, and is it too old. The scan in section 4 is the run
// that wires them together.
{
  const dir = mkdtempSync(join(tmpdir(), 'scan-age-history-verdict-'));
  try {
    const verdict = ({ maxAge = 30, recheck = null, historyRows = [] }) => {
      const file = join(dir, 'scan-history.tsv');
      writeFileSync(file, `${[HEADER, ...historyRows].join('\n')}\n`);
      const ageFilter = buildPostingAgeFilter(maxAge);
      const snapshot = loadDedupSnapshot({ recheckAfterDays: recheck }, undefined, {
        scanHistoryPath: file, pipelinePath: join(dir, 'none.md'), applicationsPath: join(dir, 'none.md'), ageCutoff: ageFilter.cutoff,
      });
      const listing = { url: URL_8748, title: 'Platform Engineer', company: 'Fixture Redate', postedAt: Date.now() - 2 * DAY };
      if (isOfferSeen(listing, snapshot.seen)) return 'seen';
      return ageFilter(listing.postedAt, undefined, snapshot.historyDates.get(seenJobKey(URL_8748))) ? 'new' : 'too old';
    };
    for (const [label, lane, want] of [
      ['a URL with no history is new', {}, 'new'],
      ['an added row inside the recheck window still pins its URL', { recheck: 60, historyRows: [seeded('added', 40, null)] }, 'seen'],
      // The board re-dated it, but the scanner first saw it 40 days ago.
      ['a URL released by recheck_after_days is judged on the day it was first seen', { recheck: 14, historyRows: [seeded('added', 40, null)] }, 'too old'],
      ['removing max_posting_age_days hands the posting back: the skipped_age row pins nothing', { maxAge: null, historyRows: [seeded('skipped_age', 8, 40)] }, 'new'],
    ]) {
      const got = verdict(lane);
      check(got === want, label, `${got}, want ${want}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
