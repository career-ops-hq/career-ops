// Type catalog for the provider plugin contract.
//
// This file is documentation-only — pure JSDoc @typedef annotations. The
// project is plain ESM JavaScript with no build step; provider authors can
// reference these types via `/** @typedef {import('./_types.js').Provider} Provider */`
// at the top of a `// @ts-check`-enabled file to get IDE hints. The runtime
// contract is enforced by scan.mjs (id presence, fetch is a function, fetch
// returns an array), not by these annotations.
//
// Prose companion (checklist, mandatory guards, tests): ADDING_A_PROVIDER.md
// in this directory.
//
// Files prefixed with _ are never loaded as providers by scan.mjs.

/**
 * Normalized job posting — the unit of currency throughout the scanner.
 *
 * @typedef {object} Job
 * @property {string} title    Required, non-empty after trim.
 * @property {string} url      Required, absolute URL — used as the dedup key.
 * @property {string} [applicationUrl] Optional direct application URL when the
 *                               source separates its canonical posting/detail
 *                               page from the downstream ATS application form
 *                               (Phenom `applyUrl`, CareerPuck `applyUrl`
 *                               alongside `publicUrl`). Absolute `http:` or
 *                               `https:` URL, omitted when absent or identical
 *                               to `url`. Matched as an alias of `url` during
 *                               deduplication and carried through pipeline and
 *                               JSON outputs.
 * @property {string} company  May be empty when the source can't expose it
 *                             at the list-page level; populated downstream.
 * @property {string} location May be empty.
 * @property {'remote' | 'hybrid' | 'onsite'} [workplaceType]
 *                               Workplace model, set only when the source
 *                               exposes a dedicated work-model field; a
 *                               provider without one omits it. Normalized to
 *                               lowercase: 'remote' | 'hybrid' | 'onsite'
 *                               (`_workplace-type.mjs` has the shared normalizer).
 *                               Never inferred from location text, title, or
 *                               `isRemote`. Omitted when unknown or unspecified.
 *                               Consumed by scan.mjs's opt-in `workplace_filter`.
 * @property {string[]} [locations] Places as the source lists them, one per
 *                               entry, before joining, without appended "Remote"
 *                               or work models. Omitted when empty.
 * @property {string} [country]  The source's country code when it exposes a
 *                               dedicated field (Lever's `country`), trimmed but
 *                               otherwise as given. We Work Remotely gives the
 *                               flag in `<country>`, read as its ISO code.
 *                               Omitted when absent or null.
 * @property {string} [description] Job description text, populated ONLY when the
 *                               provider's list payload carries it for free (no
 *                               extra per-job request — the scanner is zero-token),
 *                               or when a board opts into vdab/smartrecruiters-style
 *                               `fetchDetails` (bounded per-job enrichment, skipped
 *                               while probing). Lever/Ashby supply it via
 *                               `descriptionPlain`; most providers omit it.
 *                               Consumed by scan.mjs's content_filter; an
 *                               empty/absent value always passes the filter.
 * @property {string} [eligibilityText] The source's own statement of where the
 *                               job can be done or who may apply, when the
 *                               source gives it outside the job description:
 *                               `cryptocurrencyjobs.mjs` takes it from the
 *                               feed teaser ("can be done remotely anywhere in
 *                               the United States, or Canada"). Set it only to
 *                               that statement, never to a teaser or excerpt
 *                               as a whole. Read ONLY by scan.mjs's
 *                               country_eligibility_filter, which matches it
 *                               together with `description`; content_filter
 *                               and visa_filter never read it, so setting it
 *                               cannot make a posting look like it has a JD.
 *                               Omitted when the source has no such statement.
 * @property {string} [visaText] Text the source gives outside the job
 *                               description that may state visa sponsorship:
 *                               `startup-jobs.mjs` passes its feed teaser
 *                               ("... we offer visa sponsorship."). Unlike
 *                               `eligibilityText`, a whole teaser is fine here:
 *                               visa_filter only looks for its sponsorship
 *                               keywords, and a text without them gets the same
 *                               decision as no text. Read ONLY by scan.mjs's
 *                               visa_filter, which matches it together with
 *                               `description`; content_filter and
 *                               country_eligibility_filter never read it.
 *                               Omitted when the source has no such text.
 * @property {'full_time'|'part_time'|'contract'|'temporary'|'internship'} [employmentType]
 *                               The posting's employment type, normalized by
 *                               `normalizeEmploymentType()` in
 *                               `_employment-type.mjs` from the source's own
 *                               field; templates/portals.example.yml
 *                               (employment_type_filter) lists the providers
 *                               that set it and the field each reads.
 *                               Set ONLY from a dedicated field, never read out
 *                               of the title or description. Omitted when the
 *                               source has no such field or its value names no
 *                               known type ("Volunteer", "Other", "Permanent").
 *                               Spread `...employmentTypeField(raw)` into a Job
 *                               literal to get that. Read by scan.mjs's
 *                               employment_type_filter and written to
 *                               scan-history.tsv's `employment_type` column.
 * @property {string} [department] The department name the source gives in a
 *                               dedicated field: Ashby posting API
 *                               `department`, Lever `categories.department`,
 *                               Greenhouse `departments[].name`, Workable
 *                               widget `department`, SmartRecruiters
 *                               `department.label`, Recruitee `department`.
 *                               Whitespace runs collapse to one space and the
 *                               ends are trimmed. When the source lists several
 *                               (Greenhouse), the distinct names, sorted, joined
 *                               with " · ". Set ONLY from a dedicated field,
 *                               never read out of the title or description.
 *                               Omitted when the source has no such field or
 *                               its value is not a non-empty string. Spread
 *                               `...departmentTeamFields(department, team)`
 *                               from `_department-team.mjs` into a Job literal.
 * @property {string} [team]     The team name the source gives in a dedicated
 *                               field: Ashby posting API `team`, Lever
 *                               `categories.team`. Normalized and omitted as
 *                               `department` is.
 * @property {number} [postedAt] Epoch ms when the posting was published.
 *                               Omitted when the source doesn't expose a
 *                               usable date. scan.mjs ignores it; consumers
 *                               like scan-ats-full.mjs use it for recency
 *                               filtering.
 * @property {number} [minAgeDays] A lower bound on the posting's age in days,
 *                               set only when postedAt is absent but the
 *                               source states one (Workday "Posted 30+ Days
 *                               Ago" → 30). scan.mjs's age and posted-date
 *                               filters drop the posting when the bound puts
 *                               it outside their window (#7514).
 * @property {{min?: number, max?: number, currency?: string, period?: string, posted?: {min?: number, max?: number}}} [salary]
 *                               Annualized compensation, attached ONLY when the
 *                               source exposes real figures — never inferred
 *                               (`ashby.mjs` is the reference shape; most
 *                               providers omit it). `min` / `max` stay annualized;
 *                               at least one of `min` / `max` is present; most
 *                               providers normalize both bounds (filling a
 *                               one-sided range from the other), but some —
 *                               e.g. `agentic-jobs.mjs` — leave the absent bound
 *                               off rather than coerce it. scan.mjs's
 *                               salary_filter reads `min ?? max` and tolerates
 *                               either bound alone.
 *                               `period` is the normalized pay period string
 *                               ('hour' | 'day' | 'week' | 'month' | 'year')
 *                               when the source posts in a base unit; omitted for
 *                               sub- or multi-unit intervals ('2 WEEK', '0.5 MONTH').
 *                               `posted` holds the source's as-posted bounds in
 *                               that period: never annualized, no one-sided fill
 *                               (an absent bound stays absent), and omitted when
 *                               `period` is absent or neither bound is given.
 *                               `currency` is the source's currency string,
 *                               upper-cased by most providers (`''` or absent
 *                               when the source gives none); it is not validated
 *                               as an ISO code, and the filter compares it
 *                               case-insensitively. Consumed by scan.mjs's
 *                               salary_filter and rendered into pipeline.md's
 *                               compensation column via formatCompensation(); an
 *                               empty/absent value always passes the filter.
 *                               `adp-workforcenow.mjs` is another producer.
 * @property {string} [externalId] The ATS's own id for this POSTING, where the
 *                               source exposes one (`git grep -n externalId
 *                               providers/` lists the providers that set it).
 *                               Unique within that ATS, not across employers —
 *                               pair it with the source if you key on it. Not
 *                               read by the scanner, whose per-posting identity
 *                               is the URL plus, where a provider sets it,
 *                               `listingIdentity` below. Left unset when the
 *                               source exposes no posting id — never filled
 *                               with a requisition id, which is shared by
 *                               sibling postings.
 * @property {{ats_provider: string, board_slug: string, posting_id: string}} [listingIdentity]
 *                               The posting's ATS-native identity
 *                               (docs/listing-fingerprint.md): which ATS, which
 *                               board on it, which posting on that board. Set it
 *                               only when the payload carries a stable posting
 *                               id; `git grep -l listingIdentity providers/`
 *                               lists the providers that do (`lever.mjs` and
 *                               `join.mjs` are short references).
 *                               - `ats_provider`: a lowercase slug
 *                                 (`/^[a-z][a-z0-9_-]*$/`), the provider's `id`.
 *                               - `board_slug`: the full board namespace the
 *                                 provider already resolved to fetch the board
 *                                 (company slug, account slug, tenant subdomain).
 *                               - `posting_id`: the posting's own id from the
 *                                 payload, never parsed out of a URL and never a
 *                                 requisition id (shared by sibling postings).
 *                               All three are opaque strings: no trimming, case
 *                               folding or decoding. A source whose ids are
 *                               integers renders a safe integer in its one
 *                               decimal form (`greenhouse.mjs`, `join.mjs`); a
 *                               source whose ids are strings never coerces a
 *                               stray number (`smartrecruiters.mjs`), since `1`
 *                               and `"1"` must not become one listing.
 *                               Omit the key when any part is missing, empty,
 *                               padded or carries a control character: the row
 *                               then falls back to URL dedup. scan.mjs uses the
 *                               derived key as a dedup token next to the URL, so
 *                               the same posting reached at two URLs is one row,
 *                               and writes it to scan-history.tsv's
 *                               `listing_key` column. The URL stays the
 *                               primary dedup key.
 * @property {string} [requisitionId] The EMPLOYER's requisition id — the
 *                               schema.org/JobPosting `identifier` concept — from
 *                               wherever the ATS exposes it: a dedicated payload
 *                               field, or the posting URL when the ATS encodes it
 *                               there. `git grep -n requisitionId providers/`
 *                               lists the providers that set it.
 *
 *                               ⚠ MANY-TO-ONE WITH POSTINGS. This is a REQ key,
 *                               not a posting key, and must NEVER be used alone to
 *                               conclude two rows are the same opening. Measured on
 *                               Affirm's live board: 181 postings carry 118 distinct
 *                               requisition_ids, and 61 of those cover more than one
 *                               posting — JR103863 alone spans four, including
 *                               "Engineering Manager, ML Platform" AND "Senior
 *                               Engineering Manager, ML Platform" across US and
 *                               Canada. Keying dedup on it merges two different
 *                               levels of a role. That is by design: Google's own
 *                               guidance calls `identifier` useful "when the same
 *                               role exists at multiple locations".
 *
 *                               Correct use: an ADVISORY grouping signal ("possible
 *                               repost / sibling req"), always paired with employer
 *                               and, where it matters, location. Per-posting
 *                               identity is the URL (and `listingIdentity`,
 *                               where set). scan.mjs's company+role dedup
 *                               reads it only in the safe direction: two
 *                               same-titled postings with DIFFERENT ids are two
 *                               requisitions. Written to scan-history.tsv. The
 *                               scanner compares it as given (case folded), so
 *                               report it in canonical form: any normalization,
 *                               such as dropping an ATS repost suffix, happens in
 *                               the provider.
 * @property {number} [trustScore] 0-100 trust score from _trust-validator.mjs.
 * @property {string[]} [trustFlags] Flags raised by trust validation (e.g.
 *                                   'invalid_url', 'suspicious_domain').
 * @property {'high'|'medium'|'low'} [trustLevel] Classification derived from
 *                                                 trustScore.
 * @property {string} [language] Language the posting is written in, as the
 *                               source names it: a code (`de`, `en-GB`,
 *                               `en_GLOBAL`) or a name (`German`). Prefer the
 *                               code when the source offers both. Consumers
 *                               reduce a code to its canonical language subtag
 *                               (`en-GB`, `en_GLOBAL` → `en`; `deu` → `de`) and
 *                               compare anything else whole, case-folded.
 *                               Omitted when the source doesn't say. Consumed
 *                               by scan.mjs's opt-in
 *                               `scan_history.dedup_include_language` and
 *                               `preferred_languages`, and written to
 *                               scan-history.tsv. A source that
 *                               serves every language version of a posting at
 *                               one URL, told apart by a `language` / `lang` /
 *                               `locale` param, returns one Job per version,
 *                               each with `language` set and that param on its
 *                               `url`, the posting's own default language
 *                               first: the URL dedup resolves a seen row of
 *                               unknown language to the first version when no
 *                               title tells it apart. A candidate's language
 *                               is only ever this field, never read from its
 *                               URL, so a version without it stays a duplicate.
 */

/**
 * Result returned by the trust validator for a single job posting.
 *
 * @typedef {object} TrustResult
 * @property {number} score       0-100, where 100 = fully trusted.
 * @property {string[]} flags     Flags raised (e.g. 'invalid_url', 'suspicious_domain').
 * @property {'high'|'medium'|'low'} level  Classification: 90-100 high, 60-89 medium, 0-59 low.
 */

/**
 * A single portal entry from `portals.yml` — `tracked_companies` or `job_boards`.
 *
 * Provider-specific fields are opaque to scan.mjs and validated by the
 * provider itself. Examples in current providers: `api`, `careers_url`.
 * Providers read these directly off the entry object — no schema enforcement
 * at the framework level.
 *
 * @typedef {object} PortalEntry
 * @property {string}             name             User-facing label; appears in logs and placeholders.
 * @property {boolean}            [enabled]        Default: true.
 * @property {string}             [careers_url]    Public listing URL; consumed by detect().
 * @property {string}             [api]            JSON API URL; used directly by greenhouse/ashby providers.
 * @property {string}             [provider]       Explicit provider id — bypasses detect().
 * @property {('http')}           [transport]      Default: 'http'. Reserved for future transports.
 * @property {number}             [max_pages]      Provider-specific pagination cap (avature, workday).
 * @property {string}             [offset_param]   avature only: pins the pagination query key and disables the
 *                                                 provider's jobOffset→offset self-heal. Rarely needed — an
 *                                                 escape hatch for a tenant the auto-switch can't resolve.
 */

/**
 * Returned by `detect()` when a provider claims an entry. `url` is
 * informational (used in logs); routing only checks for a non-null return.
 *
 * @typedef {object} DetectHit
 * @property {string} url
 */

/**
 * Options forwarded to the underlying `fetch` call, plus the body ceiling the
 * capped readers consume themselves (never reaching fetch — undici ignores
 * unknown init keys either way).
 *
 * @typedef {object} FetchOptions
 * @property {number}                [timeoutMs]
 * @property {Object<string,string>} [headers]
 * @property {string}                [method]
 * @property {(string|null)}         [body]
 * @property {('error'|'follow'|'manual')} [redirect]
 * @property {number}                [maxBytes] Response-body ceiling for fetchJson/fetchText; defaults to _http.mjs DEFAULT_MAX_BODY_BYTES. Over-cap throws `code: 'response_too_large'`.
 * @property {string}                [charset] fetchText / fetchJson: decode the body with this encoding (a WHATWG label such as `windows-1252`) instead of UTF-8, for a page served in a legacy single-byte encoding. An unknown label throws before the request.
 * @property {(res: { status: number, headers: Headers }) => void} [onResponse] Called with the response (status and headers) before the body is read, including on a non-2xx just before it throws. themuse.mjs reads `cf-mitigated` this way.
 */

/**
 * What scan.mjs hands to provider.fetch(). For Phase A only `transport: 'http'`
 * is implemented; the shape reserves room for future transports without
 * breaking the contract.
 *
 * @typedef {object} Context
 * @property {('http')} transport
 * @property {(url: string, opts?: FetchOptions) => Promise<string>}  fetchText
 * @property {(url: string, opts?: FetchOptions) => Promise<unknown>} fetchJson
 * @property {(url: string, opts?: FetchOptions) => Promise<Response>} fetchResponse  Raw Response (timeout + non-2xx guard applied); for providers needing response headers.
 * @property {((url: string, opts?: FetchOptions, onText: (text: string) => Promise<void> | void) => Promise<{bytes: number, complete: boolean}>)} [fetchStream]
 *                              Optional streaming text reader for a provider that reads one
 *                              large document (level.mjs): present only when the caller
 *                              supplies it (tests); otherwise the provider uses the shared
 *                              fetchTextStream from _http.mjs. One request either way.
 * @property {number} [maxPages] Optional pagination hint. When set (verify-portals.mjs's
 *                              health probe passes 1), a paginating provider SHOULD stop
 *                              after this many pages — the probe only needs the first page
 *                              to tell a live board from a broken one, and must not walk an
 *                              entire careers site. Providers that ignore it stay correct:
 *                              the probe caps their requests defensively via the context's
 *                              own fetch functions.
 * @property {(ms: number) => Promise<void>} [sleep] Optional cross-provider pacing hook used by
 *                              paginating providers (avature, workday) to throttle between page
 *                              requests. May be absent — providers fall back to a native
 *                              `setTimeout`-based delay.
 * @property {boolean} [dedupIncludeLanguage] Whether the scan keeps language versions of
 *                              one posting apart (`scan_history.dedup_include_language`).
 *                              A provider whose extra language versions cost extra
 *                              requests fetches them only when this is true; otherwise
 *                              the scan keeps one version per posting and drops the rest.
 * @property {(language: string) => number} [preferredLanguageRank] Present only when
 *                              portals.yml sets `preferred_languages`: the place of a
 *                              language code in that list, best first, or -1 when it is
 *                              not there. It compares codes by the scan's own rules
 *                              (`en-GB` = `en`), so a provider passes its codes as the
 *                              source names them. A provider that returns language
 *                              versions selectively also returns the ranked ones, after
 *                              each posting's default version; scan.mjs then keeps the
 *                              best-ranked version where it keeps one per posting.
 * @property {(title: string) => boolean} [titleWanted] Present only in scan.mjs runs whose
 *                              entry filters on title: this scan's own title decision
 *                              (title_filter, overrides included). A provider that pays an
 *                              extra request per posting (workday's multi-location detail
 *                              GETs, sitemap's fetchDetails) spends it only on postings
 *                              this returns true for, so detail requests scale with the
 *                              relevant postings, not the board. It never drops a row: the
 *                              provider still returns every posting and scan.mjs filters.
 *                              Absent in verify-portals and tests.
 * @property {{get: (key: string) => any, set: (key: string, value: any) => void, delete: (key: string) => void}} [idCache]
 *                              This provider's slice of the store in provider-id-cache.mjs:
 *                              values it resolved on an earlier scan (a board id that only
 *                              a careers-page request reveals), kept between runs. Present
 *                              in scan.mjs and scan-ats-full.mjs runs, absent elsewhere
 *                              (verify-portals, tests), so a provider must work without it.
 *                              Values are stored as JSON.
 * @property {(message: string) => void} [info] Where a provider's informational lines go
 *                              (providerInfo() in _http.mjs): notes about one board that
 *                              are not failures. scan-ats-full.mjs passes one that prints
 *                              only under --verbose. Absent, the line goes to stderr.
 *                              Warnings and failures never go through it.
 */

/**
 * The provider contract — the default export of every providers/*.mjs file
 * (excluding _-prefixed shared helpers).
 *
 * @typedef {object} Provider
 * @property {string} id                                                       Unique across all loaded providers.
 * @property {((entry: PortalEntry) => (DetectHit | null))} [detect]           Optional auto-detection.
 * @property {(entry: PortalEntry) => (string | undefined)} [fetchHost]        Optional.
 *   Hostname that fetch() requests, when that host is not detect().url.
 *   scan.mjs uses the string as the per-host concurrency key. Omit it when
 *   detect().url, api, or careers_url already names that host.
 * @property {{limit: number}} [fetchConcurrencyGroup]                      Optional.
 *   A parallel board scan limit shared by every entry for this provider,
 *   including entries that use different hostnames.
 * @property {(entry: PortalEntry, ctx: Context) => Promise<Job[] & {queryScope?: {config: string, queries: string[]}}>} fetch
 *   Required. Attach queryScope when the returned jobs cover keyword queries
 *   only, even when every query was read to completion.
 * @property {((job: Job) => (string | null))} [dedupKey]                     Optional. A
 *   provider-scoped identifier for a job, precise where URL normalization
 *   isn't — e.g. a Workday requisition ID, so the same posting served under
 *   several sites of one tenant (different paths/hosts) collapses to one key
 *   (#3439). Return null when no such key is derivable for a given job;
 *   callers then fall back to normalizeUrlForDedup(job.url) as before.
 */

export {};
