// @ts-check

/**
 * providers/_recruitee-custom-domain.mjs: second opinion on a Recruitee
 * posting whose page on the employer's own domain reads as closed.
 *
 * Recruitee's API gives each offer a `careers_url`, which can sit on a domain
 * the employer points somewhere else. EWOR's API returned
 * https://ewor.com/o/{slug}, a 404, while https://eworgmbh.recruitee.com/o/{slug}
 * was live, so the liveness check recorded open postings as expired.
 *
 * The tenant is looked up, never guessed: scan history says which company a
 * host was scanned for, and that company's portals.yml entry names its
 * *.recruitee.com board. The scanned URL stays the posting's key everywhere;
 * this only decides whether an `expired` verdict on it stands.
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

/**
 * Custom careers host -> the Recruitee offers APIs of the companies scanned
 * under it.
 *
 * @param {{historyPath: string, portalsPath: string}} paths
 * @returns {Map<string, Set<string>>}
 */
function recruiteeApisByHost({ historyPath, portalsPath }) {
  const byHost = new Map();
  let portals;
  try {
    portals = /** @type {any} */ (existsSync(portalsPath) ? loadYaml(readFileSync(portalsPath, 'utf-8')) : null);
  } catch {
    return byHost; // malformed portals.yml: no tenant is known, verdicts stand
  }
  const apisByCompany = new Map();
  for (const entry of Array.isArray(portals?.tracked_companies) ? portals.tracked_companies : []) {
    const api = recruitee.detect?.(entry)?.url;
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    if (!api || !name) continue;
    if (!apisByCompany.has(name)) apisByCompany.set(name, new Set());
    apisByCompany.get(name).add(api);
  }
  if (apisByCompany.size === 0) return byHost;

  forEachScanHistoryLine(historyPath, (line) => {
    if (!line.includes('\trecruitee-api\t')) return; // skip the parse on every other row
    const { url, company } = parseScanHistoryLine(line);
    const page = customDomainOffer(url);
    const apis = apisByCompany.get(String(company ?? '').trim());
    if (!page || !apis) return;
    if (!byHost.has(page.host)) byHost.set(page.host, new Set());
    for (const api of apis) byHost.get(page.host).add(api);
  });
  return byHost;
}

/**
 * A lookup that reads both files on first use and keeps the result, so a run
 * with no closed `/o/{slug}` page never reads them.
 *
 * @param {{historyPath: string, portalsPath: string}} paths
 * @returns {(host: string) => string[]}
 */
export function createRecruiteeApiLookup(paths) {
  /** @type {Map<string, Set<string>> | null} */
  let byHost = null;
  return (host) => [...((byHost ??= recruiteeApisByHost(paths)).get(host) ?? [])];
}

/**
 * Ask the tenant's own board about a posting its custom domain calls closed.
 *
 * `active` only when the board publishes this offer under this very address.
 * A board that does not list the offer (404) changes nothing. A board that
 * could not answer gives `uncertain`, because an `expired` verdict is written
 * to scan history and the next sweep can ask again.
 *
 * @param {string} url
 * @param {(host: string) => string[]} apisFor
 * @returns {Promise<{result: 'active' | 'uncertain', code: string, reason: string} | null>}
 *   null = the original verdict stands.
 */
export async function recheckRecruiteeOffer(url, apisFor) {
  const page = customDomainOffer(url);
  if (!page) return null;
  let unanswered = false;
  for (const api of apisFor(page.host)) {
    let offer;
    try {
      offer = (await fetchJson(`${api}${page.slug}`, { redirect: 'error', timeoutMs: TIMEOUT_MS }))?.offer;
    } catch (err) {
      if (err?.status === 404 || err?.status === 410) continue;
      unanswered = true;
      continue;
    }
    const listed = customDomainOffer(offer?.careers_url);
    if (offer?.status === 'published' && listed?.host === page.host && listed.slug === page.slug) {
      const { hostname } = new URL(api);
      return {
        result: 'active',
        code: 'recruitee_board_open',
        reason: `the page on ${page.host} is gone, but Recruitee still publishes it: https://${hostname}/o/${page.slug}`,
      };
    }
  }
  return unanswered
    ? { result: 'uncertain', code: 'recruitee_board_unavailable', reason: `the page on ${page.host} is gone, but its Recruitee board did not answer; retry later` }
    : null;
}
