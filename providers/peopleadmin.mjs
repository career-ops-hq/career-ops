// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// PeopleAdmin provider — an applicant tracking system used by universities and
// colleges in the US and Canada (→ tracked_companies:, one entry per employer).
//
//   - name: Example University
//     careers_url: https://exampleuniversity.peopleadmin.com/postings/search
//
// A career site publishes its open postings as one Atom feed,
// `/postings/all_jobs.atom`, which its search page links. One request returns
// the whole board, so there is no pagination.
//
// detect() claims `<tenant>.peopleadmin.com` and `<tenant>.peopleadmin.ca`. A
// career site on the employer's own domain (jobs.exampleuniversity.edu) serves
// the same feed but cannot be recognised, so set `provider: peopleadmin`. Only
// the host is used, and it must be a public named one.
//
// URLs are read from `api` then `careers_url`; only https values count, and a
// malformed or non-https one is skipped. A tenant host (not `www.`) in either
// field wins, so a tenant `careers_url` beats a custom-domain `api`; detect()
// needs a tenant host. fetch() falls back to the first public named host, for
// the custom-domain case above.
//
// Remove a stale `api` left over from another ATS (a Greenhouse board URL, say)
// when a PeopleAdmin tenant is identified by `careers_url`: detect() runs in
// provider order, so a recognizable ATS `api` can claim the entry before
// PeopleAdmin and the scan keeps reading that old board.
//
// Feed shape (checked live on 2026-12-31: 1,048 postings on four career sites,
// the same number each site's search page counts):
//   <feed xmlns="http://www.w3.org/2005/Atom"> ... <entry>
//     <id>https://exampleuniversity.peopleadmin.com/postings/1234</id>
//     <published>2026-12-18T14:25:23-05:00</published>
//     <updated>2026-12-18T14:25:23-05:00</updated>
//     <link rel="alternate" type="text/html" href="https://exampleuniversity.peopleadmin.com/postings/1234"/>
//     <title>Research &amp; Data Analyst</title>
//     <content>&lt;div&gt;One field of the posting…&lt;/div&gt;</content>
//     <author><name>Department - 1234</name></author>
//   </entry>
// A site with no open postings sends one entry instead, "No Positions Currently
// Open", linked to /postings/search. That is an empty board, not a posting.
//
// What the feed does not carry:
//   - a place. `default_location: "City, ST"` on the entry fills it;
//   - the full text. <content> is one field of the posting (on one site checked,
//     the duties without the requirements), so it is `visaText`, not
//     `description`;
//   - a posting id outside the links, so no `listingIdentity` is returned (it
//     may not be parsed out of a URL), and no requisition id.
//
// robots.txt allows a few named crawlers and disallows the rest. It is not a
// gate for a provider (Source Indexing Policy, rule 6).

import { attrsOf } from './_html-attrs.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { departmentTeamFields } from './_department-team.mjs';
import { fetchTextWithRetry } from './_http.mjs';
import { postedDateMs } from './_posted-date.mjs';
import { isPublicNamedHost } from './_public-host.mjs';

const TENANT_HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.peopleadmin\.(?:com|ca)$/;
const FEED_PATH = '/postings/all_jobs.atom';
const POSTING_PATH_RE = /^\/postings\/\d+$/;
const NO_POSTINGS_PATH = '/postings/search';
// The site builds the feed on request: 2.2 s of server time for 459 postings, before the download.
const FEED_TIMEOUT_MS = 30_000;

/**
 * Host of the entry's https URL without trailing dots, or null. The path and
 * port are not used.
 * @param {any} entry
 * @returns {string | null}
 */
function hostOf(entry) {
  const hosts = [];
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string') continue;
    try {
      const url = new URL(raw.trim());
      if (url.protocol === 'https:') hosts.push(url.hostname.replace(/\.+$/, ''));
    } catch {
      // malformed candidate: try the next field
    }
  }
  return hosts.find((h) => TENANT_HOST_RE.test(h) && !h.startsWith('www.')) ?? hosts.find((h) => isPublicNamedHost(h)) ?? null;
}

/** @type {Provider} */
export default {
  id: 'peopleadmin',

  detect(entry) {
    const host = hostOf(entry);
    if (!host || !TENANT_HOST_RE.test(host) || host.startsWith('www.')) return null;
    return { url: `https://${host}${FEED_PATH}` };
  },

  async fetch(entry, ctx) {
    const host = hostOf(entry);
    if (!host || !isPublicNamedHost(host)) {
      throw new Error(`peopleadmin: careers_url must be an https URL on a public named host for ${entry?.name ?? 'entry'}`);
    }
    const xml = await fetchTextWithRetry(ctx, `https://${host}${FEED_PATH}`, {
      redirect: 'error',
      timeoutMs: FEED_TIMEOUT_MS,
    });
    return parsePeopleAdminFeed(xml, { host, company: entry.name, defaultLocation: entry.default_location });
  },
};

/**
 * Text of the first `<tag>` in an entry. The feed escapes all text, so a tag
 * name inside a value never looks like a tag.
 * @param {string} entry
 * @param {string} tag
 */
function tagText(entry, tag) {
  const open = `<${tag}>`;
  const start = entry.indexOf(open);
  const end = start < 0 ? -1 : entry.indexOf(`</${tag}>`, start);
  return end < 0 ? '' : decodeEntities(entry.slice(start + open.length, end)).trim();
}

/**
 * Path of the entry's page, or '' when it is not an https page of this host.
 * @param {string} entry
 * @param {string} host
 */
function pagePath(entry, host) {
  const link = (entry.match(/<link\s[^<>]*>/g) ?? []).map(attrsOf).find((a) => a.rel === 'alternate');
  try {
    const url = new URL(decodeEntities(link?.href ?? ''));
    return url.protocol === 'https:' && url.host === host ? url.pathname : '';
  } catch {
    return '';
  }
}

/**
 * Parse a PeopleAdmin Atom feed. Exported for unit tests.
 *
 * Throws when the body is not a complete Atom feed, and when it has entries or
 * posting links but no entry is a posting or the "no positions" notice. A
 * single entry without a title or a posting link is skipped.
 *
 * @param {unknown} xml
 * @param {{host: string, company?: string, defaultLocation?: unknown}} options
 * @returns {import('./_types.js').Job[]}
 */
export function parsePeopleAdminFeed(xml, { host, company, defaultLocation }) {
  const feed = typeof xml === 'string' ? xml.trim() : '';
  if (!/<feed[\s>]/.test(feed) || !feed.endsWith('</feed>')) {
    throw new Error(`peopleadmin: ${host}${FEED_PATH} did not return a complete Atom feed (got ${typeof xml === 'string' ? `${xml.length} characters` : typeof xml})`);
  }
  const location = typeof defaultLocation === 'string' ? defaultLocation.trim() : '';
  const entries = feed.split(/<entry(?=[\s>])/).slice(1);

  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  // Without entries, a posting link means that they are marked up in a way the split does not know.
  let empty = entries.length === 0 && !/\/postings\/\d/.test(feed);
  for (const entry of entries) {
    const path = pagePath(entry, host);
    if (path === NO_POSTINGS_PATH) empty = true;
    const title = tagText(entry, 'title');
    if (!title || !POSTING_PATH_RE.test(path)) continue;

    const postedAt = postedDateMs(tagText(entry, 'published'));
    const visaText = htmlToText(tagText(entry, 'content'));
    jobs.push({
      title,
      url: `https://${host}${path}`,
      company: company ?? '',
      location,
      ...departmentTeamFields(tagText(entry, 'name')),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(visaText ? { visaText } : {}),
    });
  }
  if (jobs.length === 0 && !empty) {
    throw new Error(`peopleadmin: none of the ${entries.length} entries in ${host}${FEED_PATH} is a posting; the feed format changed`);
  }
  return jobs;
}
