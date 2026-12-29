/**
 * scan-local-lib.mjs — shared plumbing for local keyword scanners (scan-seek.mjs).
 *
 * Assembles the filtering, deduplication, polite HTTP and run-logging logic
 * from the pieces every other scanner already uses:
 *
 *   - title / location / blacklist / seen-URL decisions: createAdmissionGate
 *     (lib/admission-gate.mjs), whose title filter is title-keywords.mjs's
 *     buildTitleFilter over portals.yml `title_filter`;
 *   - "same role": scan.mjs's companyRoleDedupKey with invite-match.mjs's
 *     normalizeCompanyName as the canonicalizer, checked against the company+role
 *     keys of scan-history, pipeline and tracker (loadDedupSnapshot) and against
 *     the other postings of this run, so a role listed more than once across
 *     sources or queries is admitted once;
 *   - run log: scan.mjs's appendScanRunSummary into data/scan-runs.tsv, the
 *     file stats.mjs reads, written under the same lock.
 *
 * Network access is not done here: scanners fetch through providers/_http.mjs's
 * fetchTextWithRetry (shared timeout, Retry-After-aware back-off on 429/5xx and
 * transient network errors) and pace requests with `sleep` below.
 */

import path from 'node:path';
import { createAdmissionGate } from './lib/admission-gate.mjs';
import { normalizeCompanyName, extractCjkLegalForms } from './invite-match.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { decodeEntities } from './providers/_html-entities.mjs';
import {
  companyRoleDedupKey,
  loadDedupSnapshot,
  appendScanRunSummary,
  resolveDedupIncludeLocation,
} from './scan.mjs';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// normalizeCompanyName strips CJK legal forms into one key, so on its own it
// merges 株式会社ABC with 合同会社ABC — two different legal entities — in the
// dedup space, and an admitted KK role would swallow a later GK one. Keep an
// explicit form in the key: snapshot rows and offers are keyed from raw names
// through the same function, so the marker is consistent on both sides, and a
// bare name keeps its form-free key, which is the pre-CJK-strip behaviour.
const dedupCanonicalizer = (name) => {
  const form = extractCjkLegalForms(name);
  return form ? `${normalizeCompanyName(name)}\u0000${form}` : normalizeCompanyName(name);
};

/** Lowercase, hyphen-separated slug for the SEEK SEO path. */
export function slugify(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Strip tags, decode HTML entities and collapse whitespace.
 *
 * Entities go through the shared decoder (providers/_html-entities.mjs), so
 * `&nbsp;`, hex references and named letters decode here as they do for every
 * other scanner, and a reference to a code point that cannot appear in text
 * (`&#0;`, a lone surrogate) stays as written instead of becoming a control
 * character in the title.
 */
export function decodeHtml(text) {
  const stripped = String(text ?? '')
    .replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? ' ' : tag));
  return decodeEntities(stripped)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Admission gate plus same-role dedup for one run.
 *
 * check(offer) returns null when the posting is admitted, otherwise one of
 * 'seen' | 'blacklisted' | 'title' | 'location' | 'duplicate-role'.
 * 'duplicate-role' means the company+role is already in scan-history, the
 * pipeline or the tracker, or was admitted earlier in this run.
 *
 * @param {object} [options]
 * @param {object} [options.config] - Parsed portals.yml.
 * @param {object} [options.gateOptions] - Passed to createAdmissionGate (tests).
 * @param {Set<string>} [options.seenRoles] - Existing company+role keys (tests).
 */
export function createLocalGate({ config = {}, gateOptions = {}, seenRoles } = {}) {
  // roles: null, because the same-role check below compares company names its own way.
  const gate = createAdmissionGate({ config, roles: null, ...gateOptions });
  const includeLocation = resolveDedupIncludeLocation(config);
  let roles;
  let locatedBases;
  if (seenRoles) {
    roles = seenRoles;
    locatedBases = new Set();
  } else {
    const snapshot = loadDedupSnapshot({}, dedupCanonicalizer, { includeLocation });
    roles = new Set(snapshot.seenCompanyRoles);
    locatedBases = new Set(snapshot.seenCompanyRoleBases);
  }
  const counts = gate.counts;
  counts.duplicateRole = 0;

  const baseKeyOf = (offer) => companyRoleDedupKey(offer.company, offer.title, dedupCanonicalizer);
  const roleKey = (offer) => (includeLocation
    ? companyRoleDedupKey(offer.company, offer.title, dedupCanonicalizer, offer.location)
    : baseKeyOf(offer));

  // The form marker dedupCanonicalizer embeds (key + "\u0000<form>") makes
  // exact-key comparison too weak in both directions: a bare name must still
  // match the same company written with an abbreviated form (アカネ matches
  // アカネ（株）), while explicit conflicting forms (KK vs GK) stay separate.
  // So the stores index each key by its formless shape plus the forms seen
  // under it, and a lookup matches any entry whose form is compatible —
  // either side bare, or the same form.
  const FORM_RE = /\u0000([^:]*)/;
  const splitForm = (key) => {
    const m = FORM_RE.exec(key);
    return m ? [key.replace(FORM_RE, ''), m[1]] : [key, ''];
  };
  const toFormIndex = (keys) => {
    const m = new Map();
    for (const k of keys) {
      const [formless, form] = splitForm(k);
      if (!m.has(formless)) m.set(formless, new Set());
      m.get(formless).add(form);
    }
    return m;
  };
  const addKey = (m, key) => {
    const [formless, form] = splitForm(key);
    if (!m.has(formless)) m.set(formless, new Set());
    m.get(formless).add(form);
  };
  const hasCompatible = (m, key, form) => {
    const forms = m.get(splitForm(key)[0]);
    if (!forms) return false;
    for (const f of forms) if (!(f && form && f !== form)) return true;
    return false;
  };

  const rolesIdx = toFormIndex(roles);
  const locatedIdx = toFormIndex(locatedBases);

  return {
    counts,
    roleKey,
    check(offer) {
      const reason = gate.check(offer);
      if (reason) return reason;
      const key = roleKey(offer);
      const form = extractCjkLegalForms(offer.company) || '';
      // A tracker row with no city is the wildcard, and a located row is the
      // wildcard for a later offer that names no city. A different city does
      // not match either of those.
      const bare = includeLocation ? baseKeyOf(offer) : key;
      if (hasCompatible(rolesIdx, key, form)
        || (key !== bare && hasCompatible(rolesIdx, bare, form))
        || (key === bare && hasCompatible(locatedIdx, bare, form))) {
        // gate.check already counted this posting as admitted.
        counts.admitted--;
        counts.duplicateRole++;
        return 'duplicate-role';
      }
      addKey(rolesIdx, key);
      if (key !== bare) addKey(locatedIdx, bare);
      return null;
    },
  };
}

/** One-line description of what a local gate dropped. */
export function formatLocalSkips(counts) {
  const parts = [];
  if (counts.seen) parts.push(`${counts.seen} already seen`);
  if (counts.duplicateRole) parts.push(`${counts.duplicateRole} same role already known`);
  if (counts.blacklisted) parts.push(`${counts.blacklisted} blacklisted`);
  if (counts.title) parts.push(`${counts.title} title filter`);
  if (counts.location) parts.push(`${counts.location} location filter`);
  return parts.join(', ');
}

/**
 * Append one row to data/scan-runs.tsv in scan.mjs's format, under the same
 * lock. `boards` is the number of queries run; `companies` is 0 because these
 * scanners search by keyword rather than by tracked company.
 *
 * @param {object} run
 * @param {number} run.found
 * @param {object} run.counts - A gate's counts.
 * @param {number} run.newAdded
 * @param {number} run.queries
 * @param {number} run.errors
 * @param {'completed'|'failed'} [run.status]
 * @param {string} [filePath]
 */
export async function writeRunLog(run, filePath = path.join(getCareerOpsRoot(), 'data/scan-runs.tsv')) {
  const { counts = {} } = run;
  await withPipelineLock(filePath, async () => appendScanRunSummary({
    timestamp: new Date().toISOString(),
    status: run.status ?? 'completed',
    companies: 0,
    boards: run.queries,
    found: run.found,
    filteredTitle: counts.title ?? 0,
    filteredTier: 0,
    filteredLocation: counts.location ?? 0,
    filteredPostingAge: 0,
    filteredSalary: 0,
    filteredContent: 0,
    filteredCooldown: 0,
    dupes: (counts.seen ?? 0) + (counts.duplicateRole ?? 0),
    newAdded: run.newAdded,
    errors: run.errors,
    filteredBlacklist: counts.blacklisted ?? 0,
  }, filePath));
}

