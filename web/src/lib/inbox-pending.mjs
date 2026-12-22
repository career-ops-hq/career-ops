import { unwrapReportUrlToken } from "./core/report-url-token.mjs";
import { canonicalJobKey } from "./core/url-key.mjs";
import { postingHref, readTrackerUrl } from "./posting-url.mjs";

// Only the token right after a label: a link further along the line is prose,
// and can name a different opening. `**URL:**` may sit inline in the header
// (the core's resolveReportUrl rule); the official posting is its own line, as
// merge-tracker.mjs reads it.
const URL_FIELDS = [
  /\*\*URL:\*\*[ \t]*(\S+)/,
  /^ {0,3}\*\*Official employer posting:\*\*[ \t]*(\S+)/i,
];

/**
 * The posting URLs a report's header records. The tracker row may hold a
 * job-board link while the inbox holds the employer's, or the other way round.
 * Body sections, fences and comments are not metadata (same stop as
 * merge-tracker.mjs).
 *
 * @param {string} report
 * @returns {string[]}
 */
export function reportPostingUrls(report) {
  const urls = [];
  for (const line of report.split(/\r\n?|\n/)) {
    if (/^[ \t]*(?:#{2,}(?:\s|$)|`{3,}|~{3,}|<!--)/.test(line)) break;
    for (const field of URL_FIELDS) {
      const token = line.match(field)?.[1];
      const url = token && postingHref(unwrapReportUrlToken(token));
      if (url) urls.push(url);
    }
  }
  return urls;
}

/**
 * A saved tracker row completes its inbox discovery even when the evaluator
 * did not update pipeline.md's checkbox. The row's own URL and its report's
 * URLs (`reportUrls`) both count. Use posting identity, never a title
 * or company match: sibling openings must stay available for evaluation.
 *
 * @template {{ url: string, done: boolean }} T
 * @param {T[]} inbox
 * @param {{url?: string, reportUrls?: string[]}[]} applications
 * @returns {T[]}
 */
export function reconcileInbox(inbox, applications) {
  const tracked = new Set(applications
    .flatMap((app) => [readTrackerUrl(app.url), ...(app.reportUrls ?? [])])
    .map((url) => canonicalJobKey(url))
    .filter(Boolean));
  return inbox.map((job) => {
    const key = canonicalJobKey(job.url);
    return !job.done && key && tracked.has(key) ? { ...job, done: true } : job;
  });
}

/**
 * Pending inbox postings, deduped by URL (pipeline.md can list the same
 * posting twice), so the header count, the tab count and the triage list
 * agree on one number.
 *
 * @template {{ url: string, done: boolean }} T
 * @param {T[]} inbox
 * @returns {T[]}
 */
export function pendingInbox(inbox) {
  const seen = new Set();
  const out = [];
  for (const j of inbox) {
    const key = canonicalJobKey(j.url) || j.url;
    if (j.done || seen.has(key)) continue;
    seen.add(key);
    out.push(j);
  }
  return out;
}
