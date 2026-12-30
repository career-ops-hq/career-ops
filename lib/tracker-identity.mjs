/**
 * lib/tracker-identity.mjs — the one rule for "these two tracker rows are the
 * same opening".
 *
 * merge-tracker.mjs, dedup-tracker.mjs and verify-pipeline.mjs all decide row
 * identity. Each used to carry its own copy of the rule, and the copies drifted:
 * a pair merge-tracker kept apart, dedup-tracker could delete, and verify-pipeline
 * could flag a pair the other two never touch. The rule lives here now, and each
 * caller states where it must differ as an explicit option:
 *
 * - merge-tracker matches an incoming addition against the table with
 *   findDuplicate(): the URL, report-file, report-number, entry-number and fuzzy
 *   title tiers. A wrong match there overwrites a row, so the guards fail toward
 *   a second row the user can see.
 * - dedup-tracker deletes rows, so it compares a fixed snapshot with role
 *   tolerance `exact` and refuses every pair whose posting URLs differ, on any
 *   board.
 * - verify-pipeline only warns, so it groups with role tolerance `folded`, which
 *   also ignores punctuation.
 *
 * Three-valued logic runs through every guard: a key that is absent on either
 * side is UNKNOWN, never "different" and never "equal". Only two present keys
 * that disagree prove two openings.
 */

import { readFileSync } from 'fs';
import { roleFuzzyMatch, senioritiesAgree } from '../role-matcher.mjs';
import {
  normalizeUrl, isLossyPostingKey, fragmentRouteKey, isAggregatorUrl, aggregatorDomain, aggregatorPostingId,
  postingUrlRelation, postingLanguageKey, relatePostingLanguageKeys,
} from '../url-key.mjs';
import {
  isUnsetUrlCell, normalizeVia, normalizeTextKey, extractReqNumber, soleMarkdownLink,
  unwrapReportUrlToken, extractTrackerReportLinks, parseMarkdownLinks,
} from '../tracker-parse.mjs';
import {
  normalizeCompany, companiesMatchIgnoringCorporateForm, corporateFormTokensMatch, foldCompanyText,
  MIN_STEM_CHARS, reportLinkPath, reportTargetPath, containedReportFile, reportUrlToken, resolveCanonicalStateId,
  stripStatusDecoration,
} from '../tracker-utils.mjs';

/** A cell that says "nothing here": N/A, TBD, none, null, or a dash. */
export const PLACEHOLDER_CELL = /^(n\/?a|tbd|none|null|-|—|–)$/i;

/** The Company cell of a row whose end employer is not disclosed (#1596). */
export const BLIND_COMPANY = '?';

// Applied and everything after it in the funnel. Rejected, Discarded, and
// SKIP are not in this set: the guard that reads it is about a posting
// already submitted.
const SUBMITTED_STATUS_IDS = new Set(['applied', 'responded', 'assessment', 'interview', 'offer', 'hired']);

// Two blind rows only count as the same listing when their evaluation dates
// sit within the re-post window (mirrors detect-reposts.mjs's 90 days).
const BLIND_WINDOW_DAYS = 90;

// The bucket key of a blind row. The NUL prefix makes it uncollidable with any
// real company name. It is written as the ESCAPE, never as a raw NUL byte in
// the source: a raw one makes grep classify this file as binary and report NO
// MATCH for any pattern in it, silently. Pinned by
// tests/source-no-nul-bytes.test.mjs.
const BLIND_KEY = '\u0000blind-via:';

/**
 * True when the Company cell is the blind-employer marker `?`.
 *
 * @param {object} row - A tracker row or addition.
 * @returns {boolean}
 */
export function isBlindRow(row) {
  return String(row.company ?? '').trim() === BLIND_COMPANY;
}

/**
 * True when the status means the application has been sent: Applied or any
 * later funnel state.
 *
 * @param {string} status - Raw status cell.
 * @param {Array} canonicalStates - loadCanonicalStates() output; may be empty.
 * @returns {boolean}
 */
export function isSubmittedStatus(status, canonicalStates) {
  // No states file: resolveCanonicalStateId cannot name an id, so every
  // status would look unsubmitted and an Applied row could be retargeted.
  // These English labels are still readable on the row. Aliases need the file.
  if (!canonicalStates.length) {
    return SUBMITTED_STATUS_IDS.has(stripStatusDecoration(status).toLowerCase());
  }
  const id = resolveCanonicalStateId(status, canonicalStates);
  return id !== null && SUBMITTED_STATUS_IDS.has(id);
}

/**
 * The Report link a row carries in Notes, for layouts with no Report column.
 *
 * With no Report column buildRow appends "Report: <link>." to Notes. The last
 * valid marked reference wins over older examples and history.
 *
 * @param {string} notesCell
 * @returns {string} The link text, or '' when Notes marks none.
 */
export function markedNotesReportField(notesCell) {
  const notes = String(notesCell ?? '');
  const markers = [...notes.matchAll(/(?:^|\s)Report:\s*(?=\[)/gi)];
  for (const marker of markers.reverse()) {
    const tail = notes.slice(marker.index + marker[0].length);
    // Use the shared parser for escaped/balanced report filenames. A partial
    // first link must not make a later unmarked prose link authoritative.
    // The native writer can also append "; Location: ..." after the period.
    const endings = [...tail.matchAll(/\)\.(?=;?(?:\s|$))/g)].map(match => match.index + 1);
    endings.push(tail.trimEnd().length);
    for (const end of endings) {
      const field = tail.slice(0, end);
      if (soleMarkdownLink(field)) return field;
    }
  }
  return '';
}

/**
 * Extract the bracketed report number from a Markdown report link.
 *
 * Report-number equality is an exact duplicate signal, but only after company
 * equality is confirmed by the caller. This reads links such as
 * `[123](../reports/123-company-role-date.md)` and returns the numeric id.
 *
 * Layouts whose header has no dedicated Report column (e.g. a customized
 * `… | Materials | Apply Link | Follow-up | Notes` shape) embed the link in
 * Notes prose instead (see merge-tracker's buildRow), so the Notes cell is
 * scanned as a fallback, scoped to links that point into reports/ so a
 * job-posting URL in the same prose can't match.
 *
 * @param {string} reportStr - Raw report cell from applications.md or TSV input.
 * @param {string} [notesStr] - Notes cell, scanned when the report cell has none.
 * @returns {number|null} Parsed report number, or null when absent.
 */
export function reportNumOf(reportStr, notesStr = '') {
  const m = String(reportStr ?? '').match(/\[(\d+)\]/);
  if (m) return parseInt(m[1]);
  // The active report can follow earlier references retained in Notes.
  const active = extractTrackerReportLinks(markedNotesReportField(notesStr))[0];
  if (active) return active.target;
  const n = String(notesStr ?? '').match(/\[(\d+)\]\([^)]*reports\/[^)]+\)/);
  return n ? parseInt(n[1]) : null;
}

/**
 * The `local:jds/…` reference a pasted job description's report leaves in
 * Notes (`; JD: local:jds/{file}.md`, written by web/src/lib/report-persist.mjs),
 * or null when there is none.
 *
 * @param {string} notes
 * @returns {string|null}
 */
export function jdReferenceNote(notes) {
  // The name ends in .md or .txt. A period after it is mergeNotes() closing the
  // clause (`JD: local:jds/a.md. Re-eval …`), not part of the name.
  const m = String(notes ?? '').match(/(?:^|[;\s])JD:\s*(local:jds\/[^\s;|]+?\.(?:md|txt))(?=\.?(?:[\s;|]|$))/);
  return m ? m[1] : null;
}

/**
 * Company equality for duplicate detection.
 *
 * normalizeCompany() keys a name with no letters or digits (`?`, a dash) to the
 * empty string, and every such name would compare equal to every other one.
 * When the key carries no signal, fall back to raw trimmed equality so distinct
 * names stay distinct; the unknown-employer `?` marker still matches itself, so
 * the #1596 cross-channel guard keeps its behavior.
 *
 * @param {string} a - Company cell from one side of the comparison.
 * @param {string} b - Company cell from the other side.
 * @returns {boolean} True when the two cells name the same company.
 */
export function companiesMatch(a, b) {
  const key = normalizeCompany(String(a));
  if (key !== normalizeCompany(String(b))) return false;
  return key !== '' || String(a).trim() === String(b).trim();
}

/**
 * Two requisition ids in Notes that are both present and different (#1524).
 * An id missing on either side is UNKNOWN.
 *
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function reqNumsConflict(a, b) {
  const reqA = extractReqNumber(a.notes);
  const reqB = extractReqNumber(b.notes);
  return Boolean(reqA && reqB && reqA !== reqB);
}

/**
 * Two pasted-JD references in Notes that are both present and different.
 * A pasted job description (#7854) has no posting URL, so its `JD:
 * local:jds/…` note is the posting's identity instead, the same evidence as a
 * req number. A reference missing on either side is UNKNOWN.
 *
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function jdRefsConflict(a, b) {
  const refA = jdReferenceNote(a.notes);
  const refB = jdReferenceNote(b.notes);
  return Boolean(refA && refB && refA !== refB);
}

/**
 * The key a role title compares on at one tolerance.
 *
 * - `exact`: case and whitespace only. Seniority words and team suffixes are
 *   kept, so "Software Engineer, Data Infrastructure" and "Senior Software
 *   Engineer, Agent Infrastructure" stay two roles. For callers that delete.
 * - `folded`: normalizeTextKey(), which also drops punctuation and folds width.
 *   For callers that only warn.
 *
 * `fuzzy` has no key: it is a pairwise judgment (roleFuzzyMatch).
 *
 * @param {string} role
 * @param {'exact'|'folded'} tolerance
 * @returns {string}
 */
export function roleKey(role, tolerance) {
  if (tolerance === 'exact') return String(role ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (tolerance === 'folded') return normalizeTextKey(role);
  throw new Error(`roleKey: no key for role tolerance "${tolerance}"`);
}

/**
 * True when two role titles name the same role at the given tolerance.
 *
 * @param {string} a
 * @param {string} b
 * @param {'exact'|'folded'|'fuzzy'} tolerance
 * @returns {boolean}
 */
export function rolesMatch(a, b, tolerance) {
  if (tolerance === 'fuzzy') return roleFuzzyMatch(a, b);
  return roleKey(a, tolerance) === roleKey(b, tolerance);
}

/**
 * Two blind (`?`) rows are one listing only through the same channel and
 * within the re-post window. Unparseable dates never match: deleting a real
 * application is worse than keeping a duplicate.
 *
 * On a tracker with a Via column both channels must be present, the rule
 * findDuplicate() applies (#3410): two blank Via cells say nothing about the
 * channel. Without the column every row reads a blank Via, so blank matches
 * blank there.
 *
 * @param {object} a
 * @param {object} b
 * @param {boolean} viaColumn - The tracker has a Via column.
 * @returns {boolean}
 */
function blindRowsSameListing(a, b, viaColumn) {
  const viaA = normalizeVia(a.via || '');
  const viaB = normalizeVia(b.via || '');
  if (viaA !== viaB || (viaColumn && !viaA)) return false;
  const ta = Date.parse(a.date);
  const tb = Date.parse(b.date);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return false;
  return Math.abs(ta - tb) <= BLIND_WINDOW_DAYS * 86400000;
}

/**
 * Row identity for one tracker, bound to the root its report links resolve
 * against.
 *
 * Report reads are memoised by report cell for the whole run, which is safe
 * because a report file does not change under the tracker lock. Rows are not
 * memoised here: merge-tracker updates rows in place.
 *
 * @param {object} options
 * @param {string} options.reportsRoot - Root report links resolve against
 *   (resolveWorkspaceRoot(trackerPath)).
 * @param {Array} [options.canonicalStates] - loadCanonicalStates() output.
 * @param {boolean} [options.unreadableReportIsUnknown] - When a linked report
 *   cannot be read, treat its posting URL as unknown instead of throwing. For a
 *   health check that must report on a damaged workspace, not stop on it.
 * @returns {object}
 */
export function createTrackerIdentity({ reportsRoot, canonicalStates = [], unreadableReportIsUnknown = false }) {
  if (!reportsRoot) throw new Error('createTrackerIdentity: reportsRoot is required');

  /**
   * The absolute path a report cell's link names under reportsRoot, without
   * touching the filesystem: null when there is no link or the spelling escapes
   * the root.
   *
   * Deliberately the lexical half (reportLinkPath), not containedReportTarget():
   * the tiers compare two cells by path and read neither file, and this runs
   * once per tracker row per addition, under the lock. The canonical guard
   * lives where a report is actually read: reportFile() below.
   *
   * @param {string} reportField - Report cell, e.g. `[42](reports/042-acme.md)`.
   * @returns {string|null}
   */
  function reportTarget(reportField) {
    return reportLinkPath(reportField, reportsRoot);
  }

  /**
   * The absolute path of the report file a report cell links to, or null when
   * the link is missing, escapes reportsRoot, or the file doesn't exist.
   *
   * @param {string} reportField
   * @returns {string|null}
   */
  function reportFile(reportField) {
    return containedReportFile(reportField, reportsRoot);
  }

  /**
   * Derive a posting URL from a report cell's linked report (`**URL:**` header).
   *
   * Requires a real http(s) URL. `**URL:** N/A` is legitimate for
   * recruiter-sourced roles, and normalizeUrl deliberately yields no key for
   * it: returning the placeholder would hand every such row the same key.
   *
   * @param {string} reportField - Report cell, e.g. `[42](reports/042-acme.md)`.
   * @returns {{url: string, reason: 'ok'|'no-report'|'no-url'}} The URL plus why
   *   it is empty, so a backfill can report the two cases separately.
   */
  function resolveReportUrl(reportField) {
    let reportPath;
    let raw;
    try {
      reportPath = reportFile(reportField);
      raw = reportPath ? reportUrlToken(reportPath) : '';
    } catch (err) {
      if (!unreadableReportIsUnknown) throw err;
      return { url: '', reason: 'no-report' };
    }
    if (!reportPath) return { url: '', reason: 'no-report' };
    return normalizeUrl(raw) ? { url: raw, reason: 'ok' } : { url: '', reason: 'no-url' };
  }

  /**
   * The report cell a row's metadata comes from: its Report cell, else the
   * report link it carries in Notes.
   *
   * @param {object} row
   * @returns {string}
   */
  function reportField(row) {
    const direct = String(row.report ?? '').trim();
    return direct && !PLACEHOLDER_CELL.test(direct) ? direct : markedNotesReportField(row.notes);
  }

  // A row's posting URL: its URL cell, else the URL its report names. The
  // default nine-column tracker has no URL cell, so without the report the
  // guards never see two same-titled postings as distinct. A placeholder
  // cell is no URL: returned as one, it hid the report, so a guard saw
  // "unknown" and another requisition with the same title folded into the row.
  const reportUrls = new Map();
  function postingUrl(row) {
    if (!isUnsetUrlCell(row.url)) return row.url;
    const field = reportField(row);
    if (!reportUrls.has(field)) reportUrls.set(field, resolveReportUrl(field).url);
    return reportUrls.get(field);
  }

  // An explicitly declared employer posting in the report's top metadata is
  // negative evidence only. An aggregator URL is not a verified alias for it,
  // but a different requisition on that SAME ATS board must not overwrite it
  // merely because the company and title match. Never scan JD prose for links.
  const declaredEmployerUrls = new Map();
  let resolvePostingApi = null;
  let workdayPostingKey = null;
  async function loadAtsIdentityParsers() {
    resolvePostingApi = (await import('../liveness-api.mjs')).resolveAtsApi;
    workdayPostingKey = (await import('../providers/workday.mjs')).workdayDedupKey;
  }
  function declaredEmployerUrl(row) {
    const field = reportField(row);
    if (declaredEmployerUrls.has(field)) return declaredEmployerUrls.get(field);
    let url = '';
    const reportPath = reportFile(field);
    if (reportPath) {
      for (const line of readFileSync(reportPath, 'utf-8').replace(/\r\n?/g, '\n').split('\n')) {
        // Body sections, examples, and machine-summary payloads are not metadata.
        if (/^[ \t]*(?:#{2,}(?:\s|$)|`{3,}|~{3,}|<!--)/.test(line)) break;
        const match = line.match(/^[ ]{0,3}\*\*Official employer posting:\*\*[ \t]*(\S+)/i);
        if (!match) continue;
        const raw = unwrapReportUrlToken(match[1]);
        if (normalizeUrl(raw) && !isAggregatorUrl(raw)) url = raw;
        break;
      }
    }
    declaredEmployerUrls.set(field, url);
    return url;
  }

  function atsPostingIdentity(url) {
    const resolved = resolvePostingApi?.(url);
    if (!resolved) return null;
    const idField = resolved.ats === 'workday' ? 'jobPath'
      : ['jobId', 'id', 'shortcode'].find(key => resolved.parts[key]);
    if (!idField) return null;
    const scope = Object.entries(resolved.parts).filter(([key]) => key !== idField)
      .sort(([a], [b]) => a.localeCompare(b));
    // Reuse Workday's validated trailing requisition token, not its title or
    // location slug. Keep the resolver's tenant/shard/site as comparison scope.
    const rawId = resolved.ats === 'workday'
      ? workdayPostingKey?.({ url })?.split(':').pop() : resolved.parts[idField];
    if (!rawId) return null;
    // UUID hex is case-insensitive. Other ATS identifiers are opaque strings.
    const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId)
      ? rawId.toLowerCase() : rawId;
    return { scope: JSON.stringify([resolved.ats, scope]), id };
  }

  function declaredEmployerConflict(a, b) {
    const declaredA = declaredEmployerUrl(a);
    const declaredB = declaredEmployerUrl(b);
    if (!declaredA && !declaredB) return false;
    const identities = row => [postingUrl(row), declaredEmployerUrl(row)].map(atsPostingIdentity).filter(Boolean);
    return identities(a).some(left => identities(b).some(right => left.scope === right.scope && left.id !== right.id));
  }

  /**
   * Find the existing row an incoming addition is the same opening as.
   *
   * The tiers run in order and the first hit wins:
   *
   * 0.   Posting URL (authoritative).
   * 0.5. The literal same report file.
   * 1.   Report number + company.
   * 2.   Entry number + company + fuzzy role.
   * 3.   Company (exact, then corporate form) + fuzzy role.
   *
   * Tiers 0.5-3 are guarded against collapsing distinct postings, and a
   * submitted row is never retargeted to a posting its URL does not show is
   * the same one.
   *
   * @param {object} addition - Parsed TSV addition. `url` must already hold
   *   postingUrl(addition).
   * @param {object[]} existingApps - Parsed tracker rows.
   * @param {object} options
   * @param {number|null} options.reportNum - reportNumOf(addition.report, addition.notes).
   * @param {boolean} options.csvImport - The addition comes from a CSV import,
   *   which already classified distinct applications by exact identity.
   * @param {boolean} options.viaColumn - The tracker has a Via column.
   * @returns {Promise<{
   *   conflictingReportTarget?: number,
   *   alreadyTracked?: object,
   *   duplicate: object|null,
   *   reason: 'url'|'report-file'|'report-num'|'entry-num'|'fuzzy'|null,
   *   protectedSubmitted: object|null,
   * }>} conflictingReportTarget: the addition's report number names conflicting
   *   employer postings, so nothing may merge. alreadyTracked: a CSV import whose
   *   row exists. protectedSubmitted: a submitted row this posting would have
   *   retargeted, left unchanged; the caller warns.
   */
  async function findDuplicate(addition, existingApps, { reportNum, csvImport, viaColumn }) {
    const incomingReportTargets = new Set(extractTrackerReportLinks(addition.report, addition.notes).map(link => link.target));
    // The optional metadata guard alone needs the API URL parser. Load its
    // provider graph only for a relevant declaration, not on every merge.
    if (!resolvePostingApi && (declaredEmployerUrl(addition) || existingApps.some(app =>
      (companiesMatch(app.company, addition.company)
        || companiesMatchIgnoringCorporateForm(app.company, addition.company)
        || extractTrackerReportLinks(app.report, app.notes).some(link => incomingReportTargets.has(link.target))) && declaredEmployerUrl(app)))) {
      await loadAtsIdentityParsers();
    }

    // A report number is also a PDF/index key. If it names conflicting
    // employer requisitions, even through the same file, appending a row
    // would preserve the wrong shared key. Keep the artifacts and the TSV
    // pending instead; never rename a report or overwrite the prior row.
    const conflictingReportTarget = [...incomingReportTargets].find(target => existingApps.some(app =>
      extractTrackerReportLinks(app.report, app.notes).some(link => link.target === target)
      && declaredEmployerConflict(app, addition)));
    if (conflictingReportTarget !== undefined) {
      return { conflictingReportTarget, duplicate: null, reason: null, protectedSubmitted: null };
    }

    let duplicate = null;
    let reason = null;

    // Pass 0 — the posting URL is the stable natural key. When it hits it is
    // authoritative and no heuristic runs. Tiers 1-3 below remain the fallback
    // for rows with no URL yet. A row's key is read the way the guards below
    // read it, from the report when the cell names no posting: the cell alone
    // missed that row, and the title tiers then appended a second row for the
    // same posting or updated a same-title row from another board.
    //
    // A key that lost (part of) a fragment or is an index page is not a posting
    // on its own: two hash-routed postings on one board can share it.
    // There the role must agree too, or a new evaluation renames and relinks
    // an existing row, Applied included, to a different job. The exception is
    // a `#/job/` route that is the same on both sides: that is one link.
    const addUrl = normalizeUrl(addition.url);
    const addKeyLossy = isLossyPostingKey(addition.url);
    const addRoute = fragmentRouteKey(addition.url);
    if (addUrl) {
      for (const app of existingApps) {
        const appPostingUrl = postingUrl(app);
        if (normalizeUrl(appPostingUrl) !== addUrl) continue;
        const sameJobRoute = addRoute !== '' && fragmentRouteKey(appPostingUrl) === addRoute;
        if (!sameJobRoute && (addKeyLossy || isLossyPostingKey(appPostingUrl)) && !roleFuzzyMatch(addition.role, app.role)) continue;
        // Exact URL matches can cross company labels and report numbers.
        if (!resolvePostingApi && declaredEmployerUrl(app)) await loadAtsIdentityParsers();
        if (declaredEmployerConflict(app, addition)) continue;
        duplicate = app;
        reason = 'url';
        break;
      }
    }

    // Imports already told distinct applications apart (planImport in
    // import-tracker.mjs): the same company and role are one application when
    // either side has no URL or postingUrlRelation() reads the two links as one
    // posting. Recheck that under the tracker lock, for a row merged since the
    // import was planned, and leave any existing row intact. A row whose link is
    // this posting is named before a row with no link, as the planner does.
    if (csvImport) {
      const sameRole = existingApps.filter((app) => normalizeTextKey(app.company) === normalizeTextKey(addition.company)
        && normalizeTextKey(app.role) === normalizeTextKey(addition.role));
      const bothLinked = (app) => Boolean(addUrl && normalizeUrl(postingUrl(app)));
      const alreadyTracked = duplicate
        || sameRole.find((app) => bothLinked(app) && postingUrlRelation(postingUrl(app), addition.url) === 'same')
        || sameRole.find((app) => !bothLinked(app));
      return { alreadyTracked: alreadyTracked || undefined, duplicate: null, reason: null, protectedSubmitted: null };
    }

    // Guard the report/num/fuzzy fallback against collapsing distinct postings.
    //
    // ONLY TWO PRESENT-AND-DIFFERENT KEYS ARE EVIDENCE. A key that is absent on
    // either side says nothing at all, so it must let the tier proceed and decide
    // on its own signals. This is SQL's three-valued logic: a comparison against
    // an unknown is UNKNOWN, not "different" — the same reason `x = NULL` is never
    // true. The earlier version returned true when the ADDITION had no key, which
    // silently turned "I don't know" into "definitely a different posting" and
    // made every URL-bearing row unmatchable by the documented 9-column TSV: a
    // routine re-evaluation appended a duplicate row instead of updating, both
    // rows pointing at the same report. Record-linkage practice names this
    // directly — treating missing as disagreement is a known bias, not a safe
    // default.
    // Two present-and-different keys are PROOF the rows are distinct postings —
    // but only while both name an EMPLOYER-CONTROLLED board, where one URL is one
    // requisition. An aggregator re-lists a requisition the employer hosts
    // elsewhere, so a single opening routinely carries a LinkedIn URL on the row
    // it entered by and an Indeed or employer-ATS URL on the row a later sighting
    // brought in. Those two keys differ because the two BOARDS differ, which is
    // not information about the posting: it is the same UNKNOWN as an absent key,
    // and must let the tier decide on company and title instead. The project
    // already holds this for the mirror-image case — detect-reposts skips
    // `aggregator: true` companies because "same company + same title" stops
    // meaning "same opening" there (#2703).
    //
    // WITH ONE EXCEPTION, AND IT IS THE POSTING ID. Reading the whole URL as
    // unknown also swallowed two DIFFERENT requisitions listed on the SAME board:
    // LinkedIn 4001 (already Applied) and LinkedIn 4002 folded into one row that
    // still said Applied while pointing at a posting nobody had applied to, with
    // the first report orphaned and no marker — the silent, unrecoverable
    // direction. The narrower and correct signal is the requisition identity the
    // URL carries: two IDs extracted from the SAME aggregator that differ are two
    // postings. Same ID, one side unextractable, or two different aggregators all
    // stay UNKNOWN, so slug-vs-id spellings and uk./www. region hosts keep
    // collapsing and #3652 is preserved. Gating on the HOST instead was measured
    // to split one posting across two rows, which is why the ID is the gate.
    //
    // Between two employer-controlled URLs, a language param on ONE side is not
    // proof of two postings: the bare URL and one that asks for a language are
    // the same page, and the bare URL does not say which language it serves.
    // Two known, different languages are two language versions, which stay
    // two rows (postingUrlRelation in url-key.mjs).
    //
    // dedup-tracker and verify-pipeline do not read aggregator URLs as unknown:
    // see the snapshot comparer's distinctOpenings() below.
    const urlDiffers = (cand) => {
      if (!addUrl) return false;
      const candPostingUrl = postingUrl(cand);
      if (!normalizeUrl(candPostingUrl)) return false;   // unknown → not evidence
      if (isAggregatorUrl(candPostingUrl) || isAggregatorUrl(addition.url)) {
        const candId = aggregatorPostingId(candPostingUrl);
        const addId = aggregatorPostingId(addition.url);
        // Comparable only on one board: a LinkedIn id and an Indeed id differing
        // says the two BOARDS differ, which is the non-signal above.
        return Boolean(candId && addId && candId.domain === addId.domain && candId.id !== addId.id);
      }
      return postingUrlRelation(candPostingUrl, addition.url) === 'distinct';
    };

    // The heuristic tiers additionally refuse to let an UNKEYED addition claim a
    // row whose posting we do know. That asymmetry is the point of the whole
    // change: tier 1 matches on the report number, which is provable identity, so
    // an absent key there must not block — it is UNKNOWN, not "different", and
    // treating it as different is what made a routine nine-column re-evaluation
    // append a duplicate row. Tiers 2 and 3 match on an entry number or a fuzzy
    // title, which are guesses; there, "this row is a specific known posting and
    // you have not told me which posting you are" is a good reason to stay out.
    //
    // A language param on one side only blocks these tiers too. It is not
    // proof of two postings, so the report tiers above may still match across
    // it, but it is not proof of one either: a bare row SKIPped for its German
    // text and an incoming evaluation of the English version share a title,
    // and folding them would bury the English one under the SKIP.
    const additionReqNum = extractReqNumber(addition.notes);
    const urlBlocksHeuristic = (cand) => {
      if (declaredEmployerConflict(cand, addition)) return true;
      if (urlDiffers(cand)) return true;
      const candPostingUrl = postingUrl(cand);
      // An old stop with no posting, req, or report identity cannot identify
      // a newly keyed opening merely by row number or a similar title. Keep
      // its decision intact; the exact URL/report tiers remain authoritative.
      if ((addUrl || additionReqNum) && !normalizeUrl(candPostingUrl)
        && !extractReqNumber(cand.notes)
        && reportNumOf(cand.report, cand.notes) === null
        && !reportTarget(cand.report)) {
        const state = resolveCanonicalStateId(cand.status, canonicalStates);
        if (state === 'skip' || state === 'discarded') return true;
      }
      if (!isAggregatorUrl(candPostingUrl) && !isAggregatorUrl(addition.url)
        && postingUrlRelation(candPostingUrl, addition.url) === 'one-sided-language') return true;
      return Boolean(normalizeUrl(candPostingUrl)) && !addUrl;
    };

    // Two req IDs that are both present and differ prove two postings. A
    // missing ID is unknown here; fuzzyTierMatch separately refuses an
    // addition whose ID the row cannot confirm (#4275).
    const reqNumDiffers = (cand) => reqNumsConflict(cand, addition);

    // Two pasted job descriptions are two postings, as two req numbers are.
    const jdRefDiffers = (cand) => jdRefsConflict(cand, addition);

    // Pass 0.5 — the addition's own report link and an existing row's report
    // link resolve to the LITERAL SAME FILE on disk. This is unambiguous proof
    // of identity, stronger than tier 1 below (bracket-number equality): a
    // report file is written once, for one specific posting, so two additions
    // that reference the identical reports/*.md path cannot be two distinct
    // postings that happen to share a number — unlike a bare number match,
    // there is no "report-file sequence vs. tracker-row sequence drifted"
    // explanation available here (#912's reason for tier 1's company guard).
    // So this tier, unlike tier 1, does not require the company to also match.
    //
    // Closes #4506: two concurrent sessions each wrote a TSV addition for the
    // same report, one spelled the company "Revera" and the other "Revera
    // (Cogir Senior Living)" — different enough that tier 1's company guard
    // refused the match, so a second tracker row was appended pointing at the
    // exact same report file. A same-file match here needs no such guard.
    if (!duplicate) {
      const addPath = reportFile(addition.report);
      if (addPath) {
        // addPath is already a confirmed file, so an existing row whose link
        // resolves to the same string names that same file: no stat needed,
        // and no canonical inspection either — the spelling settles it, and a
        // row that spells addPath inherits addPath's containment. Statting (or
        // resolving) every row here cost syscalls per tracker row for each
        // addition, under the tracker lock.
        duplicate = existingApps.find(app => reportTarget(app.report) === addPath && !urlDiffers(app));
        if (duplicate) reason = 'report-file';
      }
    }

    if (!duplicate && reportNum) {
      // Report-number match must also confirm company (#912). Report-file
      // sequence and tracker-row sequence are independent, so the same number
      // appearing for two different companies is sequence drift, not a duplicate.
      // Without the company guard, a NewCo TSV with report [1] silently overwrites
      // the existing tracker row [1] belonging to an unrelated company.
      duplicate = existingApps.find(app => {
        const existingReportNum = reportNumOf(app.report, app.notes);
        // Provable tier: only a CONFLICT disqualifies, never a missing key.
        return existingReportNum === reportNum && companiesMatch(app.company, addition.company)
          && !urlDiffers(app) && !declaredEmployerConflict(app, addition);
      });
      if (duplicate) reason = 'report-num';
    }

    // True when this match would point a submitted row at a posting the URLs
    // do not show is the same one. Exact URL, same report, same aggregator
    // id, and an aggregator sighting of an employer URL are not retargets.
    const wouldRetargetSubmittedRow = (row) => {
      if (reason === 'url' || reason === 'report-file' || reason === 'report-num') return false;
      if (!addUrl) return false;
      const rowUrl = postingUrl(row);
      // A placeholder, a local:jds pointer, or a report that names no posting
      // is not a URL this guard can compare. The title match still decides.
      if (!normalizeUrl(rowUrl)) return false;
      if (normalizeUrl(rowUrl) === addUrl) return false;
      if (isAggregatorUrl(rowUrl) && isAggregatorUrl(addition.url)) {
        const rowId = aggregatorPostingId(rowUrl);
        const addId = aggregatorPostingId(addition.url);
        if (rowId && addId && rowId.domain === addId.domain && rowId.id === addId.id) return false;
      }
      if (normalizeUrl(rowUrl) && !isAggregatorUrl(rowUrl) && isAggregatorUrl(addition.url)) return false;
      if (!isAggregatorUrl(rowUrl) && !isAggregatorUrl(addition.url)
          && postingUrlRelation(rowUrl, addition.url) === 'same') return false;
      return true;
    };

    // True when both rows carry a posting URL, the URLs differ, and the pair
    // crosses boards: at least one is an aggregator, and the two are not on
    // the same aggregator board. urlDiffers() reads such a pair as UNKNOWN
    // (#3652), which leaves the fuzzy title as the only evidence. Two URLs on
    // one aggregator are not a cross-board pair even when neither carries an
    // id: urlDiffers() already separates two different ids there, and a
    // board with no id rule (Dice) spells one posting with or without `src`.
    const crossBoardUnknown = (cand) => {
      const candPostingUrl = postingUrl(cand);
      const candUrl = normalizeUrl(candPostingUrl);
      if (!addUrl || !candUrl || candUrl === addUrl) return false;
      const candBoard = aggregatorDomain(candPostingUrl);
      const addBoard = aggregatorDomain(addition.url);
      if (!candBoard && !addBoard) return false;
      return candBoard !== addBoard;
    };

    // Remember the first submitted row this posting must not retarget.
    // Entry number and the fuzzy title search both skip it, then the search
    // continues. The caller warns once, after those tiers, and only when
    // nothing else matched.
    let protectedSubmitted = null;
    const submitted = (status) => isSubmittedStatus(status, canonicalStates);
    const skipProtectedSubmitted = (app) => {
      if (!(submitted(app.status) && wouldRetargetSubmittedRow(app))) return false;
      if (!protectedSubmitted) protectedSubmitted = app;
      return true;
    };

    // The fuzzy company + role tier's test. The entry-number tier below runs
    // it too, so the two tiers keep one set of guards.
    const fuzzyTierMatch = (app, widenToCorporateForm) => {
      // Corporate-form variants of one employer are accepted only by the
      // fuzzy tier's second pass (widenToCorporateForm, #3665). A report or
      // entry number match with a wider company match would let sequence
      // drift across two employers write to the wrong row, so the entry-number
      // tier passes false. This test already requires a fuzzy role match, and
      // the req-number and URL guards below still get to prove the rows distinct.
      if (!companiesMatch(app.company, addition.company)
          && !(widenToCorporateForm && companiesMatchIgnoringCorporateForm(app.company, addition.company))) return false;
      if (!roleFuzzyMatch(addition.role, app.role)) return false;
      // Two different posting URLs are two different postings — a fuzzy title
      // collision must never collapse them. This is the structural version of
      // the #1524 req-number guard, and the tier where an unkeyed addition is
      // also held back from claiming a row whose posting is known.
      if (urlBlocksHeuristic(app)) return false;
      // Across two boards the URLs say nothing, so the title is the only
      // evidence left, and the leniency roleFuzzyMatch allows ("Senior" or
      // "Principal" on one title alone) is too weak to fold two postings on.
      // "Technical Account Manager" on Built In folded into an employer row
      // for "Senior Technical Account Manager" with its own req number,
      // taking over that row's report link. Fail toward a second row.
      if (crossBoardUnknown(app) && !senioritiesAgree(addition.role, app.role)) return false;
      // Cross-channel guard (#1596): unknown-employer rows (`?`) all normalize
      // to the same empty company key, but the same role via two DIFFERENT
      // agencies is two real submissions — merging them silently is exactly
      // the double-submission hazard the Via column exists to surface. Only
      // the same channel (the agency re-blasting one listing) is a duplicate.
      // Via comparison is Unicode-aware (#1603): normalizeCompany() would
      // collapse distinct non-Latin agency names to the same empty key.
      //
      // ON A TRACKER THAT HAS A VIA COLUMN, both vias must be PRESENT and equal,
      // not merely equal (#3410). Rejecting only on a difference let two empty
      // ones compare equal, so two unrelated `?` rows with no Via fell through
      // to the fuzzy title match and merged. Measured: an existing
      // `? / Program Manager` (4.2, Applied, report [1]) and an unrelated
      // `? / Senior Program Manager` became ONE row carrying the addition's
      // date, score, PDF flag and report link, with the surviving note calling
      // report [1] "Superseded" — which it was not. The tracker is gitignored
      // and no .bak is written, so nothing recovers it.
      //
      // This is the same three-valued logic Pass 0 states above — an absent key
      // is UNKNOWN, never "equal" — landing the other way here, on purpose.
      // There, company and role still carry identity, so an unknown URL must not
      // block a tier that has other evidence. Here the company key is empty BY
      // CONSTRUCTION: `?` means "employer not disclosed", so a fuzzy role match
      // is all that is left, and it is not identity. With nothing to tell the
      // channels apart, not merging is the recoverable answer — a visible
      // duplicate row the user can fix, rather than a silent overwrite of a row
      // whose report link now points at a different job.
      //
      // GATED ON THE COLUMN EXISTING, because without it every row parses with
      // via='' and the addition's own tag is cleared on purpose (see
      // merge-tracker's --migrate-via warning): empty-vs-empty is then the
      // NORMAL state for a genuine same-agency re-blast, not a missing signal,
      // and requiring a value would turn every legacy re-blast into a
      // duplicate row. On that layout there is nothing to compare, so the
      // pre-existing behaviour stands and `--migrate-via` is the way to get
      // the guard.
      if (viaColumn && (isBlindRow(addition) || isBlindRow(app))) {
        const additionVia = normalizeVia(addition.via || '');
        const appVia = normalizeVia(app.via || '');
        if (!additionVia || !appVia || additionVia !== appVia) return false;
      }
      // Legacy layout (no Via column): the original difference-only guard, which
      // is all the information available there.
      if (!viaColumn && (isBlindRow(addition) || isBlindRow(app))
          && normalizeVia(addition.via || '') !== normalizeVia(app.via || '')) return false;
      // Req/job-number guard (#1524, widened by #4275): a similarly-worded
      // title at the same company can still be a genuinely distinct posting
      // when a req/job number in the Notes column proves it (employers like
      // TD commonly run concurrent near-identical L&D/HR titles distinguished
      // only by req#). Originally this only counted when BOTH sides carried
      // an extractable number and they disagreed — an existing row written
      // before req numbers were consistently captured has none, so a new
      // addition FOR A GENUINELY DIFFERENT POSTING that happens to have a req
      // number fell through to "not proven distinct" and got silently merged,
      // corrupting the old row's date/score/report/notes.
      //
      // The fix is direction-sensitive, not symmetric: only block when the
      // ADDITION carries a number the existing row can't confirm or deny.
      // The other direction — existing row has a req number, addition does
      // not — is the ordinary re-evaluation shape (a fresh TSV re-scoring the
      // same posting typically writes new commentary like "re-scored: JD
      // refreshed" without repeating the req number already sitting in the
      // row's Notes) and must keep merging; blocking that direction too would
      // turn every such re-eval into a spurious duplicate row instead.
      const appReqNum = extractReqNumber(app.notes);
      if (reqNumDiffers(app)) return false;
      if (jdRefDiffers(app)) return false;
      if (additionReqNum && !appReqNum) return false;
      return true;
    };

    if (!duplicate) {
      // Exact entry number match — but only when the company also matches.
      // The TSV `num` doubles as the tracker row id, yet report-file numbering
      // and tracker-row numbering can drift out of sync (e.g. reports maxed at
      // 067 while the tracker was already at #69). A bare num collision across
      // *different* companies is that drift, not a duplicate — matching on num
      // alone silently merges a brand-new role into an unrelated existing row.
      //
      // A num collision at the same company is not on its own evidence that
      // the addition is the same posting (#8091): the number can be a
      // hand-computed "max + 1", a legacy headerless TSV value, or a number
      // re-reserved after its stale sentinel was collected, and a row with
      // no URL (or an aggregator URL, which reads UNKNOWN at #3652) has
      // nothing else to veto on. So the row must also pass the fuzzy tier's
      // whole test (fuzzyTierMatch, exact company only): the number only
      // picks which of the rows that pass it is updated. That includes the
      // Via guard (#1596: one role via two agencies is two submissions) and
      // the one-sided req guard (#1524/#4275: an addition with a req number
      // the row cannot confirm is not proven to be that row). A visible
      // duplicate the user can merge is safer than a silent overwrite of the
      // row's score, date, report and notes. A legitimate re-evaluation of
      // one posting still matches: it carries the row's title as well as its
      // number, and a req number only when the row has the same one.
      duplicate = existingApps.find(app =>
        app.num === addition.num && fuzzyTierMatch(app, false) && !skipProtectedSubmitted(app)
      );
      if (duplicate) reason = 'entry-num';
    }

    if (!duplicate) {
      // Company + role fuzzy match
      // Two passes, exact company first. With a single find() the wider
      // corporate-form comparison (#3665) let an EARLIER "Acme Technologies" row
      // claim an addition for "Acme" while an exact "Acme" row sat further down
      // the table: the duplicate that comparison exists to prevent was written
      // to a second time and the exact row never updated.
      // Skip a submitted row this posting must not retarget and keep looking,
      // same as the entry-number tier above.
      const fuzzyCandidate = (app, widenToCorporateForm) => {
        if (!fuzzyTierMatch(app, widenToCorporateForm)) return false;
        return !skipProtectedSubmitted(app);
      };
      duplicate = existingApps.find(app => fuzzyCandidate(app, false))
        || existingApps.find(app => fuzzyCandidate(app, true));
      if (duplicate) reason = 'fuzzy';
    }

    // A protected match that still got selected is cleared here. The tiers
    // above already skipped those rows, so the caller does not warn twice.
    if (duplicate && submitted(duplicate.status) && wouldRetargetSubmittedRow(duplicate)) {
      return { duplicate: null, reason: null, protectedSubmitted: duplicate };
    }
    return { duplicate, reason, protectedSubmitted: duplicate ? null : protectedSubmitted };
  }

  /**
   * A comparer over a fixed snapshot of rows, for callers that compare every
   * pair in a bucket (dedup-tracker, verify-pipeline).
   *
   * Company keys and posting-language keys are built once per row: the pair
   * loop used to rebuild both on every comparison, and a bucket of a few
   * thousand rows made that the whole command. The caches hold this snapshot's
   * rows, so a row must not change while the comparer is in use.
   *
   * `stats` counts the keys built, for tests that pin the once-per-row cost.
   *
   * @param {object} options
   * @param {boolean} options.viaColumn - The tracker has a Via column.
   * @returns {object}
   */
  function snapshot({ viaColumn }) {
    const stats = { normalizes: 0, urlKeys: 0 };
    const companyKeys = new Map();
    const languageKeys = new Map();
    const reportTargets = new Map();

    function companyKey(row) {
      let cached = companyKeys.get(row);
      if (cached) return cached;
      cached = {
        key: normalizeCompany(row.company),
        tokens: normalizeTextKey(foldCompanyText(row.company), ' ').split(' ').filter(Boolean),
      };
      companyKeys.set(row, cached);
      stats.normalizes++;
      return cached;
    }

    // Built only when a pair actually compares URLs. A row that never meets
    // another must not pay for a report read.
    function languageKey(row) {
      if (languageKeys.has(row)) return languageKeys.get(row);
      const key = postingLanguageKey(postingUrl(row));
      languageKeys.set(row, key);
      stats.urlKeys++;
      return key;
    }

    function urlRelation(a, b) {
      return relatePostingLanguageKeys(languageKey(a), languageKey(b));
    }

    // The one report file a row's Report cell links, or null when it links
    // none or several. A link in Notes does not count: this match lets
    // dedup-tracker delete an Applied or Rejected row, and Notes is free text.
    // Compared by path, not by number: two files can reuse one number
    // (042-acme-data.md and 042-acme-platform.md), and only the same file is
    // the same report.
    function singleReportTarget(row) {
      if (reportTargets.has(row)) return reportTargets.get(row);
      const field = String(row.report ?? '');
      let target = null;
      if (new Set(extractTrackerReportLinks(field).map(link => link.target)).size === 1) {
        const links = parseMarkdownLinks(field);
        const paths = new Set(links.length
          ? links.map(link => reportTargetPath(link.target, reportsRoot))
          : [reportTargetPath(field, reportsRoot)]);
        if (paths.size === 1) target = paths.values().next().value;
      }
      reportTargets.set(row, target);
      return target;
    }

    // Every report file a Report cell links, as { path, num, target }. A link
    // that leaves the reports root has no path there and is its own identity.
    function reportFilesOf(row) {
      const cell = String(row.report ?? '').trim();
      const links = parseMarkdownLinks(cell);
      return (links.length ? links.map(link => link.target) : [cell]).flatMap(target => {
        const [report] = extractTrackerReportLinks(target);
        return report ? [{ path: reportTargetPath(target, reportsRoot) ?? target, num: report.target, target }] : [];
      });
    }

    /**
     * The report links of `row` to keep when it is folded into `keeper`, or null
     * when the keeper's Report cell already links every report file the row
     * links. A cell that links no report file is compared by number.
     *
     * The cell comes back as written when its link is labelled with a number.
     * Notes readers skip any other form (a bare path, `[report](…)`), so those
     * come back as `[N](path)`.
     *
     * @param {object} row
     * @param {object} keeper
     * @returns {string|null}
     */
    function reportsMissingFrom(row, keeper) {
      const cell = String(row.report ?? '').trim();
      const num = reportNumOf(cell);
      const files = reportFilesOf(row);
      if (files.length === 0) return num !== null && num !== reportNumOf(keeper.report) ? cell : null;
      const kept = new Set(reportFilesOf(keeper).map(file => file.path));
      if (files.every(file => kept.has(file.path))) return null;
      if (num !== null) return cell;
      return files.map(file => `[${file.num}](${/[\s()]/.test(file.target) ? `<${file.target}>` : file.target})`).join(' ');
    }

    /**
     * The bucket two rows must share to be compared at all.
     *
     * A blind row (`?`) buckets by its Via channel: the same agency
     * re-blasting one listing is a duplicate, the same role via two agencies
     * is two submissions. A named row buckets by the first MIN_STEM_CHARS
     * characters of its company key, the narrowest width that holds every
     * pair sameEmployer() accepts: the corporate-form rule refuses a stem
     * shorter than that, and an exact match shares the whole string. The
     * bucket only decides which pairs get compared, never whether they match,
     * so an over-wide bucket costs a few comparisons while an over-narrow one
     * leaves a duplicate in the table for good.
     *
     * @param {object} row
     * @returns {string}
     */
    function bucketKey(row) {
      if (isBlindRow(row)) return BLIND_KEY + normalizeVia(row.via || '');
      return companyKey(row).key.slice(0, MIN_STEM_CHARS);
    }

    /**
     * True when two rows name the same employer: companiesMatch(), or one
     * name is the other with a corporate-form tail ("Acme Widgets" / "Acme
     * Widgets, APC"). Two blind rows are the same employer only through the
     * same channel within the re-post window.
     *
     * @param {object} a
     * @param {object} b
     * @returns {boolean}
     */
    function sameEmployer(a, b) {
      if (isBlindRow(a) || isBlindRow(b)) return isBlindRow(a) && isBlindRow(b) && blindRowsSameListing(a, b, viaColumn);
      const left = companyKey(a);
      const right = companyKey(b);
      // An empty key (a punctuation-only cell) carries no signal: the raw
      // cells must agree, the same rule as companiesMatch().
      if (left.key === right.key) return left.key !== '' || String(a.company).trim() === String(b.company).trim();
      return corporateFormTokensMatch(left.tokens, right.tokens);
    }

    /**
     * True when two rows are proven to be different openings: two requisition
     * ids that differ, two posting URLs that name different postings, or two
     * different pasted JDs. A posting URL outranks the JD reference, as in
     * findDuplicate(): one posting can be captured twice.
     *
     * Unlike findDuplicate(), an aggregator URL is compared like any other:
     * a LinkedIn row and an Indeed row stay two openings here. These callers
     * delete or flag rows, and for them an unproven pair is the safe answer.
     *
     * @param {object} a
     * @param {object} b
     * @returns {boolean}
     */
    function distinctOpenings(a, b) {
      if (reqNumsConflict(a, b)) return true;
      const relation = urlRelation(a, b);
      return relation === 'distinct' || (relation === 'no-key' && jdRefsConflict(a, b));
    }

    /**
     * How two same-employer rows are the same opening, at role tolerance
     * `exact`: 'report' when they are one report (the same single link in the
     * Report cell, or the same tracker number and exact title), 'title' when only
     * the exact title matches, or null.
     *
     * One report can be sent through two channels (an agency and direct, or
     * two agencies). Those are two submissions, so rows whose Via differs are
     * never 'report': at most their title matches, and the caller's status
     * guard decides. A blank Via is a direct application.
     *
     * Everything distinctOpenings() proves vetoes both (#4562, #1524). The same page with a language param on one URL only is
     * not a conflict, so the same report still matches, but it blocks the
     * title match. Fuzzy title matching is deliberately not used: it collapsed
     * sibling roles at one company.
     *
     * A shared tracker number alone is not identity: duplicate numbers are a
     * known artifact of the old merge bug (verify-pipeline Check 12).
     *
     * @param {object} a
     * @param {object} b
     * @returns {'report'|'title'|null}
     */
    function sameOpening(a, b) {
      if (distinctOpenings(a, b)) return null;
      const sameTitle = roleKey(a.role, 'exact') === roleKey(b.role, 'exact');
      if (normalizeVia(a.via || '') === normalizeVia(b.via || '')) {
        const targetA = singleReportTarget(a);
        if (targetA != null && targetA === singleReportTarget(b)) return 'report';
        if (a.num === b.num && sameTitle) return 'report';
      }
      if (urlRelation(a, b) === 'one-sided-language') return null;
      return sameTitle ? 'title' : null;
    }

    /**
     * The key rows group on when only an exact company and a role at the given
     * tolerance decide, with a blind row's channel folded in: company and role
     * alone cannot tell two anonymous openings apart. A company cell with no
     * letters or digits keys on its own spelling, as in companiesMatch().
     *
     * @param {object} row
     * @param {'exact'|'folded'} roleTolerance
     * @returns {string}
     */
    function openingKey(row, roleTolerance) {
      const company = companyKey(row).key || String(row.company ?? '').trim();
      const key = company + '::' + roleKey(row.role, roleTolerance);
      return isBlindRow(row) ? key + '::' + normalizeVia(row.via || '') : key;
    }

    return { stats, companyKey, bucketKey, sameEmployer, distinctOpenings, sameOpening, reportsMissingFrom, openingKey };
  }

  return {
    reportTarget, reportFile, resolveReportUrl, reportField, postingUrl,
    findDuplicate, snapshot,
  };
}
