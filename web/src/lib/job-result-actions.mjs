import { postingIdentityKey } from "./core/url-key.mjs";
import { statusToken } from "./pipeline-sankey.mjs";
import { postingHref, soleMarkdownLinkTarget } from "./posting-url.mjs";

function reportNumberFromTarget(cell) {
  const target = soleMarkdownLinkTarget(cell)?.trim().replace(/^<|>$/g, "");
  // The client cannot load tracker-parse.mjs. Mirror its rejection of URL
  // schemes and protocol-relative targets, also treating UNC paths as remote.
  if (!target || /^(?:[a-z][a-z\d+.-]*:|[/\\]{2})/i.test(target)) return null;
  const pathname = target.split(/[?#]/, 1)[0];
  const match = pathname.match(/(?:^|[/\\])(\d+)-(?!RESERVED\.md$)[^/\\]+\.md$/);
  return match ? Number(match[1]) : null;
}

/**
 * The worker returns a report number. /pipeline/[id] prefers a tracker row
 * with that id, so use the row that actually links to the report when present.
 * @template {{n: string, report: string, status: string}} App
 * @param {{input?: string, reportN?: number | null}} job
 * @param {App[]} applications
 * @param {{url: string, done: boolean}[]} inbox
 */
export function jobResultTargets(job, applications, inbox) {
  const href = postingHref(job.input);
  const urlKey = postingIdentityKey(href);
  const reportN = job.reportN;
  const hasReport = typeof reportN === "number" && Number.isSafeInteger(reportN) && reportN > 0;
  const linked = hasReport ? applications.filter((app) => reportNumberFromTarget(app.report) === reportN) : [];
  const [candidate] = linked;
  const app = linked.length === 1 && /^\d+$/.test(candidate.n)
    && !applications.some((item) => item !== candidate && Number(item.n) === Number(candidate.n)) ? candidate : null;
  const standaloneReport = hasReport && linked.length === 0 && !applications.some((item) => Number(item.n) === reportN);
  const reportId = app?.n ?? (standaloneReport ? String(reportN) : null);
  const discard = app?.status.trim() && statusToken(app.status) === "EVALUATED" ? app : null;
  const pending = !hasReport && urlKey ? inbox.filter((item) => !item.done && postingIdentityKey(item.url) === urlKey) : [];
  const skipUrl = pending.length === 1 ? pending[0].url : null;
  return { posting: urlKey ? href : "", reportId, discard, skipUrl };
}
