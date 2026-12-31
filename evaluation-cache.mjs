#!/usr/bin/env node
/** Local report-backed public facts cache (#1025); identity belongs to #1030. */
import { readFileSync, readdirSync, existsSync, lstatSync, realpathSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { JSON_SCHEMA } from 'js-yaml';
import { loadYaml } from './lib/yaml-document.mjs';
import { machineSummaryFence, machineSummaryStart } from './lib/machine-summary-section.mjs';
import { canonicalizeTrackerPath, getCareerOpsRoot } from './path-resolver.mjs';
import { acquireTrackerLock, trackerLockDirFor, renameSyncWithRetry } from './tracker-utils.mjs';
import { resolveTrackerPath } from './path-resolver.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { releaseOrWarn } from './lib/dir-lock.mjs';
import { acquireReportLock } from './lib/report-lock.mjs';
import { validateFlags } from './lib/cli-flags.mjs';
import * as identity from './listing-fingerprint.mjs';

export const JOB_FACTS_TTL_MS = 24 * 60 * 60 * 1000;
const LIVENESS_TTL_MS = 5 * 60 * 1000;
const PUBLIC_FIELDS = ['company', 'role', 'advertised_comp', 'reports_to'];
const CACHE_FIELDS = ['schema_version', 'listing_fingerprint', 'captured_at', 'invalidated_at'];
const EXPLICIT_CLOSURE_CODES = new Set(['http_gone', 'expired_url', 'expired_body', 'listing_page', 'peopleforce_not_found']);
const miss = (reason) => ({ status: 'miss', reason });
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// No permissive Date.parse fallback: date-only/local time and normalized invalid
// calendar dates must not accidentally authorize reuse.
function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const n = Date.parse(value);
  return Number.isFinite(n) && new Date(n).toISOString() === (value.length === 20 ? value.replace(/Z$/, '.000Z') : value) ? n : NaN;
}

/**
 * The report's only Machine Summary. Two candidate headings are a miss, not a
 * choice, and the one heading must be the report's own (one pasted inside the
 * archived JD is not).
 */
function machineSummary(markdown) {
  if (typeof markdown !== 'string' || markdown.length > 2_000_000) return null;
  const lines = markdown.split(/(?<=\n)/);
  let fence = null, offset = 0;
  const headings = [];
  for (const line of lines) {
    const mark = line.match(/^ {0,3}(`{3,}|~{3,})(.*)/);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
    } else if (mark) fence = mark[1];
    else if (/^##[ \t]+Machine Summary[ \t]*\r?\n?$/.test(line)) headings.push({ line: offset, end: offset + line.length });
    offset += line.length;
  }
  if (headings.length !== 1 || headings[0].line !== machineSummaryStart(markdown)) return null;
  const block = machineSummaryFence(markdown);
  if (!block) return null;
  const { body: raw, start: rawStart } = block;
  try {
    const summary = loadYaml(raw, { schema: JSON_SCHEMA });
    return isObject(summary) ? { summary, raw, rawStart } : null;
  } catch { return null; }
}

/** Explicit projection only. Never serialize the report, header or private maps. */
function publicFacts(summary) {
  const facts = {};
  for (const field of PUBLIC_FIELDS) {
    const value = summary[field] ?? null;
    if (value !== null && (typeof value !== 'string' || !value.trim() || value.length > 2000)) return null;
    facts[field] = value;
  }
  return facts.company && facts.role ? facts : null;
}

export function extractJobFacts(markdown) {
  const parsed = machineSummary(markdown);
  return parsed ? publicFacts(parsed.summary) : null;
}

function livenessValid(identity, fingerprint, liveness, now) {
  if (!isObject(liveness) || !['active', 'expired', 'uncertain'].includes(liveness.result)) return false;
  const checked = timestamp(liveness.checked_at);
  if (!Number.isFinite(checked) || checked > now || now - checked >= LIVENESS_TTL_MS) return false;
  try {
    // Canonical host/path omit query, so they cannot prove identity (e.g.
    // Greenhouse embed/job_app?token=...). Bind to the independently resolved
    // ATS record of the posting actually checked, using the same #1030 API.
    if (identity.listingKey(liveness.listing_fingerprint) !== identity.listingKey(fingerprint)) return false;
    const context = identity.computeListingFingerprint({ url: liveness.url });
    return !!fingerprint.canonical_host && !!fingerprint.canonical_path &&
      context.canonical_host === liveness.listing_fingerprint.canonical_host &&
      context.canonical_path === liveness.listing_fingerprint.canonical_path &&
      context.canonical_host === fingerprint.canonical_host && context.canonical_path === fingerprint.canonical_path;
  } catch { return false; }
}

function contextFor({ fingerprint, liveness, now }) {
  if (!Number.isFinite(now)) throw new TypeError('now must be a finite timestamp');
  let key;
  try { key = identity.listingKey(fingerprint); }
  catch { return { failure: miss('invalid-identity') }; }
  if (!key) return { failure: miss('partial-identity') };
  if (!livenessValid(identity, fingerprint, liveness, now)) return { failure: miss('liveness-unverified') };
  return { identity, key };
}

// The tracker that owns these reports: <root>/data/applications.md, or the
// CAREER_OPS_TRACKER override. Only its path is used, as the lock key.
function trackerFileFor(reportsDir) {
  // The same canonical tracker identity debrief-sync locks, so the two writers
  // really share one lock: resolveTrackerPath honors a CAREER_OPS_TRACKER
  // override and canonicalizes a path through a symlink.
  const root = dirname(realpathSync(reportsDir));
  const local = join(root, 'data', 'applications.md');
  let tracker;
  try {
    tracker = resolveTrackerPath(root);
  } catch {
    tracker = local;
  }
  // An override can name a tracker in another workspace. Its lock must not be
  // acquired for reports it does not own, so only a tracker of this workspace is
  // used; otherwise the local one is.
  let chosen = tracker;
  try {
    const trackerRoot = dirname(dirname(realpathSync(tracker)));
    if (trackerRoot !== root) chosen = existsSync(local) ? local : tracker;
  } catch {
    // The override points somewhere that does not exist: use the local tracker.
    chosen = existsSync(local) ? local : tracker;
  }
  // The lock key is the canonical path, the same spelling resolveTrackerPath
  // gives the main path: a symlinked or relative fallback must not pick a
  // different lock from the debrief's.
  return canonicalizeTrackerPath(chosen);
}

function reportFiles(reportsDir) {
  try {
    // A report symlink could read or rewrite unrelated user data. Only direct
    // regular Markdown files in the selected reports directory are eligible.
    if (lstatSync(reportsDir).isSymbolicLink()) throw new Error('reports directory must not be a symlink');
    return readdirSync(reportsDir, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
      .map(entry => join(reportsDir, entry.name)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

// The summary fields two writers can each change: debrief-sync records a
// confirmed dealbreaker here, and this module records a closure marker. A write
// that would drop the other's change is refused rather than applied.
export function summaryState(summary) {
  const cache = isObject(summary?.job_facts_cache) ? summary.job_facts_cache : {};
  return JSON.stringify({
    final_decision: summary?.final_decision ?? null,
    hard_stops: Array.isArray(summary?.hard_stops) ? summary.hard_stops : [],
    invalidated_at: cache.invalidated_at ?? null,
    // A changed identity or capture time is a different enrollment, and stamping
    // over it would keep the change from reaching the cache.
    listing_fingerprint: cache.listing_fingerprint ?? null,
    captured_at: cache.captured_at ?? null,
  });
}

const CACHE_BLOCK_RE = /^job_facts_cache:[^\r\n]*(?:\r?\n(?:[ \t]+[^\r\n]*|[ \t]*))*/m;

// stampCacheBlock replaces the cache block and checks the result parses back to
// the summary with the new metadata. Admission runs it as a dry run, so a record
// is admitted only when the invalidation writer can really replace its block.
function stampCacheBlock(raw, summary, meta) {
  const matched = raw.match(CACHE_BLOCK_RE);
  if (!matched) throw new Error('cache metadata must use an unquoted top-level job_facts_cache key');
  // Keep the line ending the block used, so a CRLF report stays CRLF.
  const eol = matched[0].includes('\r\n') ? '\r\n' : '\n';
  const replacement = `job_facts_cache: ${JSON.stringify(meta)}${eol}`;
  const updated = raw.replace(CACHE_BLOCK_RE, () => replacement);
  const reparsed = loadYaml(updated, { schema: JSON_SCHEMA });
  const expected = { ...summary, job_facts_cache: meta };
  if (JSON.stringify(reparsed) !== JSON.stringify(expected)) throw new Error('cache metadata cannot be updated safely');
  return updated;
}

function reportRecord(path, identity, key) {
  try {
    if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()) return null;
    const markdown = readFileSync(path, 'utf8');
    const parsed = machineSummary(markdown);
    const meta = parsed?.summary.job_facts_cache;
    if (!isObject(meta) || meta.schema_version !== 1 || Object.keys(meta).some(k => !CACHE_FIELDS.includes(k))) return null;
    // A record the invalidation writer cannot stamp must not be reused, but its
    // closure marker still counts: dropping it entirely would let an older
    // duplicate produce a hit after this one recorded the listing as closed.
    let stampable = true;
    try {
      stampCacheBlock(parsed.raw, parsed.summary, meta);
    } catch {
      stampable = false;
    }
    if (identity.listingKey(meta.listing_fingerprint) !== key) return null;
    const captured = timestamp(meta.captured_at);
    // An invalid invalidation marker must fail closed, never become 'not invalidated'.
    const invalidated = meta.invalidated_at == null ? null : timestamp(meta.invalidated_at);
    return { path, markdown, parsed, meta, captured, invalidated, stampable, facts: stampable ? publicFacts(parsed.summary) : null };
  } catch (error) {
    if (error.code && error.code !== 'ENOENT') throw error;
    return null;
  }
}

/** Read-only lookup. Call invalidateJobFacts on a confirmed liveness miss. */
export async function lookupJobFacts({ reportsDir = join(getCareerOpsRoot(), 'reports'), fingerprint, liveness, now = Date.now() } = {}) {
  const { identity, key, failure } = contextFor({ fingerprint, liveness, now });
  if (failure) return failure;
  if (liveness.result !== 'active') return miss(`liveness-${liveness.result}`);
  const records = reportFiles(reportsDir).map(path => reportRecord(path, identity, key)).filter(Boolean);
  if (records.some(r => r.invalidated !== null && (!Number.isFinite(r.invalidated) || r.invalidated > now))) return miss('invalid-invalidation');
  const invalidatedAt = Math.max(-Infinity, ...records.map(r => r.invalidated ?? -Infinity));
  if (timestamp(liveness.checked_at) <= invalidatedAt) return miss('liveness-before-invalidation');
  const fresh = records.filter(r => r.facts && Number.isFinite(r.captured) && r.captured <= now &&
    now - r.captured < JOB_FACTS_TTL_MS && r.captured > invalidatedAt)
    .sort((a, b) => b.captured - a.captured);
  if (!fresh.length) return miss('no-fresh-facts');
  const newest = fresh[0];
  return { status: 'hit', payload: {
    schema_version: 1, listing_key: key, captured_at: newest.meta.captured_at, job_facts: newest.facts,
  } };
}

/** Persist tombstones in all matching reports; no separate cache store. */
export async function invalidateJobFacts({ reportsDir = join(getCareerOpsRoot(), 'reports'), fingerprint, liveness, now = Date.now(), beforeStamp = null } = {}) {
  const { identity, key, failure } = contextFor({ fingerprint, liveness, now });
  if (failure) return failure;
  if (liveness.result !== 'expired' || !EXPLICIT_CLOSURE_CODES.has(liveness.code)) {
    throw new TypeError('invalidation requires explicit closure evidence');
  }
  const files = reportFiles(reportsDir);
  if (!files.length) return miss('no-cached-facts');
  // The same lock debrief-sync takes, so no dealbreaker lands while the sweep
  // runs. Commands that do not take it, such as saving application answers, are
  // kept out by each report's own lock, held around its replacement below.
  let lock;
  try {
    lock = await acquireTrackerLock(trackerLockDirFor(trackerFileFor(reportsDir)), { timeoutMs: 5000 });
  } catch (error) {
    // Another writer holds the lock: a retryable refusal, not bad evidence.
    if (error.code === 'LOCK_TIMEOUT') {
      return {
        status: 'busy',
        retryable: true,
        reason: 'another writer holds the tracker lock; retry the invalidation when it clears',
      };
    }
    throw error;
  }
  try {
    const records = reportFiles(reportsDir).map(path => reportRecord(path, identity, key)).filter(Boolean);
    if (!records.length) return miss('no-cached-facts');
    const invalidatedAt = new Date(Math.max(now, ...records
      .map(record => Number.isFinite(record.invalidated) ? record.invalidated : -Infinity))).toISOString();
    // Stamp every duplicate so deleting/archiving one report cannot remove
    // the only closure marker and revive another still-fresh copy.
    let skipped = [];
    const stamped = [];
    // Shared by all reports, because the tracker lock is held while this waits.
    // Once it is used up, a busy report is skipped at once.
    let reportWaitMs = 5_000;
    for (const record of records) {
      // A record whose block cannot be replaced keeps the tombstone it already
      // has; rewriting it would fail the whole sweep, and dropping it would let
      // an older duplicate produce a hit. The closure is then incomplete, and
      // the result says so rather than reporting a clean sweep.
      if (!record.stampable) {
        skipped.push({ path: record.path, reason: 'the cache block cannot be replaced whole, so the copy keeps the closure marker it has' });
        continue;
      }
      const meta = { schema_version: 1, listing_fingerprint: record.meta.listing_fingerprint,
        captured_at: record.meta.captured_at, invalidated_at: invalidatedAt };
      // The identity and capture metadata are taken from the report as it is now,
      // not from the snapshot: a private correction that rewrote the cache block
      // must not have its identity restored, and a correction that nulled the
      // enrollment must not have it put back.
      // Replace only this top-level cache block. The rest of the YAML and the
      // report stay byte-identical, including private comments and formatting.
      // A layout this writer cannot replace safely is a skipped copy, not an
      // abort: the copies stamped before it stay stamped and the result says so.
      try {
        const block = CACHE_BLOCK_RE;
        const raw = record.parsed.raw;
        const matching = raw.match(block);
        if (!matching) throw new Error('cache metadata must use an unquoted top-level job_facts_cache key');
        // Keep the line ending the block used, so a CRLF report stays CRLF.
        const eol = matching[0].includes('\r\n') ? '\r\n' : '\n';
        const replacement = `job_facts_cache: ${JSON.stringify(meta)}${eol}`;
        const updated = raw.replace(block, () => replacement);
        // Reject YAML aliases or unusual layout instead of risking a broader rewrite.
        const reparsed = loadYaml(updated, { schema: JSON_SCHEMA });
        const expected = { ...record.parsed.summary, job_facts_cache: meta };
        if (JSON.stringify(reparsed) !== JSON.stringify(expected)) throw new Error('cache metadata cannot be updated safely');
      } catch (error) {
        skipped.push({ path: record.path, reason: 'the cache block could not be replaced safely' });
        continue;
      }
      const start = record.parsed.rawStart;
      // Another command can change the report before this one has its lock. If it
      // recorded a dealbreaker since this read, writing the copy taken before it
      // would erase the confirmed dealbreaker while leaving its tracker note in
      // place, so the write is refused and the conflict named.
      // The file is read again here, and the report is written from that copy:
      // a prose or private-note edit saved since the lookup read must survive.
      // Test seam: lets a test play the other writer at the moment the stamp is
      // about to land. Production callers never pass it.
      if (beforeStamp) await beforeStamp(record.path);
      let reportLock;
      const asked = Date.now();
      try {
        reportLock = await acquireReportLock(record.path, { timeoutMs: reportWaitMs });
      } catch (error) {
        if (error.code !== 'LOCK_TIMEOUT') throw error;
        skipped.push({ path: record.path, reason: 'another command is changing the report; run it again' });
        continue;
      } finally { reportWaitMs -= Date.now() - asked; }
      try {
        let currentMarkdown;
        try {
          currentMarkdown = readFileSync(record.path, 'utf8');
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          // The report was removed while the sweep ran. That is partial progress,
          // not a failure: the copies already stamped stay stamped.
          skipped.push({ path: record.path, reason: 'the report was removed while the invalidation ran' });
          continue;
        }
        const current = machineSummary(currentMarkdown);
        const currentMeta = current?.summary?.job_facts_cache;
        if (!current || !isObject(currentMeta) || currentMeta.schema_version !== 1
            || Object.keys(currentMeta).some(k => !CACHE_FIELDS.includes(k))) {
          // The cache block was removed or rewritten since the snapshot: this copy
          // is no longer enrolled, so stamping it would restore an enrollment the
          // correction removed.
          skipped.push({ path: record.path, reason: 'the cache block was removed or rewritten while the invalidation ran' });
          continue;
        }
        if (summaryState(current.summary) !== summaryState(record.parsed.summary)) {
          // Some copies are already stamped and this one is not: say which is
          // which, so a caller can tell a clean sweep from a partial one instead
          // of reading a generic failure.
          const skippedPaths = skipped.map(entry => entry.path);
          const remaining = records.map(r => r.path).filter(path => path !== record.path && !stamped.includes(path) && !skippedPaths.includes(path));
          return {
            status: 'invalidated-partial',
            invalidated_at: invalidatedAt,
            stamped,
            not_stamped: [record.path, ...remaining, ...skippedPaths],
            skipped,
            reason: 'another writer changed this report (a dealbreaker or a closure marker) while the invalidation ran; run it again',
          };
        }
        let currentUpdated;
        try {
          currentUpdated = stampCacheBlock(current.raw, current.summary, {
            ...currentMeta,
            invalidated_at: invalidatedAt,
          });
        } catch (error) {
          // The copy changed into a layout this writer cannot replace after the
          // scan: skipped, so the copies stamped before it stay stamped.
          skipped.push({ path: record.path, reason: 'the cache block could not be replaced safely' });
          continue;
        }
        const currentStart = current.rawStart;
        const temp = `${record.path}.${randomUUID()}.tmp`;
        let mode;
        try {
          mode = lstatSync(record.path).mode & 0o777;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          skipped.push({ path: record.path, reason: 'the report was removed while the invalidation ran' });
          continue;
        }
        try {
          writeFileSync(temp, currentMarkdown.slice(0, currentStart) + currentUpdated + currentMarkdown.slice(currentStart + current.raw.length), { flag: 'wx', mode: 0o600 });
          // Reports contain private fit: an atomic rewrite must not widen access.
          chmodSync(temp, mode);
          renameSyncWithRetry(temp, record.path);
          stamped.push(record.path);
        } finally { rmSync(temp, { force: true }); }
      } finally { releaseOrWarn(reportLock); }
    }
    if (skipped.length) {
      return {
        status: 'invalidated-partial',
        invalidated_at: invalidatedAt,
        stamped,
        skipped,
        reason: 'some copies could not be stamped, so the closure is only complete for the copies named in stamped',
      };
    }
    return { status: 'invalidated', invalidated_at: invalidatedAt };
  } finally { lock.release(); }
}

const USAGE = `Usage: node evaluation-cache.mjs --identity FILE --liveness FILE [--reports DIR] [--invalidate]

Read local reports and print strictly allowlisted public job facts as JSON.
--identity FILE  #1030 listing-fingerprint record (JSON)
--liveness FILE  Current {url, listing_fingerprint, result, checked_at} (JSON)
--reports DIR    Defaults to reports/ under the resolved career-ops data root
--invalidate     Record confirmed expired liveness in existing report metadata
--help, -h       Show help

Only a strong identity, active check less than 5 minutes old, and facts less than
24 hours old authorize reuse. No network requests or candidate scoring. Lookup
is read-only; --invalidate updates only the report's job_facts_cache metadata.`;

async function main() {
  const args = process.argv.slice(2);
  validateFlags(args, ['--identity', '--liveness', '--reports', '--invalidate', '--help', '-h'], USAGE,
    { valueFlags: ['--identity', '--liveness', '--reports'], requireOperand: true });
  const { values } = parseArgs({ args, options: {
    identity: { type: 'string' }, liveness: { type: 'string' }, reports: { type: 'string' }, invalidate: { type: 'boolean' },
  } });
  if (!values.identity || !values.liveness) throw new TypeError('--identity and --liveness are required');
  const options = { fingerprint: JSON.parse(readFileSync(values.identity, 'utf8')),
    liveness: JSON.parse(readFileSync(values.liveness, 'utf8')), reportsDir: values.reports };
  const result = await (values.invalidate ? invalidateJobFacts(options) : lookupJobFacts(options));
  console.log(JSON.stringify(result, null, 2));
  // A caller that reads only the exit status has to see that closure is owed:
  // a busy lock wrote no marker, and a partial sweep left copies unstamped.
  if (values.invalidate && (result.status === 'busy' || result.status === 'invalidated-partial')) {
    process.exitCode = 3;
  }
}

if (isMainModule(import.meta.url)) main().catch(() => {
  // Input/report parse errors can contain candidate text: do not echo them.
  console.error('evaluation-cache: invalid input or unavailable report files; see --help');
  process.exitCode = 1;
});
