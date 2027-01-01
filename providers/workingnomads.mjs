// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { htmlToText } from './_html-to-text.mjs';

// Working Nomads provider — board-wide aggregator feed
// (https://www.workingnomads.com/api/exposed_jobs/). Returns a JSON array of
// postings; scan.mjs applies the configured title_filter / location_filter.
//
// Wire in via a `job_boards:` entry with `provider: workingnomads`.

const FEED_URL = 'https://www.workingnomads.com/api/exposed_jobs/';

/** Epoch ms for a feed date string, or undefined when absent or unparseable. */
function toEpochMs(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parsed = Date.parse(value.trim());
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** @type {Provider} */
export default {
  id: 'workingnomads',

  /**
   * Fetches and normalizes postings from the Working Nomads public feed.
   * @param {{ name?: string }} entry - The job_boards entry being processed.
   * @param {{ fetchJson: (url: string, opts?: { redirect?: 'error'|'follow'|'manual' }) => Promise<any> }} ctx - HTTP context.
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string, description?: string, postedAt?: number}>>}
   */
  async fetch(entry, ctx) {
    // redirect:'error' prevents SSRF via server-side redirects
    const data = await ctx.fetchJson(FEED_URL, { redirect: 'error' });
    if (!Array.isArray(data)) {
      throw new Error(`workingnomads: unexpected API response — expected a JSON array, got ${data === null ? 'null' : typeof data}`);
    }

    return data
      .filter(j => j && typeof j === 'object'
        && typeof j.title === 'string' && j.title.trim() !== ''
        && typeof j.url === 'string' && /^https?:\/\//i.test(j.url.trim()))
      .map(j => {
        const job = {
          title: j.title.trim(),
          url: j.url.trim(),
          company: typeof j.company_name === 'string' && j.company_name.trim() ? j.company_name.trim() : (entry.name || 'Working Nomads'),
          location: typeof j.location === 'string' ? j.location.trim() : '',
          // Every posting on this board is remote, and its location field is an
          // eligibility label ("Worldwide", "Europe", "USA") with no Remote word.
          // Without isRemote, workplace_policy reads it as an office location,
          // and without workplaceType a workplace_filter with include_unknown:false
          // drops every row as unknown.
          isRemote: true,
          workplaceType: 'remote',
        };
        // `pub_date` is ISO 8601 with an offset (2026-10-29T09:50:51-04:00).
        const postedAt = toEpochMs(j.pub_date);
        if (postedAt !== undefined) job.postedAt = postedAt;
        // Every posting carries its HTML in `description`, so it costs no
        // request. content_filter, country_eligibility_filter and visa_filter
        // read it, and formatScanHistoryRow() fingerprints it. Omitted when the
        // text is empty, the "no signal" path each of those filters handles.
        if (typeof j.description === 'string') {
          const description = htmlToText(j.description);
          if (description) job.description = description;
        }
        return job;
      });
  },
};
