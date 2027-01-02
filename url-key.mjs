/**
 * url-key.mjs — canonical posting-URL key for deterministic tracker dedup.
 *
 * Two URLs that point to the same job posting must produce the same key so the
 * merge can upsert on it (the stable natural key — see merge-tracker.mjs Pass 0).
 *
 * UNDER-STRIP ON PURPOSE. The two failure modes are asymmetric:
 *   - over-normalizing collapses two genuinely different postings into one key
 *     → a SILENT merge / data loss (the exact bug this whole change fixes);
 *   - under-normalizing leaves two spellings of the SAME posting as two keys
 *     → a VISIBLE duplicate row you can see and fix.
 * So we strip only a denylist of known tracking params, lowercase the host,
 * force https, drop non-identity fragments + a trailing slash, and sort the
 * remaining query — and KEEP every functional query param (e.g. gh_jid, which
 * on some corporate-hosted Greenhouse boards is the canonical posting id).
 *
 * This mirrors RFC 3986 §6, whose comparison ladder runs simple-string →
 * syntax-based → scheme-based → protocol-based, and whose stated design goal is
 * to "minimize false negatives while strictly avoiding false positives" — the
 * same asymmetry above. Case and trailing-dot-segment handling are §6.2.2
 * syntax-based normalization and are always safe. Dropping query parameters is
 * NOT: the RFC puts scheme/protocol-specific knowledge on a higher rung that
 * requires knowing the resource. So the denylist stays narrow and literal, and
 * generic names (ref, source, src) are deliberately NOT stripped — they are
 * functional on some boards, and stripping them would merge two distinct
 * postings, which is the failure direction the RFC tells us to avoid. The one
 * place they are ignored is the comparison of two spellings of one posting on
 * an ATS host that keeps the posting in its path (sameFoldedPosting()): there
 * the resource is known, and the path, not the query, names the posting.
 *
 * NO KEY IS NOT A KEY. An input that is not a usable http(s) posting URL
 * returns '' — never a lowercased-string stand-in. A placeholder like "N/A" or
 * "TBD" is a sentinel for a MISSING value, and SQL's three-valued logic is the
 * settled answer here: NULL is never equal to NULL, and a comparison against it
 * is UNKNOWN rather than true. Returning s.toLowerCase() gave every "N/A" row
 * one shared key, so unrelated employers compared equal on it.
 *
 * The tracker scripts compare posting URLs through it, and scan.mjs takes its
 * fragment and language-param handling from it, so the scanner and the tracker
 * do not keep two copies that can drift apart.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkedInCanonicalKey, linkedInPathJobId } from './lib/linkedin-url.mjs';
import { resolveHimalayasPosting } from './lib/himalayas-url.mjs';

// Query params that identify a click/campaign, never the posting itself. Keep
// this list literal and board-specific; see the RFC note above on why generic
// names are absent.
const TRACKING_PARAMS = [
  /^utm_/i, /^gh_src$/i, /^fbclid$/i, /^gclid$/i,
  /^mc_cid$/i, /^mc_eid$/i, /^igshid$/i, /^_hsenc$/i, /^_hsmi$/i, /^trk$/i, /^trackingid$/i,
  /^msclkid$/i, /^gbraid$/i, /^wbraid$/i, /^yclid$/i, /^ttclid$/i, /^twclid$/i, /^li_fat_id$/i, /^mkt_tok$/i,
];

// The generic names `source`, `src` and `ref` stay out of TRACKING_PARAMS (see
// the RFC note above), but their VALUE can settle it: `source=LinkedIn` or
// `src=Job Boards: LinkedIn` names the board a click came from, never a
// posting. Only these channel values are dropped; any other value, such as an
// Ashby `source=rLVNdemx1O` or a board's own `src=board`, is kept.
const CHANNEL_PARAM_NAMES = /^(?:source|src|ref)$/i;
const CHANNEL_PARAM_VALUE = /^(?:job\s*boards?\s*:\s*)?(?:linkedin\d*|linkedinjp|indeed|glassdoor|ziprecruiter|wellfound|dice|trueup)$/i;

function decodeQueryPart(part) {
  try {
    return decodeURIComponent(part.replace(/\+/g, ' '));
  } catch {
    return part;
  }
}

/**
 * Removes click and campaign tracking from a posting URL and changes nothing
 * else. It is meant for the URL a person reads and opens (a pipeline.md row),
 * not for comparing URLs: normalizeUrl, postingIdentityKey and canonicalJobKey are
 * the keys.
 *
 * Drops every TRACKING_PARAMS name, plus `source`/`src`/`ref` when the value
 * names a referral channel (CHANNEL_PARAM_VALUE). Kept params keep their order
 * and their original encoding. The scheme, host and path are left as written,
 * and so is everything after the first `#`, even a `?` inside it. A URL with a
 * second `?` in its query is returned unchanged, because where its query ends
 * is ambiguous; so is anything that does not parse as an http(s) URL.
 *
 * @param {string} raw
 * @returns {string}
 */
export function stripTrackingParams(raw) {
  if (typeof raw !== 'string') return raw;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return raw;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return raw;
  // A `?` inside the fragment is not a query: the URL's query ends at the
  // first `#`, so a fragment that starts first leaves nothing to strip.
  const queryStart = raw.indexOf('?');
  const hashStart = raw.indexOf('#');
  if (queryStart < 0 || (hashStart >= 0 && hashStart < queryStart)) return raw;
  const query = raw.slice(queryStart + 1, hashStart < 0 ? undefined : hashStart);
  if (query.includes('?')) return raw;
  const kept = query.split('&').filter((pair) => {
    if (!pair) return false;
    const eq = pair.indexOf('=');
    const key = decodeQueryPart(eq < 0 ? pair : pair.slice(0, eq));
    const value = eq < 0 ? '' : decodeQueryPart(pair.slice(eq + 1)).trim();
    if (TRACKING_PARAMS.some((re) => re.test(key))) return false;
    if (CHANNEL_PARAM_NAMES.test(key) && CHANNEL_PARAM_VALUE.test(value)) return false;
    return true;
  });
  const rebuilt = kept.join('&');
  if (rebuilt === query) return raw;
  return raw.slice(0, queryStart)
    + (rebuilt ? `?${rebuilt}` : '')
    + (hashStart < 0 ? '' : raw.slice(hashStart));
}

// Multi-employer job boards that re-list requisitions hosted elsewhere. One
// opening routinely carries a LinkedIn URL, an Indeed URL and the employer's
// own ATS URL at the same time, so two of these URLs are two spellings of an
// unknown posting rather than two postings. Registrable domains only; keep the
// list literal and conservative, for the same reason TRACKING_PARAMS is. Adding
// an employer-controlled host here would let a fuzzy title collision merge two
// genuinely distinct requisitions, which is the silent failure direction.
// The scraper list is shared with scan.mjs (data-static/aggregator-domains.txt,
// #4263) so a newly discovered reposter is added in ONE place.
//
// It does not answer this module's question on its own. That file lists hosts
// that SCRAPE AND REPOST, and deliberately omits the big job boards because
// companies post to them directly as a primary board — its header says exactly
// that about indeed.com. url-key.mjs asks something broader: is this URL
// EMPLOYER-CONTROLLED? For a board that carries a company's own posting under
// its own URL the answer is still no, because the same requisition also lives
// on the employer's ATS, which is the duplicate this module exists to collapse.
//
// So the shared file is the base and these are layered on top, each named with
// the reason it is absent there. Dropping any of them would silently un-fix the
// case this whole change is for: one posting seen on LinkedIn and on the
// employer board landing twice.
const AGGREGATOR_SUPPLEMENT = [
  'indeed.com',      // primary board; excluded from the shared file by its header
  'linkedin.com',    // primary board; employers post directly
  'glassdoor.com',   // primary board; employers post directly
  'ziprecruiter.com', // primary board; employers post directly
  'dice.com',        // primary board for tech; employers post directly
  'wellfound.com',   // primary board for startups; employers post directly; providers/wellfound.mjs
  'arbeitsagentur.de', // multi-employer board; providers/arbeitsagentur.mjs (#8844)
  // More specific before its parent: app posting IDs and company/job slugs
  // are different identity schemes, not evidence of different requisitions.
  'app.welcometothejungle.com', // board with opaque /jobs/{id} URLs
  'welcometothejungle.com', // both www and app boards; providers/wttj.mjs (#8844)
  'ycombinator.com', // portfolio-company jobs, not YC's own employer board (#8844)
  'getro.com',       // hosted multi-employer boards; vanity domains come from portals.yml (#8844)
  // Boards this repository's own scanner reads (#3652). Each host is emitted by
  // the provider named beside it, so a row arriving through scan, pipeline and
  // evaluate carries one of these URLs rather than an employer-controlled one.
  //
  // They belong here rather than in the shared file for the same reason
  // indeed.com does, and the cost of getting it wrong is concrete: the shared
  // file also drives the "Possible aggregator reposts" warning in scan.mjs,
  // which prints a line per offer whose host it lists. Listing a board the
  // scanner itself reads there would flag EVERY offer that board returns as a
  // suspected repost of itself, on every run. A warning that fires on its own
  // input teaches people to skip reading it, and then it stops working for the
  // scraped reposts it exists to catch.
  'remoteok.com',       // board-wide remote feed; providers/remoteok.mjs
  'jobicy.com',         // board-wide remote feed; providers/jobicy.mjs
  'remotive.com',       // board-wide remote feed; providers/remotive.mjs
  'workingnomads.com',  // board-wide remote feed; providers/workingnomads.mjs
  'himalayas.app',      // multi-employer remote board, board-controlled URLs; providers/himalayas.mjs
  'weworkremotely.com', // multi-employer remote board, board-controlled URLs; providers/weworkremotely.mjs
  'nodesk.co',          // multi-employer remote board, board-controlled URLs; providers/nodesk.mjs
  'jobspresso.co',      // multi-employer remote board, board-controlled URLs; providers/jobspresso.mjs
  'themuse.com',        // multi-employer board, board-controlled URLs; providers/themuse.mjs
  'arbeitsagentur.de',  // German federal job board, board-controlled URLs; providers/arbeitsagentur.mjs (#8844)
  'welcometothejungle.com', // multi-employer board, board-controlled URLs; providers/wttj.mjs (#8844)
  'echojobs.io',        // multi-employer board; providers/echojobs.mjs is retired (#2976), so historical rows only
  'cryptocurrencyjobs.co', // multi-employer crypto board, board-controlled URLs; providers/cryptocurrencyjobs.mjs
  // Job boards and search sites that list many employers' jobs under their own URLs.
  // Kept here, not in the shared file, so scan.mjs's repost warning does not fire on them.
  'builtinchicago.org',   // board (Built In city site)
  'builtinchicago.com',   // board (the same site's .com host)
  'builtinnyc.com',       // board (Built In city site)
  'builtinseattle.com',   // board (Built In city site)
  'builtincharlotte.com', // board (Built In city site)
  'builtinlondon.uk',     // board (Built In city site)
  'builtinbristol.uk',    // board (Built In city site)
  'web3.career',          // board (crypto/web3)
  'cryptojobslist.com',   // board (crypto/web3)
  'realworkfromanywhere.com', // board (remote)
  'removiet.com',         // board (remote tech, Vietnam)
  'jobs.recruiter.com',   // board
  'jobs.net',             // board (DirectEmployers network)
  'dejobs.org',           // board (DirectEmployers network)
  'jobgether.com',        // board, lists jobs for partner employers it does not name
  'tealhq.com',           // board
  'jobs.chicagobusiness.com', // board
  'startup.jobs',         // board
  'mediabistro.com',      // board
  'jobs.nodegree.com',    // board
  'ziprecruiter.ie',      // board (regional ZipRecruiter)
  'simplyhired.ie',       // board (regional SimplyHired)
  'resumegeni.com',       // board
  'findroles.com',        // board
  'aijobs.net',           // board
  'aijobs.app',           // board
  'voiceaispace.com',     // board
  'theladders.com',       // board
  'resuminder.com',       // board
  'itviec.com',           // board
  'itjobswatch.co.uk',    // board
  'flexjobs.com',         // board
  'career.com',           // board
  'tryapplynow.com',      // board
  'simplify.jobs',        // board
  'remotestack.in',       // board
  'pnet.co.za',           // board
  'legalalphabet.com',    // board
  'hirebase.org',         // board
  'founditgulf.com',      // board
  'found.dev',            // board
  'expertini.work',       // board (regional Expertini)
  'careerjet.co.in',      // board (regional Careerjet)
  'jobsora.com',          // board
  'thejob.dev',           // board
  'talentmate.com',       // board
  'jobera.com',           // board
  'efinancialcareers.com', // board
  'careerbeacon.com',     // board
  'ai-governance-jobs.com', // board
  'source-mate.jobboardly.com', // board (a Jobboardly-hosted board)
  // Public job banks run by a state.
  'illinoisjoblink.illinois.gov', // job bank
  'joblink.delaware.gov', // job bank
  'passwp.com',           // board
  'jobs.anitab.org',      // association board
  'jobs4women.net',       // board
  'randstadusa.com',      // staffing-agency board
  'jobsinforex.com',      // board
  // Venture-capital portfolio boards.
  'jobs.airtree.vc',      // portfolio board
  'jobs.dawncapital.com', // portfolio board
  'jobs.sapphireventures.com', // portfolio board
  'jobs.accel.com',       // portfolio board
  'jobs.foundationcapital.com', // portfolio board
  'jobs.dcg.co',          // portfolio board
  'jobs.solana.com',      // portfolio board (Solana ecosystem)
  // Association boards.
  'careers.acams.org',    // association board
  'jobs.garp.org',        // association board
  'jobs.hiringourheroes.org', // association board
];

/** Path to the shared scraper list, overridable the same way scan.mjs allows. */
const AGGREGATOR_DOMAINS_PATH = process.env.CAREER_OPS_AGGREGATOR_DOMAINS
  || join(dirname(fileURLToPath(import.meta.url)), 'data-static/aggregator-domains.txt');

// Read once, lazily: this module is imported by merge-tracker.mjs and scan.mjs
// on every run, and it stays a pure function module until something actually
// asks about an aggregator.
//
// Read directly rather than importing scan.mjs's loader: scan.mjs already
// imports THIS module, so depending on it back would be a cycle and would pull
// scan.mjs's whole import graph into merge-tracker's path.
let aggregatorDomainsCache = null;
function aggregatorDomains() {
  if (aggregatorDomainsCache) return aggregatorDomainsCache;
  const domains = new Set(AGGREGATOR_SUPPLEMENT);
  try {
    for (let line of readFileSync(AGGREGATOR_DOMAINS_PATH, 'utf-8').replace(/\r/g, '').split('\n')) {
      line = line.trim();
      if (!line || line.startsWith('#')) continue;
      const domain = line.split('#')[0].trim().toLowerCase();
      if (domain) domains.add(domain);
    }
  } catch (err) {
    // Losing the shared file is NOT a no-op, and an earlier version of this
    // comment claimed it was. Every domain in that file is one this module
    // turns on, so without it those hosts stop reading as aggregators and
    // their URL mismatches start counting as employer-controlled evidence,
    // which BLOCKS a merge. That is the under-merge direction — a visible
    // duplicate row the user can fix — rather than the silent over-merge, so
    // carrying on is the right call. It is still a behaviour change worth
    // being loud about.
    //
    // A missing file at the DEFAULT path is the one case that stays quiet: a
    // partial checkout legitimately lacks it. Anything else is the operator
    // being wrong about something they asked for — a bad
    // CAREER_OPS_AGGREGATOR_DOMAINS path, a directory, an unreadable file —
    // and swallowing all of those identically is how a misconfiguration runs
    // for months looking like normal operation.
    const overridden = Boolean(process.env.CAREER_OPS_AGGREGATOR_DOMAINS);
    if (err?.code !== 'ENOENT' || overridden) {
      console.warn(
        `Warning: could not read aggregator domains from ${AGGREGATOR_DOMAINS_PATH} (${err?.code || err}). `
        + 'Falling back to the built-in supplement; hosts listed only in that file will not be treated as '
        + 'aggregators, so some duplicate rows may stop collapsing.',
      );
    }
  }
  aggregatorDomainsCache = domains;
  return aggregatorDomainsCache;
}

/**
 * Fold a hostname to its comparison form: lowercase, with the DNS root label
 * dropped.
 *
 * `example.com.` and `example.com` are the same name — the terminal dot is the
 * root label written explicitly — but WHATWG URL preserves it verbatim. Both
 * exported functions below parse the host themselves, so without one shared
 * fold the same posting yields two keys in `normalizeUrl` (dedup sees two rows
 * where there is one) AND slips past `isAggregatorUrl` (an aggregator gets
 * treated as an employer board, which is the direction that turns a non-signal
 * back into false evidence of a distinct requisition).
 *
 * Exactly one dot is stripped. `example.com..` is not a valid host, so it is
 * left alone rather than silently repaired into a key that would match a real
 * posting, and a bare root host is left as-is — rejecting it is a separate
 * decision this does not make.
 *
 * @param {string} host - A hostname from a parsed URL.
 * @returns {string} The folded hostname.
 */
function foldHostname(host) {
  const h = String(host).toLowerCase();
  return h.length > 1 && h.endsWith('.') && !h.endsWith('..') ? h.slice(0, -1) : h;
}

// Posting-ID extractors, keyed by the registrable aggregator domain above.
//
// WHY AN ID AND NOT THE HOST. "Aggregator on either side → unknown" is too
// coarse: it also swallows two DIFFERENT requisitions listed on the SAME board,
// and folding those rewrites an Applied row's URL to a posting nobody applied
// to. The host itself cannot separate the two cases — the posting ID can.
//
// ONLY VERIFIED SHAPES GO IN HERE, and an unmapped board is not a defect. A
// guessed regex that reads two spellings of one posting as two IDs splits that
// posting into two rows, which is the failure direction this file exists to
// avoid; a missing extractor merely leaves the pair UNKNOWN, i.e. exactly the
// behaviour shipped for #3652. LinkedIn and Indeed are the shapes this repo already
// resolves in liveness-api.mjs (see its `linkedin` provider) and exercises in
// tests/liveness-api-linkedin.test.mjs — not inferred from the URLs' looks.
// Himalayas and Jobicy (#4469, part 2) are the boards the scanner itself emits
// (providers/himalayas.mjs, providers/jobicy.mjs), checked against their own
// feeds: every Himalayas `guid` is /companies/{companySlug}/jobs/{jobSlug} and
// the feed's `applicationLink` is that URL plus utm params; every Jobicy `url`
// is /jobs/{id}-{slug} where {id} equals the feed item's numeric `id`.
// Wellfound is read by providers/wellfound.mjs, whose job URLs are
// /jobs/{id}-{slug} with the listing's numeric `id`.
//
// Extractors are keyed on the DOMAIN, never on the path: `/jobs/view/{id}` is
// also Workable's employer-board shape, where it means something else.
const AGGREGATOR_POSTING_ID = {
  // Match the reference decoding in liveness-api.mjs: one URI decode plus
  // the detail page's special twice-encoded slash, never a second full decode.
  'arbeitsagentur.de': (u) => {
    const match = /^\/jobsuche\/jobdetail\/([^/]+)\/?$/.exec(u.pathname);
    if (!match) return null;
    try { return decodeURIComponent(match[1]).replace(/%2f/gi, '/'); }
    catch { return null; }
  },
  // The existing app board exposes opaque IDs. Keep its domain separate
  // from the website's company-scoped slug IDs; those pairs remain UNKNOWN.
  'app.welcometothejungle.com': (u) => /^\/jobs\/([a-z0-9_-]+)\/?$/i.exec(u.pathname)?.[1] ?? null,
  // providers/wttj.mjs emits organization.slug + job.slug. The locale is a
  // URL alias, while the company scopes the slug just as on Himalayas.
  'welcometothejungle.com': (u) => {
    const match = /^\/[a-z]{2}(?:-[a-z]{2})?\/companies\/([a-z0-9_-]+)\/jobs\/([a-z0-9_-]+)\/?$/i.exec(u.pathname);
    return match ? `${match[1]}/${match[2]}` : null;
  },
  // Public YC company postings carry a case-sensitive seven-character job
  // token (or numeric ID); the company and human-readable title may change.
  'ycombinator.com': (u) => /^\/companies\/[a-z0-9_-]+\/jobs\/(\d+|[a-z0-9]{7})(?:-[a-z0-9_-]+)?\/?$/i.exec(u.pathname)?.[1] ?? null,
  // Getro's numeric job ID is shared by its hosted collection boards; neither
  // the company slug nor the job-title suffix is the posting's identity.
  'getro.com': (u) => /^\/companies\/[a-z0-9_-]+\/jobs\/(\d+)(?:-[a-z0-9_-]+)?\/?$/i.exec(u.pathname)?.[1] ?? null,
  // The shapes and the /comm/ email link are documented in lib/linkedin-url.mjs.
  // parseAggregator has already matched the folded host, so only the path is read.
  'linkedin.com': linkedInPathJobId,
  // indeed.com/viewjob?jk={id}; a results page carries the focused posting as
  // ?vjk={id}. The job key is the requisition, so region hosts (uk./www./de.)
  // and the two page shapes all reduce to it.
  'indeed.com': (u) => {
    const jk = u.searchParams.get('jk') ?? u.searchParams.get('vjk');
    return jk && /^[\w-]+$/.test(jk) ? jk : null;
  },
  // himalayas.app/companies/{companySlug}/jobs/{jobSlug}, parsed by the resolver
  // the liveness check already uses (lib/himalayas-url.mjs, re-exported by himalayas-posting.mjs). A job slug is unique
  // within its company: a second posting with the same title gets a numeric suffix
  // (`senior-security-engineer-6458775437`), so the pair is the posting identity.
  // Anything that resolver refuses (another host label, a non-tracking query
  // param, another path) stays UNKNOWN.
  'himalayas.app': (u) => {
    const posting = resolveHimalayasPosting(u.href);
    return posting ? `${posting.companySlug}/${posting.jobSlug}` : null;
  },
  // jobs[.eu].lever.co/jobgether/{postingId}: the Lever board path parseAggregator
  // folds onto this domain. A native jobgether.com URL carries no such path and
  // stays UNKNOWN.
  'jobgether.com': (u) => /^\/jobgether\/([^/]+)/i.exec(u.pathname)?.[1]?.toLowerCase() ?? null,
  // Built In, the national site and the city sites: /job/{slug}/{id}, the trailing
  // number providers/builtin.mjs reads as the job id. Without it two requisitions
  // at one title read as UNKNOWN and could fold into one tracker row.
  ...Object.fromEntries(
    ['builtin.com', 'builtinchicago.org', 'builtinchicago.com', 'builtinnyc.com', 'builtinseattle.com', 'builtincharlotte.com', 'builtinlondon.uk', 'builtinbristol.uk']
      .map((d) => [d, (u) => /^\/job\/[^/]+\/(\d+)\/?$/.exec(u.pathname)?.[1] ?? null]),
  ),
  // jobicy.com/jobs/{id}-{slug}: the leading number is the feed's job `id`. A
  // slug-only path carries no id and stays UNKNOWN.
  'jobicy.com': (u) => /^\/jobs\/(\d+)-[^/]+\/?$/.exec(u.pathname)?.[1] ?? null,
  // jobspresso.co/job/{slug}/: a WordPress post slug, unique on the site (a
  // repeat title gets -2), so the slug names one listing. providers/jobspresso.mjs
  // emits these permalinks from the board's job feed.
  'jobspresso.co': (u) => /^\/job\/([^/]+)\/?$/i.exec(u.pathname)?.[1]?.toLowerCase() ?? null,
  // wellfound.com/jobs/{id}-{slug}: the leading number is the listing `id`,
  // and the id alone names the posting (one id is served under one slug at a
  // time; any other slug answers 404). /company/{slug}/jobs/{id}-{slug}
  // answers a redirect to /jobs/{id}-{slug} and is never a posting URL
  // itself, so it is not read here.
  'wellfound.com': (u) => /^\/jobs\/(\d+)-[^/]+\/?$/.exec(u.pathname)?.[1] ?? null,
  // A Getro board on its own domain: the numeric job ID, as for getro.com.
  'jobs.anitab.org': (u) => /^\/companies\/[a-z0-9_-]+\/jobs\/(\d+)(?:-[a-z0-9_-]+)?\/?$/i.exec(u.pathname)?.[1] ?? null,
  // jobs4women.net/jobs/{title-and-place}-{id}-job.html
  'jobs4women.net': (u) => /^\/jobs\/[^/]+-(\d+)-job\.html$/i.exec(u.pathname)?.[1] ?? null,
  // randstadusa.com/jobs/{brand}/{id}/{title}_{place}/ and its apply page,
  // /jobs/apply/{brand}/{id}/.
  'randstadusa.com': (u) => /^\/jobs\/(?:apply\/)?\d+\/(\d+(?:-\d+)?)(?:\/|$)/.exec(u.pathname)?.[1] ?? null,
  // No separate posting number is known for these two, so the posting path is
  // the identity: two paths stay two postings.
  'passwp.com': (u) => /^\/job-listing\/job\/([^/]+)\/?$/.exec(u.pathname)?.[1] ?? null,
  'jobsinforex.com': (u) => /^\/job\/(.+?)\/?$/.exec(u.pathname)?.[1] ?? null,
  // Google Jobs: htidocid names the focused posting. A jobs search without it
  // is a results page and stays UNKNOWN.
  'google.com': (u) => u.searchParams.get('htidocid') || null,
  // web3.career/{slug}/{id}: the trailing number names the posting; a wrong slug
  // with the same id answers a redirect to the canonical slug.
  'web3.career': (u) => /^\/[^/]+\/(\d+)\/?$/.exec(u.pathname)?.[1] ?? null,
  // realworkfromanywhere.com/jobs/{slug}-{id}: the trailing number is the listing id.
  'realworkfromanywhere.com': (u) => /^\/jobs\/[^/]+-(\d+)\/?$/.exec(u.pathname)?.[1] ?? null,
  // jobs.solana.com/companies/{company}/jobs/{id}-{slug}: Getro's leading job id.
  'jobs.solana.com': (u) => /^\/companies\/[^/]+\/jobs\/(\d+)-[^/]+\/?$/.exec(u.pathname)?.[1] ?? null,
  // These three carry no number: the job slug is the posting (title-at-company on
  // cryptojobslist, company-title on cryptocurrencyjobs, title plus a random
  // suffix on removiet), like Himalayas' job slug.
  'cryptojobslist.com': (u) => /^\/jobs\/([^/]+)\/?$/.exec(u.pathname)?.[1]?.toLowerCase() ?? null,
  'cryptocurrencyjobs.co': (u) => /^\/[^/]+\/([^/]+)\/?$/.exec(u.pathname)?.[1]?.toLowerCase() ?? null,
  'removiet.com': (u) => /^\/jobs\/([^/]+)\/?$/.exec(u.pathname)?.[1]?.toLowerCase() ?? null,
  // remotehunter.com/apply-with-ai/{uuid}: the UUID names the listing. Any other
  // path carries no posting id and stays UNKNOWN.
  'remotehunter.com': (u) => /^\/apply-with-ai\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i.exec(u.pathname)?.[1]?.toLowerCase() ?? null,
  // haystackapp.io/jobs/{uuid}, plus the flow pages under it (/auto-apply/trial):
  // the UUID names the listing on every one of them.
  'haystackapp.io': (u) => /^\/jobs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/[^?#]*)?$/i.exec(u.pathname)?.[1]?.toLowerCase() ?? null,
};

/**
 * Parse a posting URL and resolve the aggregator it is hosted on.
 *
 * @param {string} raw - A posting URL (or any string) from a tracker row / TSV.
 * @returns {{url: URL, domain: string}|null} null when it is not on a known one.
 */
function parseAggregator(raw) {
  if (typeof raw !== 'string') return null;
  let url;
  try { url = new URL(raw.trim()); } catch { return null; }
  const host = foldHostname(url.hostname);
  // Label boundary, never a substring: `linkedin.com.evil.example` and
  // `myindeed.com` both contain an aggregator domain and are neither.
  let domain = null;
  for (const d of aggregatorDomains()) {
    if (host === d || host.endsWith(`.${d}`)) { domain = d; break; }
  }
  // Jobgether posts for partner employers it does not name, on its own Lever
  // board, so only the board's path tells it apart from an employer's.
  if (!domain && /^jobs(\.eu)?\.lever\.co$/.test(host) && url.pathname.split('/')[1]?.toLowerCase() === 'jobgether') {
    domain = 'jobgether.com';
  }
  // Google Jobs is a search-result vertical on google.com/search. Google's own
  // careers pages sit on the same host under /about/careers, so only the
  // search path with the jobs vertical marks it.
  if (!domain && GOOGLE_SEARCH_HOSTS.has(host.replace(/^www\./, '')) && url.pathname === '/search'
      && (url.searchParams.get('udm') === '8' || /(^|;)jobs\b/.test(url.searchParams.get('ibp') || '')
        || url.searchParams.has('htidocid'))) {
    domain = 'google.com';
  }
  return domain ? { url, domain } : null;
}

// Google search domains whose /search can carry the Jobs vertical. An explicit
// list: a pattern also admits hosts Google does not own (google.co.de, google.xyz).
const GOOGLE_SEARCH_HOSTS = new Set([
  'google.com', 'google.ca', 'google.co.uk', 'google.ie', 'google.de', 'google.at', 'google.ch',
  'google.fr', 'google.be', 'google.nl', 'google.es', 'google.pt', 'google.it', 'google.pl',
  'google.se', 'google.dk', 'google.no', 'google.fi', 'google.cz', 'google.gr', 'google.ro',
  'google.hu', 'google.co.in', 'google.co.jp', 'google.co.kr', 'google.co.nz', 'google.co.za',
  'google.co.il', 'google.com.au', 'google.com.br', 'google.com.mx', 'google.com.ar',
  'google.com.sg', 'google.com.hk', 'google.co.id', 'google.com.tr', 'google.com.ph', 'google.com.my',
]);

/**
 * Is this posting URL hosted by a multi-employer aggregator?
 *
 * Callers use it to decide whether a URL mismatch is evidence about identity.
 * Between two employer-controlled boards it is; as soon as an aggregator is on
 * either side the HOSTS alone say nothing, because the same requisition appears
 * on both — see aggregatorPostingId for the signal that survives that.
 *
 * @param {string} raw - A posting URL (or any string) from a tracker row / TSV.
 * @returns {boolean} True only for a parseable URL on a known aggregator.
 */
export function isAggregatorUrl(raw) {
  return parseAggregator(raw) !== null;
}

/**
 * The aggregator board a posting URL is on, as its listed domain.
 *
 * Answers "are these two URLs on the same board?" when neither carries a
 * posting id this module can extract. Region and www hosts fold onto one
 * domain (`uk.indeed.com` and `www.indeed.com` are both `indeed.com`).
 *
 * @param {string} raw - A posting URL (or any string) from a tracker row / TSV.
 * @returns {string|null} The aggregator domain, or null when the URL is not on one.
 */
export function aggregatorDomain(raw) {
  return parseAggregator(raw)?.domain ?? null;
}

/**
 * Extract the requisition identity an aggregator URL carries.
 *
 * Two of these are comparable ONLY when `domain` matches: one opening is listed
 * on LinkedIn and on Indeed at the same time, so a LinkedIn id and an Indeed id
 * differing is a statement about two boards, not about two postings.
 *
 * @param {string} raw - A posting URL (or any string) from a tracker row / TSV.
 * @returns {{domain: string, id: string}|null} null means UNKNOWN — not on a
 *   known aggregator, no extractor for that board yet, or no id in the URL.
 *   Callers must never read null as "the same posting".
 */
export function aggregatorPostingId(raw) {
  const agg = parseAggregator(raw);
  if (!agg) return null;
  const id = AGGREGATOR_POSTING_ID[agg.domain]?.(agg.url) ?? null;
  return id ? { domain: agg.domain, id } : null;
}

// A hash-routed board names its posting in the fragment: `#/job/{id}`,
// `#/jobs/{id}`, `#detail/job/{id}` (RippleHire), with an optional trailing slash, `#!` prefix and query.
const FRAGMENT_POSTING_ROUTE = /^#!?(?:\/|detail\/)jobs?\/([^/?#]+)\/?(?:\?([^#]*))?$/i;

/**
 * The posting id a recognized `#/job/{id}` or `#/jobs/{id}` fragment route
 * carries, the same routes promoteKnownFragmentIdentity keys on.
 *
 * @param {string} hash - A URL's `hash`, leading `#` included.
 * @returns {string|null} null when the fragment is not a posting route.
 */
export function fragmentPostingId(hash) {
  const match = FRAGMENT_POSTING_ROUTE.exec(hash);
  if (!match) return null;
  try { return decodeURIComponent(match[1]) || null; } catch { return null; }
}

// The query of a hash route, folded the way normalizeUrl() folds a URL's own
// (tracking params, param order, encoding), without its language and without the
// board a click came from (`source=LinkedIn`, CHANNEL_PARAM_VALUE).
function foldFragmentQuery(query) {
  const { searchParams } = new URL(normalizeUrl(`https://fragment.invalid/?${query}`));
  for (const [name, value] of [...searchParams]) {
    if (LANGUAGE_PARAMS.includes(name.toLowerCase())
      || (CHANNEL_PARAM_NAMES.test(name) && CHANNEL_PARAM_VALUE.test(value.trim()))) searchParams.delete(name, value);
  }
  return String(searchParams);
}

/**
 * normalizeUrl()'s key plus the query of a recognized posting route, which
 * that key drops. Two URLs that share it are two spellings of one link: the
 * query is folded the way normalizeUrl() folds a URL's own (tracking params,
 * param order, encoding). Its language is left out: the key has that already.
 * It tells `#/jobs/detail?id=101` and `?id=202` apart where isLossyPostingKey()
 * says the plain key does not.
 *
 * @param {string} raw - A posting URL.
 * @returns {string} '' when the URL has no key or no posting route.
 */
export function fragmentRouteKey(raw) {
  const key = normalizeUrl(raw);
  if (!key) return '';
  const { hash } = new URL(raw.trim());
  if (!fragmentPostingId(hash)) return '';
  return `${key}#${foldFragmentQuery(FRAGMENT_POSTING_ROUTE.exec(hash)[2] ?? '')}`;
}

/**
 * Promote a known identity-bearing SPA fragment into a functional query key
 * before generic URL normalization drops the fragment. Most fragments are
 * presentation-only. The narrow exceptions are recognized `#/job/{id}` and
 * `#/jobs/{id}` routes, including a trailing slash and a `#!` prefix.
 * A lang, language, or locale query inside that fragment is copied onto the
 * comparison URL. MokaHR keeps its established board-specific key.
 *
 * The emitted/public URL remains untouched; this mutates only the URL object
 * used to build a comparison key.
 *
 * @param {URL} url
 */
export function promoteKnownFragmentIdentity(url) {
  const match = FRAGMENT_POSTING_ROUTE.exec(url.hash);
  if (!match) return;
  let jobId;
  try { jobId = decodeURIComponent(match[1]); } catch { return; }
  if (!jobId) return;
  if (match[2]) {
    const frag = new URLSearchParams(match[2]);
    const copied = new Set();
    for (const [name, value] of frag) {
      const lower = name.toLowerCase();
      if (!LANGUAGE_PARAMS.includes(lower) || copied.has(lower) || !value) continue;
      copied.add(lower);
      if (![...url.searchParams.keys()].some((k) => k.toLowerCase() === lower)) {
        url.searchParams.append(lower, value);
      }
    }
  }
  if (url.hostname.toLowerCase() === 'app.mokahr.com') {
    url.searchParams.append('mokahr_job_id', jobId);
    return;
  }
  url.searchParams.append('_career_ops_fragment_job_id', jobId);
}

/**
 * Give one Microsoft requisition one URL shape. Microsoft's careers site
 * (Eightfold) serves a posting at `/careers/job/{pid}` and at
 * `/careers?pid={pid}&domain=microsoft.com`; the scanner writes the second and
 * pasted or older rows carry the first. Keyed on the full URL the two spellings
 * are two postings, so a role already in the tracker in one shape is added
 * again from the feed in the other.
 *
 * The pid is the posting's own id, so everything else in the query (`hl`,
 * `start`, `sort_by`, ...) is dropped. Only the `apply.careers.microsoft.com`
 * host is read, and a `/careers` URL with no pid (a results page) is left
 * alone. Mutates the URL used for the comparison key only. The hostname is
 * folded here (a trailing dot, `apply.careers.microsoft.com.`), so a caller
 * that keys on the parsed URL without folding it first, like scan.mjs's
 * normalizeUrlForDedup, still gets the same key.
 *
 * @param {URL} url - A parsed posting URL.
 */
export function canonicalizeKnownPostingUrl(url) {
  const host = foldHostname(url.hostname);
  if (host !== 'apply.careers.microsoft.com') return;
  const match = /^\/careers(?:\/job\/(\d+))?\/?$/i.exec(url.pathname);
  if (!match) return;
  const pid = match[1] ?? url.searchParams.get('pid');
  if (!pid || !/^\d+$/.test(pid)) return;
  url.hostname = host;
  url.pathname = '/careers';
  url.search = '';
  url.searchParams.set('pid', pid);
  url.searchParams.set('domain', 'microsoft.com');
}

/**
 * Google Careers' job id, or null when the URL is not a Google Careers posting.
 *
 * The id is the number after `/jobs/results/` on
 * `www.google.com/about/careers/applications/`. A trailing `-{title-slug}` is
 * cosmetic: the page is linked to with and without one, so both spellings read
 * the same id. The id lives only in the URL path; the results card carries no
 * other requisition field. scan.mjs reads it as the posting's requisition for
 * company+role dedup (requisitionIdsForDedup).
 *
 * @param {unknown} raw - A posting URL.
 * @returns {string|null}
 */
export function googleCareersJobId(raw) {
  if (typeof raw !== 'string') return null;
  let u;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = foldHostname(u.hostname);
  if (host !== 'www.google.com' && host !== 'google.com') return null;
  return /^\/about\/careers\/applications\/jobs\/results\/(\d+)(?:-[^/]*)?\/?$/i.exec(u.pathname)?.[1] ?? null;
}

/**
 * Reduce a posting URL to a stable comparison key.
 *
 * @param {string} raw - A posting URL (or any string) from a tracker row / TSV.
 * @returns {string} A normalized key, or '' when there is nothing to key on.
 *   '' means NO KEY — callers must treat it as unknown, never as a value that
 *   can match another ''.
 */
export function normalizeUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';

  let u;
  try {
    u = new URL(s);
  } catch {
    // Not a parseable absolute URL: a placeholder ("N/A", "TBD", "—"), a
    // `local:jds/...` pipeline reference, or free text. None of these identify a
    // posting, so none of them may become a key.
    return '';
  }

  // Only http(s) postings can be keyed. A non-http scheme is not a posting
  // locator we can compare, so it yields no key rather than a string stand-in.
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';

  u.protocol = 'https:';            // http vs https is the same posting
  u.hostname = foldHostname(u.hostname);
  promoteKnownFragmentIdentity(u);
  canonicalizeKnownPostingUrl(u);
  u.hash = '';                      // unrecognized fragments do not identify it

  // Drop tracking params, keep functional ones, sort for order-independence.
  const keep = [];
  for (const [k, v] of u.searchParams.entries()) {
    if (!TRACKING_PARAMS.some((re) => re.test(k))) keep.push([k, v]);
  }
  keep.sort((x, y) => (x[0] !== y[0] ? (x[0] < y[0] ? -1 : 1) : (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0)));
  u.search = '';
  for (const [k, v] of keep) u.searchParams.append(k, v);

  // Drop a single trailing slash on the path (but never the root "/").
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
    u.pathname = u.pathname.slice(0, -1);
  }

  return u.toString();
}

// A site's root or its index file: a page that lists postings, not one posting.
const INDEX_PATH = /^\/(?:index\.[a-z]+)?$/i;

/**
 * Whether normalizeUrl() drops a part of this fragment that may name the
 * posting: a route it does not recognize (`#/position/101`), or a recognized
 * one whose word after `job/` has no digit and whose query holds more than
 * foldFragmentQuery() drops (`#/jobs/detail?id=101`). `detail` is a page
 * there and the id is in the query. A word with a digit is read as the id, and
 * its query (`?tab=a`) as a view of that posting.
 *
 * @param {string} hash - A URL's `hash`, leading `#` included.
 * @returns {boolean}
 */
function dropsFragmentIdentity(hash) {
  if (hash.length <= 1) return false;
  const id = fragmentPostingId(hash);
  if (!id) return true;
  if (/\d/.test(id)) return false;
  return foldFragmentQuery(FRAGMENT_POSTING_ROUTE.exec(hash)[2] ?? '') !== '';
}

/**
 * True when normalizeUrl(raw) is a key that may stand for more than one
 * posting. Two cases: normalizeUrl dropped a part of the fragment that may
 * name the posting (dropsFragmentIdentity()), which is how a hash-routed board
 * (`/#/position/101`, `/#/jobs/detail?id=101`) names its postings; or the key
 * is an index page with no query. Two different postings can share such a key,
 * so an equal key alone does not prove one posting.
 *
 * @param {string} raw - A posting URL.
 * @returns {boolean} false when normalizeUrl yields no key.
 */
export function isLossyPostingKey(raw) {
  const key = normalizeUrl(raw);
  if (!key) return false;
  const { hash } = new URL(raw.trim());
  if (dropsFragmentIdentity(hash)) return true;
  const keyed = new URL(key);
  return !keyed.search && INDEX_PATH.test(keyed.pathname);
}

// Query params naming the language a posting page renders in. An ATS that
// serves every language version of one posting at one URL tells the versions
// apart by one of these (Personio `?language=`, Recruitee `?lang=`). scan.mjs
// imports this list for its own dedup key, so the scanner and the tracker read
// the same names.
export const LANGUAGE_PARAMS = ['language', 'lang', 'locale'];

/** Drop a language query from a known job fragment and report it.
 *  promoteKnownFragmentIdentity copies that query onto the comparison URL,
 *  which would put the language back into a key that just had it removed.
 *  @param {URL} url
 *  @returns {{language: string, script: string}}
 */
function stripFragmentLanguage(url) {
  const match = /^#(!?)((?:\/|detail\/)jobs?\/[^/?#]+\/?)(?:\?([^#]*))?$/i.exec(url.hash);
  if (!match?.[3]) return { language: '', script: '' };
  const frag = new URLSearchParams(match[3]);
  let language = '';
  let script = '';
  let removed = false;
  for (const name of [...frag.keys()]) {
    if (!LANGUAGE_PARAMS.includes(name.toLowerCase())) continue;
    if (!language) {
      const rawValue = frag.get(name);
      language = languageSubtag(rawValue);
      script = postingScript(rawValue);
    }
    frag.delete(name);
    removed = true;
  }
  if (!removed) return { language: '', script: '' };
  const rest = frag.toString();
  url.hash = `#${match[1]}${match[2]}${rest ? `?${rest}` : ''}`;
  return { language, script };
}

/**
 * The posting a URL names, apart from the language it asks for.
 *
 * `key` is the normalizeUrl() key of the URL without its language param, so
 * the language versions of one posting share it. `language` is the param's
 * value reduced to its language subtag (`en-GB` → `en`), or '' when the URL
 * names no language — which means "the posting's default version, language
 * unknown", not a language of its own. `fragment` is the part after the `#`
 * that `key` leaves out although it may name the posting (droppedFragment()).
 *
 * @param {string} raw - A posting URL (or any string) from a tracker row / TSV.
 * @returns {{key: string, language: string, script: string, fragment?: string}}
 *   `key` is '' when there is no key.
 */
export function postingLanguageKey(raw) {
  if (typeof raw !== 'string') return { key: '', language: '', script: '' };
  let u;
  try { u = new URL(raw.trim()); } catch { return { key: normalizeUrl(raw), language: '', script: '' }; }
  let language = '';
  let script = '';
  for (const name of [...u.searchParams.keys()]) {
    if (!LANGUAGE_PARAMS.includes(name.toLowerCase())) continue;
    if (!language) {
      const raw = u.searchParams.get(name);
      language = languageSubtag(raw);
      script = postingScript(raw);
    }
    u.searchParams.delete(name);
  }
  const fromFragment = stripFragmentLanguage(u);
  if (!language && fromFragment.language) {
    language = fromFragment.language;
    script = fromFragment.script;
  }
  const fragment = droppedFragment(u.href);
  return { key: normalizeUrl(u.href), language, script, ...(fragment && { fragment }) };
}

/**
 * The script a posting language param names, or '' when the value does not say.
 *
 * Separate from languageSubtag() because the two answer different questions.
 * languageSubtag() reduces to the language, which is what ranking a posting
 * against `preferred_languages` wants: a user who writes `zh` means Chinese,
 * and should match a Traditional posting as readily as a Simplified one.
 * Posting IDENTITY is the opposite question, and there the script is not a
 * regional variant at all — it changes the text. `zh-Hant` and `zh-Hans` are
 * not the same page for any reader, which is why this project ships
 * `modes/zh/` and `modes/zh-TW/` as two market mode sets rather than one.
 *
 * The script is reported only when the value actually establishes it:
 *
 * - an explicit script subtag (`zh-Hant`, `sr-Cyrl`) — stated outright;
 * - otherwise the script implied by an explicit REGION (`zh-TW` → Hant,
 *   `zh-CN` → Hans), which is reliable for the cases that matter;
 * - otherwise ''. A bare `zh` is never resolved to a script, because
 *   `Intl.Locale('zh').maximize()` answers `zh-Hans-CN` — a guess at the
 *   commonest case, not something the URL said. A posting served as `?lang=zh`
 *   may well be the Traditional one under a loose code, so treating it as
 *   Simplified would assert two postings where there is no evidence of two.
 *   Unknown stays unknown, the same way an absent language param does.
 *
 * @param {unknown} value - A language param value.
 * @returns {string} A script subtag (`Hant`), or ''.
 */
export function postingScript(value) {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  if (!v) return '';
  let loc;
  try { loc = new Intl.Locale(v.replace(/_/g, '-')); } catch { return ''; }
  if (loc.script) return loc.script;
  if (!loc.region) return '';
  try { return loc.maximize().script || ''; } catch { return ''; }
}

/**
 * A posting language reduced to the form two languages are compared in; ''
 * when the value is empty or not a string.
 *
 * A value that parses as a language tag (`_` read as `-`) is reduced by
 * `Intl.Locale` to its canonical language subtag: the region and script go
 * (`en-GB`, `en_GLOBAL`, `zh-Hant-TW` → `en`, `en`, `zh`) — regional variants of
 * one language are the same text for any reader — and legacy or three-letter
 * codes map to the current two-letter one (`deu` → `de`, `iw` → `he`). Anything
 * that doesn't parse, such as `English (US)`, is compared whole, case-folded; a
 * name like `German` parses as a (non-standard) tag and comes back lowercased.
 * The two postings being compared come from one employer, and almost always
 * one provider, so the value only has to be consistent within a source, not
 * standard across sources. scan.mjs's languageFormsForDedup is built on it.
 *
 * @param {unknown} value - A language param value, `Job.language`, or a
 *   scan-history `language` cell.
 * @returns {string}
 */
export function languageSubtag(value) {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  if (!v) return '';
  try {
    return new Intl.Locale(v.replace(/_/g, '-')).language;
  } catch {
    return v.toLowerCase();
  }
}

// A place on a posting's own page, not a posting: `/jobs/data-engineer#apply`.
const PAGE_ANCHOR = /^\/?(?:app|apply|apply-now|application|application-form|top)$/i;

/**
 * The part after the `#` that normalizeUrl() drops although it may name the
 * posting (dropsFragmentIdentity()), or ''. Its query is folded as
 * foldFragmentQuery() does; the rest is kept as written, except that
 * `#!/position/101/` is read as `#/position/101`. These name no posting: a text
 * highlight (`#:~:text=…`), a query of which nothing is left, a PAGE_ANCHOR, and
 * any plain word on a page whose own path or query already carries a number
 * (`/jobs/123#benefits`), and any part on an ATS host whose link names the
 * posting itself (namesItsOwnPosting()). Every other part counts, so
 * `/careers#backend` and `/careers#frontend` are two postings.
 *
 * @param {string} raw - A posting URL.
 * @returns {string} With its leading `#`.
 */
function droppedFragment(raw) {
  if (typeof raw !== 'string' || !raw.includes('#') || !normalizeUrl(raw)) return '';
  const url = new URL(raw.trim());
  url.hash = url.hash.replace(/:~:.*$/s, '').replace(/^#!/, '#');
  if (!dropsFragmentIdentity(url.hash)) return '';
  // An ATS link that names its posting in the path has none after the `#`.
  if (namesItsOwnPosting(foldHostname(url.hostname))) return '';
  const route = fragmentRouteKey(url.href);
  if (route) return route.slice(route.indexOf('#'));
  // `#/position?id=101` is a path and a query, `#id=101` only a query.
  const part = url.hash.slice(1);
  const cut = /^[^/?]*=/.test(part) ? 0 : (part + '?').indexOf('?');
  const path = part.slice(0, cut).replace(/\/+$/, '');
  const query = foldFragmentQuery(part.slice(cut).replace(/^\?/, ''));
  if (!query) {
    const page = new URL(normalizeUrl(raw));
    if (!path || PAGE_ANCHOR.test(path)) return '';
    if (/^[a-z_-]+$/i.test(path) && /\d/.test(page.pathname + page.search)) return '';
  }
  return `#${path}${path && query && '?'}${query}`;
}

/**
 * The normalizeUrl() key, plus the part after the `#` where that key alone may
 * stand for several postings: `/#/position/101` and `/#/position/202` are two
 * jobs on one careers site. Use it wherever an equal key means "the same
 * posting". A reader that wants the spelling folds too uses canonicalJobKey(),
 * which keeps that part as well.
 *
 * @param {string} raw - A posting URL (or any string).
 * @returns {string} '' when there is no key, as normalizeUrl().
 */
export function postingIdentityKey(raw) {
  const key = normalizeUrl(raw);
  return key && key + droppedFragment(raw);
}

/**
 * Whether two posting URLs are one page whose parts after the `#` do not tell
 * two postings apart: one normalizeUrl() key, and that part is the same or on
 * one side only. For a reader that compares two URLs and must not split one
 * posting over an anchor that only one of them carries. Languages are not
 * compared here; postingUrlRelation() does that.
 *
 * @param {string} rawA
 * @param {string} rawB
 * @returns {boolean} false when either has no key.
 */
export function samePostingPage(rawA, rawB) {
  const key = normalizeUrl(rawA);
  if (!key || key !== normalizeUrl(rawB)) return false;
  const a = droppedFragment(rawA);
  const b = droppedFragment(rawB);
  return !a || !b || a === b;
}

/**
 * What two posting URLs say about whether they name the same posting.
 *
 * - `'no-key'`: either side has no key — no evidence at all.
 * - `'same'`: the same page in the same language, or both without one. Two
 *   spellings of one posting count as one page (sameJobSpelling()). A part
 *   after the `#` on one side only does not change that answer.
 * - `'distinct'`: two different pages, two different parts after the `#` that
 *   may each name a posting (droppedFragment()), or the same page in two known,
 *   different languages — two language versions of one posting are kept as
 *   two tracker rows. Two known, different SCRIPTS of one language count here
 *   too (`zh-Hant` vs `zh-Hans`): a script is not a regional variant, it is
 *   different text. See postingScript().
 * - `'one-sided-language'`: the same page with a language on one side only.
 *   The bare URL is the posting's default version, and the URL does not say
 *   which language that is, so this is not proof of two postings — a
 *   re-evaluation of the same report may match across it — but it is not
 *   proof of one either: the bare row may be the German version and the other
 *   its English one, so a title match must not fold them together.
 *
 * @param {string} rawA
 * @param {string} rawB
 * @returns {'no-key'|'same'|'distinct'|'one-sided-language'}
 */
export function postingUrlRelation(rawA, rawB) {
  return relatePostingLanguageKeys(postingLanguageKey(rawA), postingLanguageKey(rawB));
}

/**
 * What two postingLanguageKey() results say about one posting.
 *
 * Same answers as postingUrlRelation(). A caller that already parsed both
 * URLs compares the keys here instead of parsing them again.
 *
 * @param {{key: string, language: string, script: string, fragment?: string}} a
 * @param {{key: string, language: string, script: string, fragment?: string}} b
 * @returns {'no-key'|'same'|'distinct'|'one-sided-language'}
 */
export function relatePostingLanguageKeys(a, b) {
  if (!a.key || !b.key) return 'no-key';
  if (a.key !== b.key && !sameJobSpelling(a.key, b.key)) return 'distinct';
  if (a.key === b.key && a.fragment && b.fragment && a.fragment !== b.fragment) return 'distinct';
  if (a.language === b.language) {
    // One language, two scripts: two versions, not one page. Only when BOTH
    // sides actually state a script — `zh` vs `zh-Hant` stays 'same', because
    // the bare code is not evidence of Simplified.
    if (a.language && a.script && b.script && a.script !== b.script) return 'distinct';
    return 'same';
  }
  return a.language && b.language ? 'distinct' : 'one-sided-language';
}

export const PATH_FOLD_HOSTS = /^(?:jobs\.(?:eu\.)?lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|[\w-]+\.wd[\w-]*\.myworkdayjobs\.com|wd[\w-]*\.myworkdaysite\.com|jobs\.jobvite\.com|[\w-]+\.teamtailor\.com|[\w-]+\.recruitee\.com|[\w-]+\.breezy\.hr|ats\.rippling\.com|[\w-]+\.pinpointhq\.com)$/;

/**
 * Two normalizeUrl() keys that canonicalJobKey() reads as one posting: an id
 * it extracts (the same Greenhouse or SmartRecruiters id on two hosts), which
 * names the posting whatever the rest of the query says, or one path on an
 * ATS host whose spellings it folds (sameFoldedPosting()). On any other site
 * its other folds are no evidence: it lowercases every path, strips every
 * trailing slash and drops `ref` and `source`, and a generic site may tell
 * pages apart by any of those.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function sameJobSpelling(a, b) {
  const job = canonicalJobKey(a);
  if (!job || job !== canonicalJobKey(b)) return false;
  if (!job.includes('://')) return true;
  return sameFoldedPosting(new URL(job).hostname, a, b);
}

const SAME_JOB_TRACKING = [
  /^ref$/i, /^src$/i, /^source$/i,
  // Lever links also carry the source in array form: `lever-source[]=LinkedIn`.
  /^lever-origin$/i, /^lever-source(?:\[\])?$/i, /^rltr$/i,
];

// iCIMS serves one posting page with frame and layout params added
// (`?in_iframe=1` is the page providers/icims.mjs reads).
const ICIMS_HOST = /\.icims\.com$/;
const ICIMS_FRAME_PARAMS = /^(?:in_iframe|mobile|width|height|bga|wga|needsRedirect|jan1offset|jun1offset|hashed)$/i;

// A key's query without the params that never name the posting on a host that
// keeps the posting in its path.
function postingQuery(key, host) {
  const u = new URL(key);
  for (const name of [...u.searchParams.keys()]) {
    if (SAME_JOB_TRACKING.some((re) => re.test(name)) || (ICIMS_HOST.test(host) && ICIMS_FRAME_PARAMS.test(name))) {
      u.searchParams.delete(name);
    }
  }
  return u.search;
}

/**
 * Whether two normalizeUrl() keys that canonicalJobKey() reads as one posting
 * on `host` are one page. On an ATS host whose spellings canonicalJobKey()
 * folds (a Lever `/apply` form, an Ashby `/application` tab, a Workable
 * account page, a Workday locale prefix), the posting is in the path, so the
 * queries must match apart from the channel params canonicalJobKey() drops
 * (`ref`, `src`, `source`, Lever's `lever-source[]` and `lever-origin`,
 * `rltr`). Any value of those is ignored here, unlike stripTrackingParams(),
 * which drops `source` only for a known board value: that function rewrites
 * the URL a person opens on any site, while this one compares two URLs whose
 * path already names one posting. iCIMS keeps the posting in the path too and
 * adds frame params, but its path folds are not known, so its path must match
 * as written. Any other host: not one page.
 *
 * @param {string} host - The canonicalJobKey() hostname.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function sameFoldedPosting(host, a, b) {
  if (PATH_FOLD_HOSTS.test(host)) return postingQuery(a, host) === postingQuery(b, host);
  if (ICIMS_HOST.test(host)) {
    return new URL(a).pathname === new URL(b).pathname && postingQuery(a, host) === postingQuery(b, host);
  }
  return false;
}

const GREENHOUSE_BOARD_HOSTS = new Set([
  'boards.greenhouse.io',
  'boards.eu.greenhouse.io',
  'job-boards.greenhouse.io',
  'job-boards.eu.greenhouse.io',
  'boards-api.greenhouse.io',
]);

// The other ATS hosts whose links this file reads. Those links name the posting
// themselves, so a `gh_jid` in the query is a leftover there, not the posting,
// and no part after the `#` names one (droppedFragment()).
function namesItsOwnPosting(host) {
  return PATH_FOLD_HOSTS.test(host) || ICIMS_HOST.test(host) || PERSONIO_POSTING_HOST.test(host)
    || host === 'jobs.smartrecruiters.com' || host === 'api.smartrecruiters.com';
}

/**
 * Greenhouse's numeric posting id, or null when this URL does not carry one
 * unambiguous id.
 *
 * Board hosts (`boards`, `job-boards`, the EU twins, `boards-api`) contribute
 * the id at the end of `/jobs/{id}`, or as `token` on the `/embed/job_app`
 * form. Any other http(s) URL contributes `?gh_jid=`, which is how a company
 * careers page embeds the same posting, unless namesItsOwnPosting() knows the
 * host. The id is global on Greenhouse, so the company slug is not part of the
 * key.
 *
 * A path id and a `gh_jid` that disagree are not one posting. Null sends the
 * caller back to the full URL, so the two signals stay distinct.
 *
 * @param {URL} url - Hostname already folded.
 * @returns {string|null}
 */
function greenhouseJobId(url) {
  let pathId = null;
  if (GREENHOUSE_BOARD_HOSTS.has(url.hostname)) {
    const match = url.pathname.match(/\/jobs\/(\d+)\/?$/);
    const token = /^\/embed\/job_app\/?$/.test(url.pathname) ? url.searchParams.get('token') : null;
    if (match) pathId = match[1];
    else if (token && /^\d+$/.test(token)) pathId = token;
  }
  const query = namesItsOwnPosting(url.hostname) ? null : url.searchParams.get('gh_jid');
  const queryId = query && /^\d+$/.test(query) ? query : null;
  if (pathId && queryId && pathId !== queryId) return null;
  return pathId || queryId;
}

const SR_POSTING_ID = String.raw`([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)`;
const SR_PAGE_PATH = new RegExp(String.raw`^/([^/]+)/${SR_POSTING_ID}(?:-[^/]*)?/?$`, 'i');
const SR_API_PATH = new RegExp(String.raw`^/v1/companies/([^/]+)/postings/${SR_POSTING_ID}/?$`, 'i');

/**
 * SmartRecruiters' posting id with its company, or null when this URL is not a
 * SmartRecruiters posting.
 *
 * A public posting page is `jobs.smartrecruiters.com/{company}/{id}-{title-slug}`.
 * The title slug is cosmetic and is not spelled one way: the scanner rebuilds
 * it from the posting title (providers/smartrecruiters.mjs strips a trailing
 * hyphen), while the page SmartRecruiters links to can keep one after a title
 * that ends in punctuation, e.g. `...-analyst-m-f-d-` for "Analyst (m/f/d)".
 * Keyed on the full URL, the one posting came back as new on every scan. The
 * numeric id is the posting. The company stays in the key because the API
 * addresses a posting under its company (`/v1/companies/{company}/postings/{id}`),
 * so the id is not shown to be global the way Greenhouse's is.
 *
 * The API also addresses a posting by its UUID. A UUID is read whole, before
 * the numeric form, so one whose first group is all digits is not cut down
 * to that group and collapsed with another posting. A UUID key and a numeric
 * key for the same posting stay two keys: a visible duplicate, not a silent
 * merge.
 *
 * @param {URL} url - Hostname already folded.
 * @returns {string|null}
 */
function smartRecruitersJobId(url) {
  let match = null;
  if (url.hostname === 'jobs.smartrecruiters.com') {
    match = url.pathname.match(SR_PAGE_PATH);
  } else if (url.hostname === 'api.smartrecruiters.com') {
    match = url.pathname.match(SR_API_PATH);
  }
  return match ? `${match[1].toLowerCase()}/${match[2].toLowerCase()}` : null;
}

const PERSONIO_POSTING_HOST = /^([a-z0-9][a-z0-9-]*)\.jobs\.personio\.(?:de|com)$/;

/**
 * Personio's posting id with its tenant, or null when this URL is not a
 * Personio posting page.
 *
 * A tenant serves one board, with the same posting ids, on two hosts:
 * `{tenant}.jobs.personio.de` and `{tenant}.jobs.personio.com`
 * (providers/personio.mjs keys a posting the same way, in
 * personioListingIdentity). Keyed on the full URL, a row saved under one host
 * came back as new once the careers_url moved to the other. The tenant stays
 * in the key because ids are numbered per tenant. The `language` param is
 * left to the posting-language rule, as on every other host.
 *
 * @param {URL} url - Hostname already folded.
 * @returns {string|null}
 */
function personioJobId(url) {
  const host = url.hostname.match(PERSONIO_POSTING_HOST);
  const match = host && url.pathname.match(/^\/job\/(\d+)\/?$/);
  return match ? `${host[1]}/${match[1]}` : null;
}

/**
 * A PeopleForce vacancy as `<tenant>/<id>`, or null when this URL is not a
 * PeopleForce vacancy page. The id is the vacancy: the title slug, the `/a/new`
 * application form and the query (`?source=dou`) are spellings of one page.
 * The tenant stays in the key because ids are per tenant.
 *
 * @param {URL} url - Hostname already folded.
 * @returns {string|null}
 */
function peopleForceJobId(url) {
  const tenant = /^([a-z0-9][a-z0-9-]*)\.peopleforce\.io$/.exec(url.hostname)?.[1];
  if (!tenant || tenant === 'app') return null;
  const id = /^\/careers\/v\/([1-9][0-9]*)(?:-[^/]*)?(?:\/a\/new)?\/?$/i.exec(url.pathname)?.[1];
  return id ? `${tenant}/${id}` : null;
}

function indeedJobId(url) {
  if (!/(^|\.)indeed\.com$/.test(url.hostname)) return null;
  const jk = url.searchParams.get('jk') ?? url.searchParams.get('vjk');
  return jk && /^[\w-]+$/.test(jk) ? jk : null;
}

export function canonicalJobKey(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';

  const linked = linkedInCanonicalKey(s);
  if (linked) return linked;

  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  u.hostname = foldHostname(u.hostname);
  // A known posting shape is folded first, so its own id wins over a stray
  // query id (a Microsoft `/careers/job/{pid}?gh_jid=…` link is the pid's
  // posting, not a Greenhouse one).
  canonicalizeKnownPostingUrl(u);

  const google = googleCareersJobId(u.href);
  if (google) return `google-careers:${google}`;

  if (ICIMS_HOST.test(u.hostname)) {
    for (const key of [...u.searchParams.keys()]) {
      if (ICIMS_FRAME_PARAMS.test(key)) u.searchParams.delete(key);
    }
  }

  const indeed = indeedJobId(u);
  if (indeed) return `indeed.com:${indeed}`;

  // A PeopleForce vacancy is checked before Greenhouse: its own id wins over a
  // stray gh_jid query value, the same as the Microsoft shape above.
  const peopleForce = peopleForceJobId(u);
  if (peopleForce) return `peopleforce:${peopleForce}`;

  const greenhouse = greenhouseJobId(u);
  if (greenhouse) return `greenhouse:${greenhouse}`;

  const smartRecruiters = smartRecruitersJobId(u);
  if (smartRecruiters) return `smartrecruiters:${smartRecruiters}`;

  const personio = personioJobId(u);
  if (personio) return `personio:${personio}`;

  if (u.hostname === 'jobs.ashbyhq.com') {
    u.pathname = u.pathname.replace(/^(\/[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/application\/*$/i, '$1');
  }

  for (const key of [...u.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (LANGUAGE_PARAMS.includes(lower) || SAME_JOB_TRACKING.some((re) => re.test(key))) {
      u.searchParams.delete(key);
    }
  }
  // A single-page careers site keeps its route in the hash, so the language of a
  // hash-route posting sits inside the fragment (`#/jobs/123?lang=de`) where the
  // query loop above never looks. normalizeUrl() copies the route's parameters
  // into the key, which made each language its own posting (#9832).
  stripFragmentLanguage(u);
  const normalized = normalizeUrl(u.href);
  if (!normalized) return '';
  const out = new URL(normalized);
  if (out.pathname.length > 1) {
    out.pathname = out.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  }
  if (/^jobs\.(?:eu\.)?lever\.co$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^(\/[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/apply$/, '$1');
  }
  if (out.hostname === 'apply.workable.com') {
    out.pathname = out.pathname.replace(/^\/(?:[^/]+\/)?j\/([a-z0-9_-]+)(?:\/apply)?$/, '/j/$1');
  }
  if (/^[\w-]+\.wd[\w-]*\.myworkdayjobs\.com$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^\/[a-z]{2}-[a-z]{2}(?=\/[^/]+\/job\/)/, '');
    out.pathname = out.pathname.replace(/^(\/[^/]+\/job\/.+?)\/apply(?:\/[^/]+)?$/, '$1');
  }
  if (/^wd[\w-]*\.myworkdaysite\.com$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^\/[a-z]{2}-[a-z]{2}(?=\/recruiting\/[^/]+\/[^/]+\/job\/)/, '');
    out.pathname = out.pathname.replace(/^(\/recruiting\/[^/]+\/[^/]+\/job\/.+?)\/apply(?:\/[^/]+)?$/, '$1');
  }
  if (out.hostname === 'jobs.jobvite.com') {
    out.pathname = out.pathname.replace(/^(\/[^/]+\/job\/[^/]+)\/apply$/, '$1');
  }
  if (/\.recruitee\.com$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^((?:\/[a-z]{2}(?:-[a-z]{2})?)?\/o\/[^/]+)\/c\/new$/, '$1');
  }
  if (/\.teamtailor\.com$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^((?:\/[a-z]{2}(?:-[a-z]{2})?)?\/jobs\/\d+[^/]*)\/applications\/new$/, '$1');
  }
  if (/\.breezy\.hr$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^(\/p\/[^/]+)\/apply$/, '$1');
  }
  if (out.hostname === 'ats.rippling.com') {
    out.pathname = out.pathname.replace(/^(\/[^/]+\/jobs\/[^/]+)\/apply$/, '$1');
  }
  if (/\.pinpointhq\.com$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^((?:\/[a-z]{2}(?:-[a-z]{2})?)?\/postings\/[^/]+)\/applications\/new$/, '$1');
  }
  // The posting may be named only after the `#`, which the key above dropped.
  return out.toString() + droppedFragment(u.href);
}

export function postingKey(raw) {
  return canonicalJobKey(raw);
}

export default normalizeUrl;
