// "Add a job URL" on the Pipeline page (#8752): what a pasted posting URL
// becomes before the core's appendToPipeline() writes it. Kept as plain .mjs so
// a `node --test` can load it without the `@/` alias pipeline-add-url.ts uses.
//
// Every rule here is the core's, passed in by the caller (pipeline-add-url.ts loads the
// live modules from the engine checkout, the way aggregator-id.ts does):
//   validateCaptureUrl     jd-capture.mjs          what counts as a posting URL
//   stripTrackingParams    url-key.mjs             which query params are noise
//   linkedInCanonicalKey   lib/linkedin-url.mjs    which LinkedIn URL is a posting
//                          (it folds a trailing-dot host, as url-key.mjs does)
//   canonicalLinkedInJobUrl lib/linkedin-import.mjs the one URL for that posting
// No parser is restated here, so the row the web writes is the row the CLI would.
//
// Nothing is fetched. A LinkedIn posting in particular is never opened from the
// web: the LinkedIn guard (#4121, modes/_offer-verification.md) leaves its JD to
// the user, as pasted text or the employer's own posting URL.

/**
 * @typedef {{
 *   validateCaptureUrl: (value: string) => string,
 *   stripTrackingParams: (raw: string) => string,
 *   linkedInCanonicalKey: (raw: string) => string,
 *   canonicalLinkedInJobUrl: (id: string) => string,
 * }} PipelineUrlCore
 */

export const ADD_URL_INVALID = "Paste a full job-posting URL (https://…) with no spaces or sign-in details in it.";
export const ADD_URL_LINKEDIN_NOT_POSTING =
  "That LinkedIn link is not one job posting. Open the job itself and copy its link, or paste the employer's posting URL.";
export const ADD_URL_LINKEDIN_NOTE =
  "LinkedIn postings are not opened from here. To evaluate this one, paste its job description text or the employer's own posting URL.";

const MAX_URL_CHARS = 4096;

/**
 * The request body: one `url` string, nothing else read from it.
 *
 * @param {unknown} body
 * @returns {{ url: string } | { error: string }}
 */
export function parseAddUrlRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "bad request" };
  const { url } = /** @type {Record<string, unknown>} */ (body);
  if (typeof url !== "string" || !url.trim() || url.length > MAX_URL_CHARS) return { error: ADD_URL_INVALID };
  return { url: url.trim() };
}

/**
 * The offer to hand appendToPipeline() for a pasted URL, or why there is none.
 *
 * A LinkedIn posting is reduced to its job id's canonical URL, which drops
 * `trk`, `refId`, `trackingId` and the search-page wrapper (`currentJobId`)
 * alike. Any other URL loses only the core's tracking params; its own query
 * (a Greenhouse `gh_jid`, an Indeed `jk`) is the posting and stays.
 *
 * @param {string} raw
 * @param {PipelineUrlCore} core
 * @returns {{ ok: true, url: string, linkedIn: boolean, offer: { url: string, company: string, title: string, source: string } }
 *   | { ok: false, error: string }}
 */
export function pipelineUrlOffer(raw, core) {
  let valid;
  try {
    valid = core.validateCaptureUrl(raw);
  } catch {
    return { ok: false, error: ADD_URL_INVALID };
  }
  const parsed = new URL(valid);
  const id = linkedInId(parsed.href, core);
  let url;
  let linkedIn = false;
  if (id) {
    url = core.canonicalLinkedInJobUrl(id);
    linkedIn = true;
  } else if (onLinkedIn(parsed, core)) {
    return { ok: false, error: ADD_URL_LINKEDIN_NOT_POSTING };
  } else {
    url = core.stripTrackingParams(valid);
  }
  // Company and role stay empty: nothing was fetched to read them from, and a
  // guess (the host's name for an aggregator) would be wrong in the inbox.
  return { ok: true, url, linkedIn, offer: { url, company: "", title: "", source: "web-url" } };
}

/**
 * Whether the URL is on LinkedIn at all, by the shared module's own host rule:
 * the host is asked about a known posting path rather than matched here a
 * second time.
 *
 * @param {URL} parsed
 * @param {PipelineUrlCore} core
 */
function onLinkedIn(parsed, core) {
  const probe = new URL(parsed.href);
  probe.pathname = "/jobs/view/1";
  probe.search = "";
  return linkedInId(probe.href, core) !== null;
}

/**
 * The LinkedIn posting id in a URL, read through the core's canonical key
 * ("{domain}:{id}", or "" for anything that is not a LinkedIn posting).
 *
 * @param {string} href
 * @param {PipelineUrlCore} core
 */
function linkedInId(href, core) {
  const key = core.linkedInCanonicalKey(href);
  return key ? key.slice(key.indexOf(":") + 1) : null;
}

/**
 * The line the Pipeline page shows after an add.
 *
 * @param {{ added: boolean, linkedIn: boolean, historyFailed?: boolean }} result
 * @returns {string}
 */
export function addUrlMessage({ added, linkedIn, historyFailed = false }) {
  const saved = added ? "Added to your inbox." : "Already in your pipeline. Nothing was added.";
  const head = historyFailed ? `${saved} The scan history could not be updated.` : saved;
  return linkedIn ? `${head} ${ADD_URL_LINKEDIN_NOTE}` : head;
}
