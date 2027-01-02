/**
 * admission-gate.mjs — one decision for "does this posting go into
 * data/pipeline.md?", shared by the writers that are not scan.mjs (#5478).
 *
 * scan.mjs admits a posting only after the user's blacklist, title filter,
 * location filter and seen set (scan-history, pipeline and tracker, compared
 * as normalized URLs and by company and title). scan-hn, scan-interamt,
 * openrouter-runner and plugin ingest each built their own subset of that: none
 * read data/blacklist.md, Interamt and scan-hn kept private substring matchers, and the seen checks
 * compared raw URLs or the pipeline alone. The same portals.yml then gave a
 * different verdict depending on which command added the row.
 *
 * The gate is assembled from the scan.mjs pieces, so a change to any of those
 * rules reaches every writer. It never writes: the caller appends what it
 * admits and records whatever skip rows it already records.
 */

import {
  buildTitleFilter,
  buildLocationFilter,
  loadBlacklist,
  findBlacklistEntry,
  loadSeenUrls,
  scanHistoryPolicy,
  isOfferSeen,
  markOfferSeen,
  buildCompanyCanonicalizer,
  companyRoleDedupKey,
  languageFormsForDedup,
  loadDedupSnapshot,
  matchesSeenCompanyRole,
  normalizeRoleForDedup,
  recordForms,
  recordLanguages,
  requisitionIdsForDedup,
  resolveDedupIncludeLanguage,
  resolveDedupIncludeLocation,
} from '../scan.mjs';
import { normalizeCompany } from '../tracker-utils.mjs';
import { isTelegramPostPermalink } from './telegram-url.mjs';

/** Skip reasons, in the order the gate tests them. */
export const ADMISSION_REASONS = Object.freeze(['seen', 'blacklisted', 'title', 'location', 'duplicate-role']);

/**
 * The company and title half of scan.mjs's seen check, for every other scanner:
 * a job in the tracker, the pipeline or scan-history is the same job when it is
 * posted again under a new link. Company aliases, requisition ids and the
 * dedup_include_location / dedup_include_language settings count as they do
 * there, because every comparison is scan.mjs's own.
 *
 * A posting whose company or title has no letter or digit to compare has no such
 * identity and is never a match.
 * Neither is one under the name of an entry marked `aggregator: true`: those are
 * different employers' jobs. The name is compared after its alias, without
 * spaces and punctuation, since the sweep reads it from the board's address.
 *
 * @param {object} [config] - Parsed portals.yml.
 * @param {object} [options]
 * @param {string[]} [options.unnamedEmployers] - Names this source writes when
 *   it could not read the employer. Two such postings are not one company.
 * @param {(url: string, portal: string, listingKey: string) => any} [options.extraTokensFor] -
 *   For `seenUrls`, as in loadSeenUrls.
 */
export function loadSeenRoles(config = {}, { unnamedEmployers = [], extraTokensFor } = {}) {
  const settings = config ?? {};
  const canonicalize = buildCompanyCanonicalizer(settings.company_aliases);
  const includeLocation = resolveDedupIncludeLocation(settings);
  const includeLanguage = resolveDedupIncludeLanguage(settings);
  const unnamed = new Set(unnamedEmployers.map(canonicalize));
  const boardKey = (name) => normalizeCompany(canonicalize(name));
  const aggregators = new Set([settings.tracked_companies, settings.job_boards]
    .flatMap((entries) => (Array.isArray(entries) ? entries : []))
    .filter((entry) => entry?.aggregator === true)
    .map((entry) => boardKey(entry.name ?? entry.company))
    .filter(Boolean));
  const {
    seen: seenUrls,
    identityPromotableUrls,
    seenCompanyRoles: seen,
    seenCompanyRoleRequisitions: requisitions,
    locatedRequisitionsByBase: locatedRequisitions,
    seenCompanyRoleLanguages: languages,
    locatedLanguagesByBase: locatedLanguages,
  } = loadDedupSnapshot(scanHistoryPolicy(settings), canonicalize, { includeLocation, extraTokensFor });

  const hasText = (value) => /[\p{L}\p{N}]/u.test(value);

  function identify(offer) {
    const company = canonicalize(offer.company);
    if (!hasText(company) || !hasText(normalizeRoleForDedup(offer.title))) return null;
    if (unnamed.has(company) || isTelegramPostPermalink(offer.url)) return null;
    if (aggregators.size && aggregators.has(boardKey(offer.company))) return null;
    const baseKey = companyRoleDedupKey(offer.company, offer.title, canonicalize);
    return {
      baseKey,
      key: includeLocation ? companyRoleDedupKey(offer.company, offer.title, canonicalize, offer.location) : baseKey,
      requisition: requisitionIdsForDedup({ url: offer.url, text: offer.title, requisitionId: offer.requisitionId }),
      language: languageFormsForDedup(offer.language),
    };
  }

  return {
    /** loadSeenUrls().seen from the same read of the files. */
    seenUrls,
    /** loadSeenUrls().identityPromotableUrls, likewise. */
    identityPromotableUrls,

    /** Whether the user already has this company and title, or this run admitted it. */
    has(offer) {
      const id = identify(offer);
      return id !== null && matchesSeenCompanyRole(
        { key: id.key, baseKey: id.baseKey, seen, requisitions, locatedRequisitions, languages, locatedLanguages },
        id.requisition,
        includeLanguage ? id.language : [],
      );
    },

    /** Record a posting this run keeps, so a second link to the same job is a duplicate. */
    add(offer) {
      const id = identify(offer);
      if (id === null) return;
      seen.add(id.key);
      recordForms(requisitions, id.key, id.requisition);
      recordLanguages(languages, id.key, id.requisition, id.language);
      if (id.key === id.baseKey) return;
      recordForms(locatedRequisitions, id.baseKey, id.requisition);
      recordLanguages(locatedLanguages, id.baseKey, id.requisition, id.language);
    },
  };
}

/**
 * Build a gate for one run.
 *
 * Every dependency can be injected, which is how tests and callers with their
 * own filter (scan-hn's hn_hiring.keywords) use it. The defaults read the
 * user's files through scan.mjs, so they honor the data root and the
 * CAREER_OPS_* path overrides.
 *
 * @param {object} [options]
 * @param {object} [options.config] - Parsed portals.yml; supplies title_filter and location_filter.
 * @param {(title: string) => boolean} [options.titleFilter]
 * @param {(location: string, url: string, title: string) => boolean} [options.locationFilter]
 * @param {Map<string, object>} [options.blacklist] - As returned by loadBlacklist().
 * @param {Set<string>} [options.seen] - As returned by loadSeenUrls().seen. The gate adds to it.
 *   The default applies config's `scan_history.recheck_after_days`, as scan.mjs
 *   does: without it every URL stayed seen forever here, so a role scan.mjs let
 *   back in after the window was still refused by every other writer.
 * @param {ReturnType<typeof loadSeenRoles> | null} [options.roles] - The company and
 *   title check. null compares links only: for results whose title need not be
 *   the posting's own (plugin results),
 *   and the default for a caller that brings its own `seen`.
 * @param {string[]} [options.unnamedEmployers] - See {@link loadSeenRoles}.
 */
export function createAdmissionGate({
  config = {},
  titleFilter = buildTitleFilter(config?.title_filter),
  locationFilter = buildLocationFilter(config?.location_filter),
  blacklist = loadBlacklist(),
  seen: givenSeen,
  unnamedEmployers = [],
  roles = givenSeen ? null : loadSeenRoles(config, { unnamedEmployers }),
} = {}) {
  const seen = givenSeen ?? roles?.seenUrls ?? loadSeenUrls(scanHistoryPolicy(config)).seen;
  const counts = { admitted: 0, seen: 0, blacklisted: 0, title: 0, location: 0, duplicateRole: 0 };

  function reasonFor(offer, titleText) {
    if (isOfferSeen(offer, seen)) return 'seen';
    if (findBlacklistEntry(blacklist, offer.company || '', offer.url)) return 'blacklisted';
    if (!titleFilter(titleText)) return 'title';
    if (!locationFilter(offer.location || '', offer.url, offer.title || '', offer)) return 'location';
    if (roles?.has(offer)) return 'duplicate-role';
    return null;
  }

  /**
   * Judge one posting. Returns null when it is admitted, otherwise one of
   * ADMISSION_REASONS. The posting joins the run's seen set, so a second copy
   * later in the same run is reported as 'seen'; one left out as
   * 'duplicate-role' does not, and its copy gets that verdict again. An
   * admitted one also claims its company and title.
   *
   * @param {{url: string, company?: string, title?: string, location?: string}} offer
   * @param {object} [options]
   * @param {string} [options.titleText] - Text the title filter reads, when it is not offer.title.
   * @param {boolean} [options.claimRole] - false when the caller may still drop
   *   the posting; it calls `claimRole` itself for the ones it keeps.
   * @returns {null | 'seen' | 'blacklisted' | 'title' | 'location' | 'duplicate-role'}
   */
  function check(offer, { titleText = offer.title || '', claimRole = true } = {}) {
    const reason = reasonFor(offer, titleText);
    // As in scan.mjs, a known role does not claim its link: the same link in
    // another spelling would come back as 'seen', which some callers record.
    if (reason !== 'seen' && reason !== 'duplicate-role') markOfferSeen(offer, seen);
    if (reason === null && claimRole) roles?.add(offer);
    counts[reason === 'duplicate-role' ? 'duplicateRole' : reason ?? 'admitted']++;
    return reason;
  }

  return {
    titleFilter,
    counts,

    /** Whether the posting is already in scan-history, the pipeline, the tracker, or this run. */
    isSeen(offer) {
      return isOfferSeen(offer, seen);
    },

    /** Record a posting as handled this run without judging it (a failed extraction, say). */
    markSeen(offer) {
      markOfferSeen(offer, seen);
    },

    check,

    /** Claim the company and title of a posting `check` admitted with `claimRole: false`. */
    claimRole(offer) {
      roles?.add(offer);
    },

    /**
     * Split a batch into the admitted postings and the skipped ones by reason.
     *
     * @param {Array<object>} offers
     */
    partition(offers) {
      const admitted = [];
      const skipped = { seen: [], blacklisted: [], title: [], location: [], 'duplicate-role': [] };
      for (const offer of offers) {
        const reason = check(offer);
        if (reason) skipped[reason].push(offer);
        else admitted.push(offer);
      }
      return { admitted, skipped };
    },
  };
}

/**
 * One summary line of what the gate dropped, or '' when it dropped nothing.
 *
 * @param {{seen: number, duplicateRole?: number, blacklisted: number, title: number, location: number}} counts
 */
export function formatSkipCounts(counts) {
  const parts = [];
  if (counts.seen) parts.push(`${counts.seen} already seen`);
  if (counts.duplicateRole) parts.push(`${counts.duplicateRole} same role already known`);
  if (counts.blacklisted) parts.push(`${counts.blacklisted} blacklisted`);
  if (counts.title) parts.push(`${counts.title} title filter`);
  if (counts.location) parts.push(`${counts.location} location filter`);
  return parts.join(', ');
}
