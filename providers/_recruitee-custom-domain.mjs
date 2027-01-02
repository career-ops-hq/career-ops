// @ts-check

/**
 * providers/_recruitee-custom-domain.mjs: second opinion on a Recruitee
 * posting whose page on the employer's own domain is gone (HTTP 404 or 410).
 *
 * Recruitee's API gives each offer a `careers_url`, which can sit on a domain
 * the employer points somewhere else. EWOR's API returned
 * https://ewor.com/o/{slug}, a 404, while https://eworgmbh.recruitee.com/o/{slug}
 * was live, so the liveness check recorded open postings as expired.
 *
 * The tenant is looked up, never guessed: scan history says which company a
 * posting was scanned for, and that company's portals.yml entry names its
 * *.recruitee.com board. The scanned URL stays the posting's key everywhere;
 * the board's address travels beside it as `postingUrl`.
 *
 * Only the browser check's `http_gone` verdict is asked about. A page that loads
 * and says the role is closed is closure evidence, and stands. The text of a
 * 404 or 410 page is not read: EWOR's says "The page you are looking for doesn't
 * exist" for a live posting, which the closure patterns match.
 */

import { existsSync, readFileSync } from 'node:fs';
import { forEachScanHistoryLine, parseScanHistoryLine } from '../lib/scan-history-columns.mjs';
import { loadYaml } from '../lib/yaml-document.mjs';
import { fetchJson } from './_http.mjs';
import recruitee from './recruitee.mjs';

const TIMEOUT_MS = 8_000;
const OFFER_PATH_RE = /^(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/o\/([A-Za-z0-9_-]+)(?:\/c\/new)?\/?$/;

/**
 * The host (without `www.`) and offer slug of an https `/o/{slug}` page on a
 * domain other than recruitee.com, or null.
 *
 * @param {unknown} rawUrl
 * @returns {{host: string, slug: string} | null}
 */
function customDomainOffer(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    return null;
  }
  const slug = url.protocol === 'https:' ? OFFER_PATH_RE.exec(url.pathname)?.[1] : null;
  if (!slug || url.hostname.endsWith('.recruitee.com')) return null;
  return { host: url.hostname.replace(/^www\./, ''), slug };
}

/** @typedef {{host: string, slug: string}} OfferPage */

/**
 * The Recruitee offers APIs of the companies scanned under each custom careers
 * host, and of the company each posting itself was scanned for.
 *
 * @param {{historyPath: string, portalsPath: string}} paths
 * @returns {{byHost: Map<string, Set<string>>, byPosting: Map<string, Set<string>>}}
 */
function recruiteeApis({ historyPath, portalsPath }) {
  const byHost = new Map();
  const byPosting = new Map();
  let portals;
  try {
    portals = /** @type {any} */ (existsSync(portalsPath) ? loadYaml(readFileSync(portalsPath, 'utf-8')) : null);
  } catch {
    return { byHost, byPosting }; // malformed portals.yml: no tenant is known, verdicts stand
  }
  const apisByCompany = new Map();
  for (const entry of Array.isArray(portals?.tracked_companies) ? portals.tracked_companies : []) {
    if (entry?.enabled === false) continue; // a scan skips it, so this does too
    const api = recruitee.detect?.(entry)?.url;
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    if (!api || !name) continue;
    if (!apisByCompany.has(name)) apisByCompany.set(name, new Set());
    apisByCompany.get(name).add(api);
  }
  if (apisByCompany.size === 0) return { byHost, byPosting };

  forEachScanHistoryLine(historyPath, (line) => {
    if (!line.includes('\trecruitee-api\t')) return; // skip the parse on every other row
    const { url, company } = parseScanHistoryLine(line);
    const page = customDomainOffer(url);
    if (!page) return;
    const posting = `${page.host}/${page.slug}`;
    if (!byHost.has(page.host)) byHost.set(page.host, new Set());
    if (!byPosting.has(posting)) byPosting.set(posting, new Set());
    for (const api of apisByCompany.get(String(company ?? '').trim()) ?? []) {
      byHost.get(page.host).add(api);
      byPosting.get(posting).add(api);
    }
  });
  return { byHost, byPosting };
}

/**
 * A lookup that reads both files on first use and keeps the result, so a run
 * with no missing `/o/{slug}` page never reads them.
 *
 * A scanned posting is asked about at its own company's board only. One that
 * was never scanned (a pasted link) uses the host's board when there is just
 * one, since two tenants on one host leave no way to tell whose it is.
 *
 * @param {{historyPath: string, portalsPath: string}} paths
 * @returns {(page: OfferPage) => string[]}
 */
export function createRecruiteeApiLookup(paths) {
  /** @type {ReturnType<typeof recruiteeApis> | null} */
  let known = null;
  return ({ host, slug }) => {
    known ??= recruiteeApis(paths);
    const own = known.byPosting.get(`${host}/${slug}`);
    if (own) return [...own];
    const shared = [...(known.byHost.get(host) ?? [])];
    return shared.length === 1 ? shared : [];
  };
}

/**
 * The translation a scanned `?lang=` picks, when the offer has several.
 *
 * @param {any} offer
 * @param {string} scannedUrl
 * @returns {string | undefined} its key in `offer.translations`
 */
function pickedLanguage(offer, scannedUrl) {
  const lang = new URL(scannedUrl).searchParams.get('lang')?.toLowerCase();
  const codes = Object.keys(offer.translations ?? {});
  return codes.length > 1 ? codes.find((code) => code.toLowerCase() === lang) : undefined;
}

/**
 * The board's own page for a posting. The language is left out for an offer in
 * one language: the board redirects it away, which a reader would take for
 * another page.
 *
 * @param {string} api
 * @param {string} slug
 * @param {string | undefined} language
 * @returns {string}
 */
function boardPage(api, slug, language) {
  const page = new URL(`https://${new URL(api).hostname}/o/${slug}`);
  if (language) page.searchParams.set('lang', language);
  return page.href;
}

/**
 * Does the offer's own text say the role is closed ("This position has been
 * filled")? Read as the other ATS APIs' text is, in the scanned language. The
 * check also reads the URL it is given, so it gets the board's page: a scanned
 * `?error=true` says nothing about the offer.
 *
 * @param {any} offer
 * @param {string | undefined} language
 * @param {string} postingUrl the board's own page
 * @returns {Promise<boolean>}
 */
async function saysClosed(offer, language, postingUrl) {
  // Loaded here because only a published match needs it.
  const { jdHtmlToText, withApiTextClosure } = await import('../browser-extract.mjs');
  const version = (language && offer.translations[language]) || offer;
  const body = [version.description, version.requirements].map(jdHtmlToText).join('\n');
  // Read apart from the title: "Other jobs: Engineer" would pass for a
  // related-jobs heading, and the text under one is ignored.
  return [jdHtmlToText(version.title), body].some((text) => withApiTextClosure({ text }, postingUrl, 'recruitee')?.closed === true);
}

/** @param {unknown} value */
function isHttpsUrl(value) {
  try {
    return new URL(String(value)).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Ask the tenant's own board about a posting its custom domain no longer serves.
 *
 * `active` only when the board publishes this offer under this very address and
 * its text does not say the role is closed. A board that does not list the
 * offer (404) changes nothing. A board that could not answer, or whose answer
 * lacks a status or an address, gives `uncertain`, because an `expired` verdict
 * is written to scan history and the next sweep can ask again. So does a scan
 * history that could not be read.
 *
 * @param {string} url
 * @param {(page: OfferPage) => string[]} apisFor
 * @returns {Promise<{result: 'active' | 'uncertain', code: string, reason: string, postingUrl?: string} | null>}
 *   null = the original verdict stands. `postingUrl` = the board's own page for
 *   an `active` posting, to read the JD from.
 */
export async function recheckRecruiteeOffer(url, apisFor) {
  const page = customDomainOffer(url);
  if (!page) return null;
  let apis;
  try {
    apis = apisFor(page);
  } catch (err) {
    const why = String(err?.message ?? err).split('\n')[0];
    return { result: 'uncertain', code: 'recruitee_lookup_failed', reason: `the page on ${page.host} is gone, and its Recruitee board could not be looked up (${why})` };
  }
  let unanswered = false;
  for (const api of apis) {
    let offer;
    try {
      offer = (await fetchJson(`${api}${page.slug}`, { redirect: 'error', timeoutMs: TIMEOUT_MS }))?.offer;
    } catch (err) {
      if (err?.status === 404 || err?.status === 410) continue;
      unanswered = true;
      continue;
    }
    // The API's answer for a missing offer is a 404, so a 200 that does not say
    // whether the offer is published, or where, is no answer.
    const status = typeof offer?.status === 'string' ? offer.status.trim() : '';
    const hasAddress = isHttpsUrl(offer?.careers_url) || isHttpsUrl(offer?.url);
    if (!status || (status === 'published' && !hasAddress)) {
      unanswered = true;
      continue;
    }
    // The provider's own order: `careers_url`, then `url`.
    const listed = customDomainOffer(offer.careers_url) ?? customDomainOffer(offer.url);
    if (status !== 'published' || listed?.host !== page.host || listed.slug !== page.slug) continue;
    const language = pickedLanguage(offer, url);
    const postingUrl = boardPage(api, page.slug, language);
    if (!(await saysClosed(offer, language, postingUrl))) {
      return {
        result: 'active',
        code: 'recruitee_board_open',
        reason: `the page on ${page.host} is gone, but Recruitee still publishes it: ${postingUrl}`,
        postingUrl,
      };
    }
  }
  return unanswered
    ? { result: 'uncertain', code: 'recruitee_board_unavailable', reason: `the page on ${page.host} is gone, but its Recruitee board did not answer; retry later` }
    : null;
}
