// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// CVWarehouse job-page provider (CVWarehouse, Belgium). Target list:
// `tracked_companies:`, one entry per employer. A company's public job page is
// `https://jobpage.cvwarehouse.com/?companyGuid=<guid>`.
//
//   - name: Example CVWarehouse Co
//     careers_url: https://jobpage.cvwarehouse.com/?companyGuid=00000000-0000-0000-0000-000000000000
//
// The page is server-rendered and carries every posting at once (no
// pagination): one `<div data-item-collection ... data-filter-*>` block per
// posting. Its attributes hold the city (`data-filter-city`), the title
// (`data-filter-keywordsearchtitle`) and the posting text
// (`data-filter-keywordsearchdescription`, the full text, so it is returned as
// `description`); the block's `a.jobLink` carries `data-jobid` and
// `data-titleslug`. The job URL is rebuilt on the vendor host from the company
// guid, job id and slug. Employer-branded pages that embed the job page are not
// claimed; point `careers_url` at the jobpage.cvwarehouse.com URL.
//
// A page with no job-page container throws; a container with no postings is an
// empty board; job links without a parseable block throw (markup change).

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { htmlToText, visibleText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const HOST = 'jobpage.cvwarehouse.com';
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @param {unknown} raw @returns {string | null} the company guid */
function guidOf(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (u.hostname.toLowerCase().replace(/\.$/, '') !== HOST) return null;
  const g = u.searchParams.get('companyGuid');
  return g && GUID_RE.test(g) ? g.toLowerCase() : null;
}

/** @param {any} entry */
function resolveGuid(entry) {
  const a = guidOf(entry?.api);
  const c = guidOf(entry?.careers_url);
  if (a && c && a !== c) return null;
  return a ?? c;
}

const BLOCK_RE = /<div\s+data-item-collection="[^"]*"((?:\s+[\w-]+="[^"]*")*)\s*>/gi;
const LINK_RE = /<a\b[^>]*\bclass="jobLink"[^>]*>/i;

/** @param {string} tag @param {string} name */
function attr(tag, name) {
  const m = new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(tag);
  return m ? m[1] : '';
}

/**
 * Parse the job page. Exported for unit tests.
 * @param {string} html
 * @param {string} guid
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseJobPage(html, guid, company) {
  const source = String(html ?? '');
  if (!/no-jobs-on-filter|data-item-collection/.test(source)) {
    throw new Error('cvwarehouse: response is not a CVWarehouse job page (no job container)');
  }
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  /** @type {{ attrs: string, at: number }[]} */
  const blocks = [];
  BLOCK_RE.lastIndex = 0;
  let m;
  while ((m = BLOCK_RE.exec(source)) !== null) blocks.push({ attrs: m[1], at: BLOCK_RE.lastIndex });
  for (let i = 0; i < blocks.length; i++) {
    const window = source.slice(blocks[i].at, blocks[i + 1]?.at ?? source.length);
    const link = LINK_RE.exec(window)?.[0];
    if (!link) continue;
    const id = attr(link, 'data-jobid');
    const slug = safeEncodeURIComponent(decodeEntities(attr(link, 'data-titleslug')));
    const title = visibleText(attr(blocks[i].attrs, 'data-filter-keywordsearchtitle'));
    if (!/^\d+$/.test(id) || slug === null || !title || seen.has(id)) continue;
    seen.add(id);
    const text = htmlToText(decodeEntities(attr(blocks[i].attrs, 'data-filter-keywordsearchdescription')));
    jobs.push({
      title,
      url: `https://${HOST}/?companyGuid=${guid}&lang=en-US&job=${id}&q=${slug}&api=false`,
      company,
      location: visibleText(attr(blocks[i].attrs, 'data-filter-city')),
      ...(text ? { description: text } : {}),
      listingIdentity: { ats_provider: 'cvwarehouse', board_slug: guid, posting_id: id },
    });
  }
  if (jobs.length === 0 && /class="jobLink"/.test(source)) {
    throw new Error('cvwarehouse: the page has job links but no block could be parsed — the markup changed');
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'cvwarehouse',

  detect(entry) {
    const guid = resolveGuid(entry);
    return guid ? { url: `https://${HOST}/?companyGuid=${guid}` } : null;
  },

  async fetch(entry, ctx) {
    const guid = resolveGuid(entry);
    if (!guid) throw new Error(`cvwarehouse: expected an https://${HOST}/?companyGuid=<guid> careers_url for ${entry?.name ?? 'entry'}`);
    const html = await fetchTextWithRetry(ctx, `https://${HOST}/?companyGuid=${guid}&lang=en-US`, { redirect: 'error' });
    return parseJobPage(html, guid, String(entry?.name ?? ''));
  },
};
