// Read-only review: do not let an old rejection hide a still-open requisition.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexSearches, decideIndexUse, indexSearchKey, indexStatePath, readIndexState, resolveIndexSetting } from '../lib/career-ops-index.mjs';
import { loadYaml } from '../lib/yaml-document.mjs';
import { parsedScanHistory } from '../lib/scan-history-columns.mjs';
import { normalizeCompanyName } from '../invite-match.mjs';
import { parseTrackerRow, resolveColumns } from '../tracker-parse.mjs';
import { pageLog } from './page-check.mjs';
import {
  APPLICATIONS_PATH, buildEmploymentTypeFilter, buildLocationFilter, buildTitleFilter,
  DATA_ROOT, PIPELINE_PATH, PORTALS_PATH, SCAN_HISTORY_PATH, seenJobKey,
} from '../scan.mjs';

const config = loadYaml(readFileSync(PORTALS_PATH, 'utf8'));
const titleOK = buildTitleFilter(config.title_filter);
const typeOK = buildEmploymentTypeFilter(config.employment_type_filter);
const locationOK = buildLocationFilter(config.location_filter);
const hkDay = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong' }).format(date);
const today = hkDay(new Date());
const lines = path => readFileSync(path, 'utf8').trim().split(/\r?\n/);
const data = name => lines(join(DATA_ROOT, 'data', name)).slice(1).map(s => s.split('\t'));
// Ignore single-employer rescans. Date-only publication on the previous sweep
// day could have been after 05:00; never count that as a confirmed miss.
const sweeps = data('scan-runs.tsv').filter(([, status, companies, boards]) =>
  status === 'completed' && Number(companies) > 1 && Number(boards) > 0);
const previousDay = sweeps.map(([stamp]) => hkDay(new Date(stamp))).filter(day => day < today).at(-1);
const latest = sweeps.at(-1)?.[0];
const sources = [...config.tracked_companies, ...config.job_boards];
const active = sources.filter(s => s.enabled !== false);
const health = data('portal-health.tsv');
const sweepStamp = health.findLast(([stamp]) => stamp <= latest)?.[0];
const states = new Map(health.filter(([stamp]) => stamp === sweepStamp).map(([, name, status]) => [name, status]));
// Preserve the full-sweep verdict separately from subsequent company retries.
const retries = new Map();
for (const [stamp, name, status] of health) {
  if (stamp > latest && hkDay(new Date(stamp)) === today) retries.set(name, { name, status, stamp });
}
if (retries.size) console.error(JSON.stringify({ retries: [...retries.values()] }));
const pages = existsSync(pageLog) ? lines(pageLog) : [];
for (const [code, name] of [['HKSTP', 'HKSTP Talent Pool'], ['HimalayasHK', 'Himalayas HK and Worldwide']]) {
  if (states.get(name) !== 'reachable') continue;
  const evidence = pages.findLast(line => {
    const [stamp, source] = line.split(' ');
    const age = Date.parse(latest) - Date.parse(stamp);
    return source === code && age >= 0 && age < 30 * 60 * 1000 && stamp > (sweeps.at(-2)?.[0] || '');
  });
  if (evidence) console.error(evidence);
  if (!evidence || !evidence.includes(' complete ')) states.set(name, evidence ? 'partial' : 'unverified');
}
const gaps = active.filter(s => states.get(s.name) !== 'reachable').map(s => [s.name, states.get(s.name) || 'not-scanned']);
// A disabled source is still a hole in coverage. Previously only active
// sources entered `gaps`, so the five JobsDB queries (auth failure since
// 2026-12-07) vanished from the report. Keep names in `disabled` for existing
// consumers and add last status/last reachable evidence separately.
const disabledSources = sources.filter(s => s.enabled === false).map((s) => {
  let last = null;
  let lastReachable = null;
  for (const [stamp, name, status] of health) {
    if (name !== s.name) continue;
    last = { stamp, status };
    if (status === 'reachable') lastReachable = { stamp, status };
  }
  return {
    name: s.name,
    reason: 'enabled=false in portals.yml',
    lastStatus: last?.status || 'never-scanned',
    lastErrorAt: last && last.status !== 'reachable' ? last.stamp : null,
    lastReachableAt: lastReachable?.stamp || null,
  };
});
// Map is deliberately absent from portal-health.tsv. A saved cursor means
// there are unread pages, not that a role was published on the cursor date.
const index = readIndexState(DATA_ROOT);
const mapEnabled = decideIndexUse({ setting: resolveIndexSetting(config).setting, stored: index.consent, interactive: false }).use;
if (mapEnabled) {
  const plan = buildIndexSearches(config, { firstSeenSince: '' });
  const { searches, notSent, coverage } = plan;
  const progress = searches.map(s => index.searches?.[indexSearchKey(s)]);
  const modified = statSync(indexStatePath(DATA_ROOT), { throwIfNoEntry: false })?.mtimeMs;
  const current = modified > (Date.parse(sweeps.at(-2)?.[0]) || 0) && modified <= Date.parse(latest);
  const storedEntries = Object.values(index.searches || {});
  const cursors = storedEntries.filter(p => p?.cursor).length;
  const storedCount = storedEntries.length;
  const uncoveredKeywords = Math.max(0, coverage.totalCandidates - storedCount);
  const behind = progress.filter(p => !p?.since || p.since !== index.lastBuiltAt).length;
  const status = !current || !progress.some(Boolean) ? 'unverified'
    : cursors || behind || uncoveredKeywords > 0 ? 'partial' : 'saved';
  if (status !== 'saved') gaps.push(['career-ops Map', status]);
  console.error(JSON.stringify({ map: { status, planned: searches.length, notSentThisScan: notSent.length,
    totalCandidates: coverage.totalCandidates, totalKeywords: coverage.totalKeywords,
    batches: coverage.batches, rotationOffset: coverage.rotationOffset,
    storedSearches: storedCount, uncoveredKeywords, cursors, lastCatalog: index.lastBuiltAt || null } }));
}
console.error(JSON.stringify({ today, previousDay, latest, stale: !latest || hkDay(new Date(latest)) !== today,
  active: active.length, disabled: sources.filter(s => s.enabled === false).map(s => s.name),
  disabledSources,
  disabledGaps: disabledSources.map(d => [d.name, `disabled:${d.lastStatus}`]),
  gaps,
  allGaps: [...gaps, ...disabledSources.map(d => [d.name, `disabled:${d.lastStatus}`])] }));

const history = parsedScanHistory(readFileSync(SCAN_HISTORY_PATH, 'utf8'));
const pending = new Set([...readFileSync(PIPELINE_PATH, 'utf8')
  .matchAll(/^- \[ \] (https?:\/\/\S+)/gm)].map(m => seenJobKey(m[1])));
const companyKey = name => normalizeCompanyName(name).replace(/ (?:hk|hong kong)$/, '')
  .replace(/^qube research and$/, 'qrt').replace(/^pccw hkt$/, 'hkt pccw');
const roleKey = s => s.normalize('NFKC').toLowerCase().replace(/&/g, ' and ')
  .replace(/\s*\(analyst entry[- ]level\)$/, '')
  .replace(/\b(fresh grad(?:uate)? hire|fresh grad(?:uate)?)\b/g, 'graduate')
  .replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();
const tracker = lines(APPLICATIONS_PATH);
const columns = resolveColumns(tracker);
const tracked = tracker.map(line => parseTrackerRow(line, columns)).filter(Boolean);
const first = new Map();
const accepted = new Map();
for (const row of history) {
  const id = seenJobKey(row.url);
  row.id = id;
  if (!first.has(id) || first.get(id).first_seen > row.first_seen) first.set(id, row);
  if (row.status === 'added' && !accepted.has(id)) accepted.set(id, row);
}
const manual = process.argv.includes('--manual');
// The routine supplies review data through stdin, never a second tracker on disk.
const reviews = new Map();
if (!manual && process.argv.includes('--reviewed')) {
  for (const review of JSON.parse(readFileSync(0, 'utf8'))) reviews.set(seenJobKey(review.job_key), review);
}
const rows = manual ? JSON.parse(readFileSync(0, 'utf8')).map(r => ({ ...r, status: 'manual', first_seen: today })) : history;
const groups = new Map();
const shadow = new Map();
let staleLocations = 0;
for (const row of rows) {
  const { url, company, title, location, status } = row;
  if (!['added', 'skipped_title', 'skipped_location', 'skipped_age', 'manual'].includes(status)) continue;
  const id = manual ? seenJobKey(url) : row.id;
  const queued = status === 'added' && pending.has(id);
  if (!manual && !queued && (status === 'added' || accepted.has(id))) continue;
  if (!manual && !typeOK(row.employment_type)) continue;
  const hkLocation = /Hong[ -]?Kong|\bHKG?\b|香港|九龍|新界|Kowloon/i.test(location || '');
  const local = hkLocation || url.includes('talentjobseeker.hkstp.org/');
  const signal = /cyber|security|threat|fraud|identity|audit|technology risk|digital risk|assurance|privacy|resilien|graduate|2027|\bAI\b|LLM|machine learning|network|安全|風險|智能|校招/i.test(title);
  const place = locationOK(location, url, title, row);
  if (!manual && !place && !local && !/APAC|worldwide|Asia Pacific|Greater China/i.test(location)) {
    if (queued) staleLocations++;
    continue;
  }
  const match = titleOK(title);
  if (!manual && (!place || !match)) {
    // Independent holdout: include hard vetoes and even some non-keyword
    // HK titles, otherwise an over-strict production rule audits itself.
    if ((signal || local) && !/\b(intern(ship)?|summer analyst|part[ -]time|senior|director|vp|head|principal)\b|實習|兼职|兼職|实习/i.test(title)) {
      shadow.set(id, { company, title, location, url, status, firstSeen: row.first_seen, signal, local, place, match });
    }
    continue;
  }
  const key = `${companyKey(company)}|${roleKey(title)}`;
  const prior = first.get(id) || row;
  const review = reviews.get(id);
  const posted = review?.posted_on || row.posted_at || accepted.get(id)?.posted_at || prior.posted_at || null;
  const firstSeen = prior.first_seen;
  const timing = !posted || !previousDay || posted > today ? 'unknown'
    : posted < previousDay ? 'older' : posted === previousDay ? 'boundary' : 'recent';
  const req = row.requisition_id || accepted.get(id)?.requisition_id || prior.requisition_id || URL.parse(url)?.searchParams.get('jobId');
  const trackerMatches = tracked.filter(t => companyKey(t.company) === companyKey(company)).map(t => {
    const sameTitle = roleKey(t.role) === roleKey(title);
    const byId = !!(req && String(req).length >= 5 && t.role.includes(`(${req})`));
    const byUrl = !!t.url && seenJobKey(t.url) === id;
    const basis = byUrl ? 'url' : byId ? 'req' : sameTitle ? 'title' : 'company-only';
    return { row: t.num, date: t.date, status: t.status, role: t.role, sameTitle, basis };
  });
  const knownSince = [firstSeen, row.known_since, review?.first_seen, review?.reported_on, ...trackerMatches
    .filter(t => t.basis === 'url' || t.basis === 'req').map(t => t.date)]
    .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()[0];
  if (!groups.has(key)) groups.set(key, new Map());
  const source = row.portal || prior.portal;
  const mapPlaceCheck = source === 'career-ops-index-api' && !hkLocation;
  groups.get(key).set(id, { status, company, title, location, url, posted, firstSeen, knownSince,
    firstQueued: accepted.get(id)?.first_seen || null, timing, observed: row.first_seen,
    source, req: req || undefined, previousStatus: prior.status,
    ...(mapPlaceCheck && { mapPlaceCheck: location ? 'verify-HK-eligibility' : 'missing-location' }),
    ...(review && { reportedOn: review.reported_on, outcome: review.outcome, nextCheck: review.next_check }),
    ...(manual && { inHistory: first.has(id), match, place, type: typeOK(row.employment_type), jdSignal: row.jdSignal }),
    ...(trackerMatches.length && { trackerMatches }) });
}
const counts = { staleLocations, groups: groups.size, pending: 0, review: 0,
  queuedToday: 0, firstSeenToday: 0, previouslyFiltered: 0, mapPlaceChecks: 0, timing: {} };
const holdout = process.argv.includes('--shadow');
const summary = process.argv.includes('--summary');
for (const [key, roles] of groups) {
  const entries = [...roles.values()];
  for (const job of entries) {
    counts[job.status === 'added' ? 'pending' : 'review']++;
    if (job.mapPlaceCheck) counts.mapPlaceChecks++;
    if (job.status === 'added' && job.observed === today) {
      counts.queuedToday++;
      if (job.firstSeen === today) counts.firstSeenToday++;
      // A new URL can also have failed the first sweep earlier today.
      if (job.previousStatus.startsWith('skipped_')) counts.previouslyFiltered++;
      counts.timing[job.timing] = (counts.timing[job.timing] || 0) + 1;
    }
  }
  const due = entries.some(j => j.observed === today);
  const trackerReview = entries.some(j => j.trackerMatches?.some(t => t.basis !== 'company-only'));
  if (!summary && !holdout && (process.argv.includes('--map-location') ? entries.some(j => j.mapPlaceCheck) :
    manual || (process.argv.includes('--today') ? due :
      process.argv.includes('--pending') || entries.some(job => job.status !== 'added')))) {
    console.log(JSON.stringify({ key, trackerReview, entries }));
  }
}
if (holdout) {
  const day = Date.parse(today) / 86400000;
  const buckets = [[], [], []];
  for (const job of shadow.values()) buckets[job.signal ? (job.local ? 0 : 1) : 2].push(job);
  for (const bucket of buckets) {
    const fresh = bucket.filter(j => j.firstSeen === today && j.signal && j.local);
    const rest = bucket.filter(j => !fresh.includes(j));
    const sample = Array.from({ length: Math.min(10, rest.length) }, (_, i) => rest[(day * 10 + i) % rest.length]);
    for (const job of [...fresh, ...sample]) console.log(JSON.stringify(job));
  }
  console.error(JSON.stringify({ shadowPools: buckets.map(b => b.length) }));
}
console.error(JSON.stringify(counts));
