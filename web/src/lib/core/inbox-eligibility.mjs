import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveCodeRoot } from './code-root.mjs';

const GLOBAL_REMOTE = /\b(worldwide|world wide|global|globally)\b/i;
const ANYWHERE = /\banywhere\b/i;
const BARE_REMOTE = /^\s*(?:remote|remoto)\s*$/i;
const KNOWN_PLACE_SENTINEL = new Set(['ZZ']);
const UNAMBIGUOUS_COUNTRY_CODES = new Set(['us', 'uk', 'gb']);

function isUniversalRemote(loc) {
  if (GLOBAL_REMOTE.test(loc)) return true;
  if (!ANYWHERE.test(loc)) return false;
  const scoped = loc.match(/\banywhere\b\s+in\s+(.+)/i);
  return !scoped || /^the\s+world\b|^world\b/i.test(scoped[1].trim());
}

function regionMatches(loc, region) {
  const r = region.trim().toLowerCase();
  if (!r) return false;
  const escaped = r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z])${escaped}($|[^a-z])`, 'i').test(loc);
}

/**
 * Pure matcher factory reusing `providers/_country.mjs` and
 * `lib/location-normalize.mjs` so the inbox warning matches the scanner's
 * country, alias, city, and USPS state-code rules without keeping a second copy.
 *
 * @param {string[]} authorizedRegions
 * @param {{
 *   canonicalCountryName: (value: unknown) => string;
 *   homeCountryCodes: (keywords: unknown, usStateNames?: Set<string>) => Set<string>;
 *   namesPlaceOutsideHome: (location: unknown, home: Set<string>, namesUsState?: boolean | ((segment: string) => boolean)) => boolean;
 *   usStateNames: string[];
 * }} core
 * @returns {(location: string | undefined) => "ok" | "warn" | null}
 */
export function buildInboxEligibilityMatcher(authorizedRegions, core) {
  const regions = Array.isArray(authorizedRegions)
    ? authorizedRegions.filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim().toLowerCase())
    : [];
  const stateNames = new Set(core.usStateNames);
  const statePatterns = core.usStateNames
    .filter((name) => name !== 'georgia')
    .map((name) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u'));
  const namesUsState = (segment) => statePatterns.some((pattern) => pattern.test(segment));
  const expanded = regions.map((region) => {
    if (UNAMBIGUOUS_COUNTRY_CODES.has(region)) {
      const name = core.canonicalCountryName(region);
      return name ? name.toLowerCase() : region;
    }
    return region;
  });
  const home = new Set();
  let hasBroadRegion = false;
  for (const region of expanded) {
    const codes = core.homeCountryCodes([region], stateNames);
    if (codes.size > 0) {
      for (const code of codes) home.add(code);
    } else if (/^(?:eu|european union|europe|emea|apac|asia|africa|latam|(?:north|south|latin) america|worldwide|global|international)$/.test(region)) {
      hasBroadRegion = true;
    }
  }

  return (location) => {
    if (!location) return null;
    const loc = location.toLowerCase();
    if (isUniversalRemote(loc)) return 'ok';
    if (regions.some((r) => regionMatches(loc, r))) return 'ok';
    if (home.size > 0) {
      if (core.namesPlaceOutsideHome(location, home, namesUsState)) return hasBroadRegion ? null : 'warn';
      if (BARE_REMOTE.test(loc)) return null;
      return core.namesPlaceOutsideHome(location, KNOWN_PLACE_SENTINEL, namesUsState) ? 'ok' : null;
    }
    if (BARE_REMOTE.test(loc)) return null;
    return regions.length > 0 && !hasBroadRegion ? 'warn' : null;
  };
}

/**
 * Load the shared core location helpers on the server and build an eligibility
 * matcher for the candidate's `authorizedRegions`. Mirrors `workplace-policy.mjs`
 * because Turbopack keeps `web/` as its bundle root.
 *
 * @param {string[]} authorizedRegions
 * @param {string} [codeRoot]
 * @returns {Promise<(location: string | undefined) => "ok" | "warn" | null>}
 */
export async function loadInboxEligibilityMatcher(
  authorizedRegions,
  codeRoot = resolveCodeRoot(process.cwd(), process.env),
) {
  const countryUrl = pathToFileURL(path.join(codeRoot, 'providers', '_country.mjs')).href;
  const locationUrl = pathToFileURL(path.join(codeRoot, 'lib', 'location-normalize.mjs')).href;
  const [country, locNorm] = await Promise.all([
    import(/* webpackIgnore: true */ countryUrl),
    import(/* webpackIgnore: true */ locationUrl),
  ]);
  return buildInboxEligibilityMatcher(authorizedRegions, {
    canonicalCountryName: country.canonicalCountryName,
    homeCountryCodes: country.homeCountryCodes,
    namesPlaceOutsideHome: country.namesPlaceOutsideHome,
    usStateNames: locNorm.USPS_STATES.map(([name]) => name),
  });
}
