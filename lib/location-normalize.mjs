/**
 * location-normalize.mjs — one canonical form for a posting's location string.
 *
 * Providers write one place many ways ("Austin, TX", "Austin, Texas, United
 * States", "Austin, TX 78701"). Per place, the canonical form is:
 *   - US:        "City, ST"
 *   - elsewhere: "City, Country"
 *   - remote:    "Remote (US)", "Remote (Germany)", "Remote"
 *   - count:     "Multiple Locations" for "3 Locations"
 * Several places join with "; ". A hybrid or on-site marker is returned as
 * `workMode` and left out of the text, as is a trailing remote marker on a
 * place narrower than a country.
 *
 * A place this module cannot read with certainty keeps its own spelling. No
 * city is guessed into a state or a country, and no city alias is rewritten.
 * Pure and idempotent.
 */

import { canonicalCountryName } from '../providers/_country.mjs';
import { locationNameVariants } from '../providers/_location-names.mjs';
import { asciiFold } from './ascii-fold.mjs';
import { US_METRO_SPEC } from './us-metros.mjs';

/** Frozen USPS [state name, abbreviation] pairs, lowercase. */
export const USPS_STATES = Object.freeze([
  Object.freeze(['alabama', 'al']),
  Object.freeze(['alaska', 'ak']),
  Object.freeze(['arizona', 'az']),
  Object.freeze(['arkansas', 'ar']),
  Object.freeze(['california', 'ca']),
  Object.freeze(['colorado', 'co']),
  Object.freeze(['connecticut', 'ct']),
  Object.freeze(['delaware', 'de']),
  Object.freeze(['florida', 'fl']),
  Object.freeze(['georgia', 'ga']),
  Object.freeze(['hawaii', 'hi']),
  Object.freeze(['idaho', 'id']),
  Object.freeze(['illinois', 'il']),
  Object.freeze(['indiana', 'in']),
  Object.freeze(['iowa', 'ia']),
  Object.freeze(['kansas', 'ks']),
  Object.freeze(['kentucky', 'ky']),
  Object.freeze(['louisiana', 'la']),
  Object.freeze(['maine', 'me']),
  Object.freeze(['maryland', 'md']),
  Object.freeze(['massachusetts', 'ma']),
  Object.freeze(['michigan', 'mi']),
  Object.freeze(['minnesota', 'mn']),
  Object.freeze(['mississippi', 'ms']),
  Object.freeze(['missouri', 'mo']),
  Object.freeze(['montana', 'mt']),
  Object.freeze(['nebraska', 'ne']),
  Object.freeze(['nevada', 'nv']),
  Object.freeze(['new hampshire', 'nh']),
  Object.freeze(['new jersey', 'nj']),
  Object.freeze(['new mexico', 'nm']),
  Object.freeze(['new york', 'ny']),
  Object.freeze(['north carolina', 'nc']),
  Object.freeze(['north dakota', 'nd']),
  Object.freeze(['ohio', 'oh']),
  Object.freeze(['oklahoma', 'ok']),
  Object.freeze(['oregon', 'or']),
  Object.freeze(['pennsylvania', 'pa']),
  Object.freeze(['rhode island', 'ri']),
  Object.freeze(['south carolina', 'sc']),
  Object.freeze(['south dakota', 'sd']),
  Object.freeze(['tennessee', 'tn']),
  Object.freeze(['texas', 'tx']),
  Object.freeze(['utah', 'ut']),
  Object.freeze(['vermont', 'vt']),
  Object.freeze(['virginia', 'va']),
  Object.freeze(['washington', 'wa']),
  Object.freeze(['west virginia', 'wv']),
  Object.freeze(['wisconsin', 'wi']),
  Object.freeze(['wyoming', 'wy']),
]);

const STATE_BY_NAME = new Map([...USPS_STATES, ['district of columbia', 'dc']]);
const STATE_CODES = new Set(STATE_BY_NAME.values());

const collapse = (s) => s.replace(/\s+/g, ' ').trim();
const cityKey = (city, state) => `${city.toLowerCase().replace(/\./g, '').replace(/^saint /, 'st ')}|${state}`;

const METRO_BY_CITY = new Map();
for (const line of US_METRO_SPEC.trim().split('\n')) {
  const [metro, ...others] = line.split('|');
  const metroState = metro.slice(-2);
  for (const entry of [metro, ...others]) {
    const [, city, state = metroState] = entry.match(/^(.+?)(?:, ([A-Z]{2}))?$/);
    METRO_BY_CITY.set(cityKey(city, state), metro);
  }
}

const PLACE_SEPARATOR = /\s*[;|\u00b7]\s*/u;
const MULTIPLE = /^(?:\d+\+? locations|multiple locations)$/i;
const ZIP = /\s+\d{5}(?:-\d{4})?$/;
// Only a place that is nothing but the marker and a region, so "Remote Sensing
// Lab, Boston" and "Austin or Remote" are left alone.
// The words boards print for a remote, hybrid or on-site role in German,
// Spanish, French, Italian, Portuguese, Dutch, Swedish and Polish, next to the
// English ones. They only mark the work mode: the place text keeps its own rules.
const REMOTE_WORD = String.raw`remote|work from home|remoto|trabajo remoto|trabalho remoto|home[ -]?office|telearbeit|t[eé]l[eé]travail|teletrabajo|teletrabalho|à distance|lavoro da remoto|da remoto|thuiswerk|op afstand|distansarbete|hemarbete|p[aå] distans|praca zdalna|zdalnie`;
// "Fully remote", "100% Remote", "Full remote", "100% remoto" say the same as "Remote".
const REMOTE_LEAD = String.raw`(?:(?:fully|full|completely|entirely|totally|totalmente|completamente|100\s?%)[ -]+)?`;
const HYBRID_WORD = String.raw`hybrid|hybride|h[ií]brido|ibrido|hybrydowa|hybrydowo|hybridarbete`;
const ONSITE_WORD = String.raw`on[- ]?site|in[- ]?office|vor ort|presencial|sur site|sur place|pr[eé]sentiel|in sede|in presenza|op locatie|p[aå] plats|stacjonarnie`;

const REMOTE = new RegExp(String.raw`^${REMOTE_LEAD}(?:${REMOTE_WORD})(?:(?:\s*[-,:(\u2013\u2014]\s*|\s+in\s+|\s+)(.*?)\)?)?$`, 'iu');
const REMOTE_MODE = new RegExp(String.raw`^${REMOTE_LEAD}(?:${REMOTE_WORD})(?:$|\s*[-,:(\u2013\u2014])`, 'iu');
const MODE_ONLY = new RegExp(String.raw`^(?:(${HYBRID_WORD})|${ONSITE_WORD})$`, 'iu');
const REMOTE_SUFFIX = new RegExp(String.raw`\s*(?:\(|-\s+|,\s*)${REMOTE_LEAD}(?:${REMOTE_WORD})\)?$`, 'iu');
// A marker in front of the place ("Hybrid - Austin, TX"). Remote is left out: "Remote - Austin, TX"
// does not say the work is in Austin.
const MODE_PREFIX = new RegExp(String.raw`^(${HYBRID_WORD}|${ONSITE_WORD})\s*(?:[-:\u2013\u2014])\s+(?=\S)`, 'iu');
const BARE_ZIP = /^\d{5}(?:-\d{4})?$/;
const MODE_SUFFIX = new RegExp(String.raw`\s*(?:\(|-\s+|,\s*)(${HYBRID_WORD}|${ONSITE_WORD})\)?$`, 'iu');
const IS_HYBRID = new RegExp(String.raw`^(?:${HYBRID_WORD})$`, 'iu');

/** "tx", "TX" or "Texas" -> "TX"; '' when it is not a US state. */
export function stateCode(value) {
  const lower = value.toLowerCase();
  if (STATE_BY_NAME.has(lower)) return STATE_BY_NAME.get(lower).toUpperCase();
  // The District of Columbia is also written with its dots.
  if (/^D\.C\.?$/.test(value)) return 'DC';
  return /^[A-Z]{2}$/.test(value) && STATE_CODES.has(lower) ? value : '';
}

// A two-letter code after a city is more often a region than a country: "SK" is
// Saskatchewan, "SA" South Australia, "PE" Pernambuco. Only US and UK are safe.
const namedCountry = (value) => (/^[a-z]{2}$/i.test(value) && !/^(?:us|uk)$/i.test(value) ? '' : canonicalCountryName(value));

function canonicalRemote(region) {
  if (!region) return 'Remote';
  const country = namedCountry(region);
  if (country === 'United States') return 'Remote (US)';
  return country ? `Remote (${country})` : null;
}

// After a comma "OR" is Oregon.
const PLACE_JOINER = /(\s*\/\s*|(?<!,)\s+(?:&|and|or)\s+)/i;

function namesRegion(place) {
  let bare = place;
  while (REMOTE_SUFFIX.test(bare) || MODE_SUFFIX.test(bare)) bare = bare.replace(REMOTE_SUFFIX, '').replace(MODE_SUFFIX, '');
  const parts = bare.split(',')
    .map((part) => part.trim()).filter((part) => !BARE_ZIP.test(part));
  if (parts.length < 2) return false;
  const region = parts.at(-1).replace(ZIP, '');
  return Boolean(stateCode(region) || namedCountry(region));
}

/**
 * The places of "Paris, France / Berlin, Germany". Split only when every one names its own state
 * or country: "St. John's, Newfoundland and Labrador, Canada" is one place.
 * @param {string} text
 */
function joinedPlaces(text) {
  // "Remote - Austin, TX or Dallas, TX": Remote is about the whole list
  if (REMOTE.test(text)) return [text];
  // Split first: a long real list ("Austin, TX; ...; Tucson, AZ" or the same
  // joined with " / ") must keep its last cities. Each candidate is bounded by
  // the per-place clamp in normalizeLocation before the suffix loop sees it.
  const pieces = text.split(PLACE_JOINER);
  const places = [];
  let place = pieces[0];
  for (let i = 1; i < pieces.length; i += 2) {
    // namesRegion() strips suffixes off `place`; bound it each time so a
    // hostile KB-sized run of joiners stays linear.
    const candidate = place.length > MAX_PLACE_LENGTH ? place.slice(0, MAX_PLACE_LENGTH) : place;
    if (namesRegion(candidate)) {
      places.push(place);
      place = pieces[i + 1];
    } else {
      place += pieces[i] + pieces[i + 1];
    }
  }
  const last = place.length > MAX_PLACE_LENGTH ? place.slice(0, MAX_PLACE_LENGTH) : place;
  return namesRegion(last) ? [...places, place] : [text];
}

function canonicalPlace(place) {
  if (MULTIPLE.test(place)) return 'Multiple Locations';
  const remote = place.match(REMOTE);
  if (remote) return canonicalRemote((remote[1] ?? '').trim()) ?? place;

  const parts = place.split(',').map((part) => part.trim());
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !part)) return place;
  const [city, region] = parts;
  // "Georgia" is a state and a country, so "Tbilisi, Georgia" stays as written.
  if (parts.at(-1).toLowerCase() === 'georgia') return place;

  if (parts.length === 3) {
    // two places, and the country of the first is not known
    if (region.includes('/')) return place;
    // "Austin, TX, 78701": the ZIP code in a part of its own. A two-letter
    // region that is also a country code ("Berlin, DE, 10115") does not say
    // which one it is, so it stays as written.
    if (BARE_ZIP.test(parts[2])) {
      const zipState = stateCode(region);
      return zipState && !canonicalCountryName(region) ? `${city}, ${zipState}` : place;
    }
    const last = parts[2].replace(ZIP, '');
    // A two-letter code that is also a state ("Cook County, IL", "Karnataka,
    // IN") does not say which one it is.
    const country = STATE_CODES.has(last.toLowerCase()) ? '' : canonicalCountryName(last);
    if (!country) return place;
    if (country !== 'United States') return `${city}, ${country}`;
    const state = stateCode(region.replace(ZIP, ''));
    return state ? `${city}, ${state}` : place;
  }

  const last = region.replace(ZIP, '');
  const state = stateCode(last);
  if (state) return `${city}, ${state}`;
  const country = namedCountry(last);
  return country ? `${city}, ${country}` : place;
}

// A board-posting location is a short place string; a string far past this is
// hostile padding. The repeated-marker loops below strip one suffix per pass
// and each pass rescans the whole string, so an input of a few KB of repeated
// " (Remote)" tails costs O(n^2) CPU on a scan worker. The limit is applied to
// each place after the list is split, not to the whole string: some providers
// join every office into one string ("; "), and cutting the whole string would
// drop the last offices of a long but real list.
const MAX_PLACE_LENGTH = 400;

/**
 * @param {unknown} raw Provider location string.
 * @returns {{location: string, workMode: ''|'remote'|'hybrid'|'onsite', metro: string}}
 *   `metro` is the metro of each US place, "; "-joined, '' when none is known.
 */
export function normalizeLocation(raw) {
  if (typeof raw !== 'string') return { location: '', workMode: '', metro: '' };
  const places = [];
  const metros = [];
  let workMode = '';
  let remote = false;
  for (let segment of collapse(raw).split(PLACE_SEPARATOR).flatMap(joinedPlaces)) {
    // Clamp one place before the repeated-marker loops read it.
    if (segment.length > MAX_PLACE_LENGTH) segment = segment.slice(0, MAX_PLACE_LENGTH);
    // Strip every repeated marker ("Hybrid - Hybrid - Austin, TX"), keeping the
    // first for the mode. Remote is left out: "Remote - Austin, TX" does not say
    // the work is in Austin.
    let prefix = null;
    let body = segment;
    const prefixes = [];
    for (let p = body.match(MODE_PREFIX); p; p = body.match(MODE_PREFIX)) {
      prefix ??= p;
      prefixes.push(p);
      body = body.slice(p[0].length);
    }
    // Every marker counts: a leading mode and a trailing one can both be
    // present ("On-site - Austin, TX (Hybrid)"), and hybrid keeps its
    // precedence over on-site.
    const mode = segment.match(MODE_ONLY) ?? prefix ?? body.match(MODE_SUFFIX);
    const trailing = body.match(MODE_SUFFIX);
    // A mode-only body after the prefix ("On-site - Hybrid") is a marker too.
    const bodyMode = body.match(MODE_ONLY);
    // Every repeated marker counts, so "On-site - Hybrid - Austin, TX" and
    // "On-site - Hybrid" resolve the same way.
    const markers = [mode, trailing, bodyMode, ...prefixes];
    if (markers.some(Boolean)) {
      const hybrid = markers.some((m) => m && IS_HYBRID.test(m[1] ?? ''));
      workMode = hybrid ? 'hybrid' : (workMode || 'onsite');
    }
    const unmarked = MODE_ONLY.test(body) ? '' : body.replace(MODE_SUFFIX, '').trim();
    // One marker can hide another: "Madrid (Híbrido) - Remoto" only shows its
    // hybrid marker once the remote suffix is off, so every trailing marker is
    // read off the end until none is left.
    let text = unmarked;
    let remoteHere = false;
    for (;;) {
      const trailingMode = text.match(MODE_SUFFIX);
      if (trailingMode) {
        workMode = IS_HYBRID.test(trailingMode[1] ?? '') ? 'hybrid' : (workMode || 'onsite');
        text = text.replace(MODE_SUFFIX, '').trim();
        continue;
      }
      if (!REMOTE_SUFFIX.test(text)) break;
      remoteHere = true;
      text = text.replace(REMOTE_SUFFIX, '').trim();
    }
    if (remoteHere) remote = true;
    if (!text) continue;
    const place = (remoteHere && canonicalRemote(text)) || canonicalPlace(text);
    if (remoteHere || REMOTE_MODE.test(place)) remote = true;
    if (!places.includes(place)) places.push(place);
    const metro = metroOfPlace(place);
    if (metro && !metros.includes(metro)) metros.push(metro);
  }
  if (!workMode && remote) workMode = 'remote';
  return { location: places.join('; '), workMode, metro: metros.join('; ') };
}

/** Metro of one canonical "City, ST" place ("Round Rock, TX" -> "Austin, TX"), or ''. */
function metroOfPlace(place) {
  const m = place.match(/^(.+), ([A-Z]{2})$/);
  return (m && METRO_BY_CITY.get(cityKey(m[1], m[2]))) || '';
}

// Places that hold many cities, next to the countries and US states.
const WIDE_AREA = /^(?:anywhere|global|international|worldwide|nationwide|europe|european union|eu|emea|apac|asia|africa|latam|latin america|north america|south america|americas|nordics|dach|benelux|middle east|mena|gcc|cee|other|various|tbd|unknown|not specified|n a)$/;
const PLACE_LIST = /\s*(?:[;|\u00b7/&]|(?<!,)\s(?:and|or|und|oder|et|ou|y|o)\s)\s*/iu;
const NON_LATIN_LETTER = /(?!\p{Script=Latin})\p{L}/u;

/** Every spelling of a place name, folded for comparison. */
const spellings = (name) => locationNameVariants(name)
  .map((v) => (NON_LATIN_LETTER.test(v) ? v.normalize('NFKC').toLowerCase().trim() : asciiFold(v).replace(/^saint /, 'st ')))
  .filter(Boolean);

/** Whether `long` holds `short`: as whole words, or anywhere in a script written without spaces. */
const holds = (long, short) => (NON_LATIN_LETTER.test(short) ? long.includes(short) : ` ${long} `.includes(` ${short} `));

/** Whether two names are one place: "Berlin office" and "Berlin", "München" and "Munich". */
const sameName = (a, b) => spellings(a).some((x) => spellings(b).some((y) => holds(x, y) || holds(y, x)));

/**
 * The places of a location, each as its comma-separated parts with the city
 * first. Null when any of them names no city: "Remote", "Germany" and "3
 * Locations" can all include the city another posting names.
 * @param {unknown} raw
 * @returns {string[][]|null}
 */
function cityPlaces(raw) {
  const places = normalizeLocation(raw).location.split(PLACE_LIST).filter(Boolean)
    .map((place) => place.split(',').map((part) => part.trim()).filter(Boolean));
  if (places.length === 0) return null;
  // "New York, NY" names a city, "New York" alone may be the state.
  const namesNoCity = ([city, ...region]) => !city || !/\p{L}/u.test(city) || MULTIPLE.test(city) || REMOTE.test(city)
    || (region.length === 0 && Boolean(stateCode(city))) || Boolean(canonicalCountryName(city)) || WIDE_AREA.test(asciiFold(city));
  return places.some(namesNoCity) ? null : places;
}

/**
 * Whether two locations name different cities, so the postings that state them
 * are two openings. False means "not shown", not "the same city": a missing
 * location, a country, a remote role, a city both of them list, two spellings
 * of one name and two US cities of one metro area all return false.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function namesDifferentCities(a, b) {
  const [left, right] = [cityPlaces(a), cityPlaces(b)];
  if (!left || !right) return false;
  const metros = new Set(normalizeLocation(a).metro.split('; ').filter(Boolean));
  if (normalizeLocation(b).metro.split('; ').some((metro) => metros.has(metro))) return false;
  return !left.some((x) => right.some((y) => y.some((part) => sameName(x[0], part)) || x.some((part) => sameName(y[0], part))));
}

/**
 * The location a tracker row states: its Location cell, else the `Location:`
 * label merge-tracker.mjs writes to Notes on a tracker without that column.
 * @param {{location?: string, notes?: string}} row
 * @returns {string} '' when the row states none.
 */
export function trackerRowLocation(row) {
  const cell = String(row.location ?? '').trim();
  if (/[\p{L}\p{N}]/u.test(cell)) return cell;
  return /(?:^|[;.]\s*)Location:\s*([^;]+)/i.exec(String(row.notes ?? ''))?.[1].trim() ?? '';
}
