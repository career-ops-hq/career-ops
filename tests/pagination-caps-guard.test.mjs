// Guard: no provider ends pagination on a fixed count.
//
// A page or job cap (MAX_PAGES, MAX_JOBS, a `max_pages` default) silently cut
// every board bigger than the constant: SuccessFactors stopped a board at 40
// pages while it was still returning new postings. providers/_paginate.mjs is
// the one loop that ends a walk on proof of the board's end; a provider that
// paginates must use it.
//
// This test fails when a provider outside NOT_YET_MIGRATED (and the named
// non-English boards in NON_ENGLISH_OUT_OF_SCOPE) mentions a cap
// identifier, so a new provider cannot add one. It also fails when a provider
// on the list no longer does, so the list only shrinks: migrate a provider,
// then delete its line.
//
// A second check closes the gap a name check leaves: a provider that stops on
// its first page's size (or any count) and labels the result with a cap
// reason ('page-cap', 'job-cap', 'page-budget') fails too, whatever its
// constants are called. Any quoted cap reason on a code line counts: a
// markTruncated(jobs, 'page-cap') call, a `truncated = { reason: 'job-cap' }`
// literal, or a variable later passed to markTruncated.
//
// A last check fails a provider that rethrows walk.error: paginate() already
// throws a failure with nothing read, so a rethrow only discards the pages a
// later failure left behind.
//
// What it does not catch: a cap under another name (`for (let i = 0; i < 40;
// i++)`, `LIMIT`, `while (offset < 5000)`) that is either silent or labelled
// with a reason outside CAP_REASON_RE (e.g. joinup's 'first-page-only': it
// reads only the server-rendered first page because no paging route is known), a
// reason built at run time, or a migrated provider that ends a walk on its
// own count inside fetchPage. tests/providers/_paginate.test.mjs
// pins the helper's end rules; each migrated provider's own test pins a fake
// board bigger than its old cap.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';

const CAP_RE = /\b(?:[A-Z_]*MAX_(?:PAGES|JOBS|RESULTS|POSTINGS|OFFSET|ITEMS|ROWS)[A-Z_]*|max_?pages|max_?jobs|maxPages|maxJobs)\b/;
// A truncation reason that names a count the provider chose to stop at.
const CAP_REASON_RE = /(['"`])(?:page-cap|job-cap|item-cap|page-budget)\1/;

// Providers that still end pagination on a count (tracked follow-up: migrate
// each to providers/_paginate.mjs, with a fake board bigger than its old cap).
const NOT_YET_MIGRATED = new Set([
]);

// Out of scope of the migration (#9386): each of these reads a board or an
// employer site that publishes in a language other than English, and keeps the
// paging loop it had. Only the checks below are lifted, only for these files,
// and the list is exact: a file that no longer trips one must be removed.
const NON_ENGLISH_OUT_OF_SCOPE = new Set([
  'aldi-nord.mjs',
  'alibaba.mjs',
  'careerviet.mjs',
  'computrabajo.mjs',
  'deutschebahn.mjs',
  'feishu-jobs.mjs',
  'gupy.mjs',
  'hecklerkoch.mjs',
  'itjobbank.mjs',
  'itjobs.mjs',
  'jobindex.mjs',
  'jobscz.mjs',
  'kariyer.mjs',
  'magneto.mjs',
  'meituan.mjs',
  'mokahr.mjs',
  'netempregos.mjs',
  'occ.mjs',
  'platsbanken.mjs',
  'pracecz.mjs',
  'senjob.mjs',
  'tencent.mjs',
  'vdab.mjs',
  'yourator.mjs',
]);

// Sources whose per-scan budget is not a truncation: the read stops, but each
// search keeps its cursor and the next scan resumes there, so no posting is
// lost. Each entry names the resume evidence the guard requires in that file;
// if the resume path goes, the exemption stops applying and the guard fails.
const RESUMES_ACROSS_SCANS = new Map([
  // career-ops's own shared index (the Map): a 4-page / 24-request budget per
  // scan keeps the shared server well inside its rate limit; indexRead.searches
  // carries each search's cursor, and lib/career-ops-index.mjs resumes from it.
  ['career-ops-index.mjs', /progress\[walk\.i\] = \{ done: false, cursor: parsed\.nextCursor \}/],
]);
const resumeBroken = [...RESUMES_ACROSS_SCANS].filter(([f, re]) => !re.test(readFileSync(join(ROOT, 'providers', f), 'utf8'))).map(([f]) => f);

const dir = join(ROOT, 'providers');
const offenders = [];
const exemptHits = new Set();
const stale = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== '_paginate.mjs').sort()) {
  const code = readFileSync(join(dir, file), 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l));
  // ctx.maxPages is the health-probe hint (verify-portals asks for one page),
  // not a cap; the helper reads it, and a provider may check it to skip extras.
  // aliasLimits(entry, { pages: entry.getro_max_pages }) turns a legacy alias
  // into a reported entry-limit sample, so a line that calls it is not a cap.
  const hit = code.find((l) => !/\baliasLimits\(/.test(l) && CAP_RE.test(l.replace(/\bctx\??\.maxPages\b/g, '')));
  if (hit && NON_ENGLISH_OUT_OF_SCOPE.has(file)) exemptHits.add(file);
  else if (hit && !NOT_YET_MIGRATED.has(file) && !(RESUMES_ACROSS_SCANS.has(file) && !resumeBroken.includes(file))) offenders.push(`${file}: ${hit.trim()}`);
  if (!hit && NOT_YET_MIGRATED.has(file)) stale.push(file);
}
const missing = [...NOT_YET_MIGRATED, ...NON_ENGLISH_OUT_OF_SCOPE].filter((f) => !readdirSync(dir).includes(f));

// Cap reasons: no exemption list beyond RESUMES_ACROSS_SCANS. A provider that stops on a count must walk
// with providers/_paginate.mjs instead; a source that serves no more than one
// window reports 'source-window' (it is the source's limit, not a cap).
const capReasons = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== '_paginate.mjs').sort()) {
  readFileSync(join(dir, file), 'utf8').split('\n').forEach((l, i) => {
    if (/^\s*(?:\/\/|\*|\/\*)/.test(l)) return;
    if (RESUMES_ACROSS_SCANS.has(file) && !resumeBroken.includes(file)) return;
    if (CAP_REASON_RE.test(l) && NON_ENGLISH_OUT_OF_SCOPE.has(file)) { exemptHits.add(file); return; }
    if (CAP_REASON_RE.test(l)) capReasons.push(`${file}:${i + 1}: ${l.trim()}`);
  });
}

if (offenders.length === 0) pass('no provider outside the not-yet-migrated list ends pagination on a count (MAX_PAGES / MAX_JOBS / max_pages)');
else fail(`providers end pagination on a count; walk with providers/_paginate.mjs instead:\n    ${offenders.join('\n    ')}`);
if (stale.length === 0 && missing.length === 0) pass(`not-yet-migrated list is exact (${NOT_YET_MIGRATED.size} providers left)`);
else fail(`remove from NOT_YET_MIGRATED (migrated or deleted): ${[...stale, ...missing].join(', ')}`);
const idle = [...NON_ENGLISH_OUT_OF_SCOPE].filter((f) => !missing.includes(f) && !exemptHits.has(f));
if (idle.length === 0) pass(`every out-of-scope exemption is still needed (${NON_ENGLISH_OUT_OF_SCOPE.size} non-English boards)`);
else fail(`remove from NON_ENGLISH_OUT_OF_SCOPE (no page or job cap left): ${idle.join(', ')}`);
if (capReasons.length === 0) pass("no provider marks a board truncated with a cap reason ('page-cap' / 'job-cap' / 'page-budget')");
else fail(`providers label a count-based stop as a cap; walk with providers/_paginate.mjs (or report 'source-window' for a one-window source):\n    ${capReasons.join('\n    ')}`);
if (resumeBroken.length === 0) pass(`every resume-across-scans exemption still saves its cursor (${RESUMES_ACROSS_SCANS.size})`);
else fail(`exempt as resuming across scans, but the cursor-saving line is gone: ${resumeBroken.join(', ')}`);

// The raw-row contract (providers/_paginate.mjs): progress and the 'empty' end
// are judged on `rows`, the source rows as returned. A walk that defaults a
// missing row list to [] turns a changed envelope or markup into an empty,
// "complete" board, which is the defect this contract exists to prevent.
// paginate() itself refuses `ids`/`onError` and a missing rowId at run time;
// this catches the default that run time cannot see.
const ROWS_DEFAULT_RE = /\brows\s*:\s*[^,}\n]*(?:\?\?|\|\|)\s*\[\s*\]/;
const rowsDefaults = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== '_paginate.mjs').sort()) {
  const code = readFileSync(join(dir, file), 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l));
  for (const l of code) if (ROWS_DEFAULT_RE.test(l)) rowsDefaults.push(`${file}: ${l.trim()}`);
}
if (rowsDefaults.length === 0) pass('no paginated provider defaults a missing row list to [] (a malformed page is a failed page, not an empty board)');
else fail(`providers default a missing row list to [], hiding a malformed page as the board's end:\n  ${rowsDefaults.join('\n  ')}`);


// paginate() rethrows a first-page or probe failure itself; what it returns
// beside walk.error are pages already read. Throwing them away for one bad
// later page is the defect; malformedPage()/parsePage() name such a page instead.
const RETHROWS_WALK_ERROR = new Map([
  // Only under a health probe.
  ['google.mjs', /if \(probing\) throw walk\.error/],
]);
const rethrows = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== '_paginate.mjs').sort()) {
  const lines = readFileSync(join(dir, file), 'utf8').split('\n').filter((l) => /\bthrow walk\.error\b/.test(l));
  for (const l of lines) if (!RETHROWS_WALK_ERROR.get(file)?.test(l)) rethrows.push(`${file}: ${l.trim()}`);
}
if (rethrows.length === 0) pass('no provider discards the pages it read by rethrowing walk.error');
else fail(`providers rethrow walk.error, discarding the pages already read; use malformedPage()/parsePage():\n    ${rethrows.join('\n    ')}`);
