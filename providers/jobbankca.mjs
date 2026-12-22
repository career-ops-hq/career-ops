// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Job Bank (Canada) provider — the federal government's public job-search
// service (jobbank.gc.ca), run by Employment and Social Development Canada.
// A national employment service, same class as arbeitsagentur.mjs (Germany):
// a high-volume public source no commercial aggregator covers well (#230).
// Wire in via a `job_boards` entry with `provider: jobbankca` and a
// `jobbankca:` block:
//
//   - name: Job Bank Canada — Software
//     provider: jobbankca
//     jobbankca:
//       # keywords optional: falls back to config/profile.yml's target_roles
//       # (primary[] + archetypes[].name) when omitted, same as vdab.mjs.
//       keywords: ["software engineer", "backend developer"]
//     enabled: true
//
// PUBLIC FEED, NO AUTH. `FEED_URL` below is Job Bank's public search feed —
// despite "RSS" in its path it is ATOM (`<feed><entry>`, not `<rss><item>`),
// confirmed by fetching it directly. No login, no API key, no session cookie.
//
// robots.txt (fetched 2026-08-21) sets `Crawl-delay: 5` and does not disallow
// `/jobsearch/feed/` or `/jobsearch/jobsearch`:
//   User-agent: *
//   Crawl-delay: 5
// INTER_REQUEST_DELAY_MS below honors that delay between every request this
// provider makes, including the first.
//
// `searchstring` does free-text matching against title+description.
// `locationstring` does NOT reliably filter — measured: `locationstring=
// Toronto` still returned Vancouver/Winnipeg/Québec hits — so, same
// recall-first choice arbeitsagentur.mjs already made for its nationwide
// pass, this provider does not attempt location filtering at the source;
// scan.mjs's own location_filter runs on the results afterwards.
//
// PAGE SIZE. Measured directly: every page returns exactly 100 entries while
// results remain, and a page past the end returns 0 with a plain HTTP 200 (no
// error, no signal it was the last page other than the count itself). One
// query (`manager`) transiently answered page 1 with 0 entries once and 100
// on an immediate retry seconds later — a live-service hiccup, not a stable
// end-of-results signal. This provider does not special-case it: a dry page
// ends that keyword's pagination (same convention senjob.mjs uses), which
// costs at most one keyword's remaining pages on a rare blip and is the same
// recall-first tradeoff arbeitsagentur.mjs already accepts for a single
// failed keyword request.

import { fetchTextWithRetry, BROWSER_LIKE_USER_AGENT, sleep } from './_http.mjs';
import { attrsOf } from './_html-attrs.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { resolveProfileKeywords } from './_profile-keywords.mjs';
import { paginate, reportWalks, isWholeElement, malformedPage, failedWalk } from './_paginate.mjs';

const FEED_URL = 'https://www.jobbank.gc.ca/jobsearch/feed/jobSearchRSSfeed';
const TRUSTED_HOST = 'www.jobbank.gc.ca';

/** Measured page size; a short page (< this) is the end of that keyword's results. */
const PAGE_SIZE = 100;

// Each keyword walk ends only on proof its results are done
// (providers/_paginate.mjs): a short or empty page, or a page of entries
// already seen. No page cap: an entry `max_pages` is an explicit sample per
// keyword, reported as a partial read.

/** robots.txt: `Crawl-delay: 5`. Applied between every request, including the first. */
const INTER_REQUEST_DELAY_MS = 5000;

/**
 * Reads and sanitizes the entry's `jobbankca:` config block.
 * @param {{ jobbankca?: any }} entry
 * @returns {{ keywords: string[] }}
 */
export function parseJobBankConfig(entry) {
  const cfg = (entry && entry.jobbankca) || {};
  const keywords = Array.isArray(cfg.keywords)
    ? cfg.keywords.filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim())
    : [];
  return { keywords };
}

/** @param {string} keyword @param {number} page */
export function buildFeedUrl(keyword, page) {
  const params = new URLSearchParams({ searchstring: keyword, locationstring: '', page: String(page) });
  return `${FEED_URL}?${params.toString()}`;
}

/** @param {string} url */
export function assertJobBankUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`jobbankca: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`jobbankca: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`jobbankca: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return url;
}

// Resolve an Atom element's inner text: unwrap CDATA, else decode entities.
function extractText(inner) {
  const cdata = inner.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata) return cdata[1].trim();
  return decodeEntities(inner).trim();
}

function tagText(block, tag) {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? extractText(m[1]) : '';
}

// <link rel="alternate" type="text/html" href="..."/> — an attribute here,
// not inner text (Atom), unlike an RSS <link>text</link>. An Atom entry may
// carry several <link> elements (e.g. a "self" link alongside "alternate");
// the human-facing posting page is specifically the "alternate" one, so it is
// preferred over whichever <link> happens to come first.
//
function linkHref(block) {
  const links = (block.match(/<link(?=[\s/>])[^>]*>/gi) || []).map(attrsOf);
  const alternate = links.find((a) => (a.rel || '').toLowerCase() === 'alternate') || links[0];
  return alternate && alternate.href ? decodeEntities(alternate.href).trim() : '';
}

function cleanUrl(value) {
  if (!value) return '';
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' && parsed.hostname === TRUSTED_HOST ? parsed.href : '';
  } catch {
    return '';
  }
}

// The summary embeds Location/Employer/Salary as labeled HTML inside one
// CDATA block rather than as separate Atom elements, e.g.:
//   <strong>Job number:</strong> 123<br /><strong>Location:</strong> Vancouver (BC)  <br /><strong>Employer:</strong> Acme Inc<br /><strong>Salary:</strong> $100,000.00 annually
// Each label is extracted independently — Salary is often present but is not
// part of the Job shape (_types.js), so it is read here only to bound the
// other two fields' matches and is otherwise discarded.
// Strips HTML tags to bare fixed-point, not one regex pass: a single
// `.replace(/<[^>]+>/g, '')` call can leave a residual tag-shaped fragment
// behind when the source deliberately nests malformed brackets (CodeQL
// js/incomplete-multi-character-sanitization) — this is a government feed,
// not attacker-controlled by design, but the summary text still ultimately
// originates from a third-party employer's posting content, so it is not
// trusted input either. Looping until a pass changes nothing closes that gap
// without needing a real HTML parser for two plain-text labels.
function stripTags(s) {
  let prev;
  let out = s;
  do {
    prev = out;
    out = out.replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? '' : tag));
  } while (out !== prev);
  // A malformed/nested bracket construct (`<<a>b>`) can leave a lone `>` (or,
  // symmetrically, a lone `<`) behind even at fixed point: the loop above only
  // ever removes a COMPLETE `<...>` span, and a stray unmatched bracket is
  // never one. Neither field this feeds is meant to carry markup at all, so
  // any remaining bracket — paired or not — is simply dropped rather than
  // trusted to be inert.
  return out.replace(/[<>]/g, '');
}

function summaryField(summaryHtml, label) {
  const re = new RegExp(`<strong>${label}:</strong>\\s*([\\s\\S]*?)\\s*(?:<br\\s*/?>|$)`, 'i');
  const m = summaryHtml.match(re);
  return m ? stripTags(decodeEntities(m[1])).trim() : '';
}

/**
 * Parse Job Bank's public Atom feed. Exported for unit tests.
 * @param {string} xml
 * @returns {{title: string, url: string, company: string, location: string, postedAt?: number}[]}
 */
export function parseJobBankFeed(xml) {
  /** @type {{title: string, url: string, company: string, location: string, postedAt?: number}[]} */
  const jobs = [];
  const entries = String(xml ?? '').match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi) || [];

  for (const entry of entries) {
    const url = cleanUrl(linkHref(entry));
    if (!url) continue;

    const title = tagText(entry, 'title');
    if (!title) continue;

    const summaryRaw = tagText(entry, 'summary');
    const company = summaryField(summaryRaw, 'Employer');
    const location = summaryField(summaryRaw, 'Location');

    const updatedRaw = tagText(entry, 'updated');
    const postedAt = updatedRaw ? Date.parse(updatedRaw) : NaN;

    jobs.push({
      title,
      company,
      location,
      url,
      ...(Number.isFinite(postedAt) ? { postedAt } : {}),
    });
  }

  return jobs;
}

/** @type {Provider} */
export default {
  id: 'jobbankca',

  detect(entry) {
    return entry?.provider === 'jobbankca' ? { url: FEED_URL } : null;
  },

  async fetch(entry, ctx) {
    let { keywords } = parseJobBankConfig(entry);
    // Fall back to config/profile.yml's target_roles when this entry has no
    // jobbankca.keywords[] of its own — same convention vdab.mjs uses, so a
    // user who already onboarded with target roles doesn't have to duplicate
    // them into every keyword-required provider's config by hand.
    if (!keywords.length) keywords = resolveProfileKeywords();
    if (!keywords.length) {
      throw new Error(`jobbankca: entry "${entry?.name || '(unnamed)'}" has no jobbankca.keywords[] and no config/profile.yml target_roles to fall back to`);
    }

    /** @type {Map<string, {title: string, url: string, company: string, location: string, postedAt?: number}>} */
    const byUrl = new Map();
    const errors = [];
    /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} */
    const walks = [];
    let succeeded = 0;

    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;
    for (const keyword of keywords) {
      // robots.txt Crawl-delay holds before every request: the walk paces the
      // pages after the first (delayMs); this paces each keyword's first page,
      // since an earlier keyword or entry may have just asked the same host.
      await sleep(INTER_REQUEST_DELAY_MS, ctx);
      /** @param {number} page */
      const fetchPage = async (page) => {
        const url = assertJobBankUrl(buildFeedUrl(keyword, page));
        const xml = await fetchTextWithRetry(ctx, url, {
          headers: { 'User-Agent': BROWSER_LIKE_USER_AGENT },
          redirect: 'error',
        });
        // A body that is not a whole Atom feed is a failed page: cut off part-way,
        // it would count as a short last page.
        if (!isWholeElement(xml, 'feed', 'entry')) throw malformedPage(`jobbankca: page ${page} for "${keyword}" is not a complete Atom feed`);
        const blocks = String(xml ?? '').match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi) || [];
        // Progress counts every feed entry, parsed or not. A short feed page
        // is the end of this keyword's results.
        return { rows: blocks, items: parseJobBankFeed(xml), next: blocks.length < PAGE_SIZE ? null : page + 1 };
      };
      let walk;
      try {
        walk = await paginate(ctx, entry, {
          start: 1, fetchPage, idOf: (job) => job.url, delayMs: INTER_REQUEST_DELAY_MS,
          // An entry's <id>, trimmed; a blank or absent one is no id, and the
          // walk keys that entry by its stable fingerprint instead.
          rowId: (/** @type {string} */ b) => b.match(/<id\b[^>]*>([\s\S]*?)<\/id>/i)?.[1]?.trim() || null,
        });
      } catch (err) {
        // A health probe's rejection (its request budget) is the probe's answer.
        if (probing) throw err;
        // The keyword's first page failed: recall-first, keep going.
        errors.push(`"${keyword}": ${(err && err.message) || err}`);
        walks.push(failedWalk(err, 0));
        continue;
      }
      succeeded++;
      walks.push(walk.truncated); // a later page failed: the pages already read are kept
      for (const job of walk.items) {
        if (!byUrl.has(job.url)) byUrl.set(job.url, job);
      }
    }

    // Total outage = every keyword's first request failed. A keyword that
    // answered with zero results is not an outage — recall-first, same as
    // arbeitsagentur.mjs.
    if (succeeded === 0 && errors.length) {
      throw new Error(`jobbankca: all ${keywords.length} keyword request(s) failed — ${errors[0]}`);
    }

    // Part of the board was never read: a keyword failed while another
    // answered, a later page failed, or an entry max_pages cut a keyword.
    // scan.mjs takes a board's health from the returned array, so the result
    // says so; unmarked, the board is logged reachable as if fully read.
    return reportWalks([...byUrl.values()], 'jobbankca', entry?.name, walks);
  },
};
