/**
 * pay-bands.mjs — per-location pay bands in a posting's pay text.
 *
 * Many US postings list one range per city, state or zone ("Springfield, IL:
 * $150,000 - $170,000; New York, NY: $180,000 - $205,000"). parseAmount()
 * reads that text as nothing, and the lowest minimum to the highest maximum
 * is no location's pay. The band used is the one for the candidate's own
 * location:
 *
 *   same city -> same state -> an "all other" / national / remote tier.
 *
 * No match returns null: the caller reports the bands instead of guessing.
 * Text with fewer than two bands, or bands with no location label (per-level
 * bands), is not touched. Deterministic. US cities and states only; metro
 * matching needs a metro table and is out of scope.
 */

import { canonicalCountryName } from '../providers/_country.mjs';
import { compensationPeriod, parseAmount } from '../providers/_salary-text.mjs';
import { stateCode, USPS_STATES } from './location-normalize.mjs';

const AMOUNT_SRC = String.raw`(?:(?:USD|CAD|AUD|EUR|GBP)\s?)?[$€£]?\s?\d[\d,]*(?:\.\d+)?(?:\s?[kK]|M(?![A-Za-z]))?`;
const CURRENCY_CODE_RE = /\b(?:USD|CAD|AUD|EUR|GBP)\s?(?=[$€£\d])/g;
const RANGE_RE = new RegExp(String.raw`${AMOUNT_SRC}\s*(?:-|to)\s*${AMOUNT_SRC}`, 'g');
const MONEY_START_RE = /\$|€|£|\d|\b(?:USD|CAD|AUD|EUR|GBP)\b/;
const OTHER_RE = /\ball other\b|\ball (?:u\.?s\.?\s*)?(?:locations|states)\b|\bother (?:u\.?s\.?\s*)?(?:locations?|states|metros|markets|areas|cities|regions)\b|\bothers\b|\brest of\b|\bnational(?:ly|wide)?\b|\bremote\b|\banywhere\b/i;
// "Remote (California)" and "Rest of California" are limited to the place they name;
// "Springfield, IL and others" and "Springfield, IL and rest of US" are not.
const LIMITED_RE = new RegExp(String.raw`\bremote\b|\banywhere\b|\brest of (?:${[...USPS_STATES.flat(), 'district of columbia', 'dc'].join('|')})\b`, 'gi');
const EXCEPT_RE = /\b(?:except(?:ing)?(?: for)?|exclud(?:ing|es)|outside(?: of)?|other than|not including)\b/i;
const ZONE_RE = /\b(?:(?:geo(?:graphic)?|location|pay|market)\s+)?(?:zone|tier)\s*[A-Z0-9]{1,3}\b/i;
const NOISE_RE = /\b(?:northern|southern|eastern|western|upstate|downstate|residents?|based|located|only|candidates?|hired|usa|u\.s\.a?\.?|base|pay|salary|compensation|range|in [A-Z]{3} per (?:year|hour) is|per (?:year|hour)|greater)\b/gi;
// "Northern California" is part of a state: nothing says which part a home is in.
const REGION_RE = /\b(?:northern|southern|eastern|western|upstate|downstate)\b/i;
const US_RE = /\b(?:U\.?S\.?A?\b|United States)/i;
// Upper-case IN and OR are Indiana and Oregon.
const WORD_RE = /\b(?:[Ff]or|[Ii]n|[Ii]s|[Tt]he)\b/g;
// Cities that share a name with a state.
const CITY_LIKE_STATE = { 'new york': 'NY', washington: 'DC' };

const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim();

// In a posting's label, "me" and "ok" are words: only a capital code names a state there.
const labelState = (s) => (/^(?:[a-z]{2}|d\.c\.?)$/i.test(s) && s !== s.toUpperCase() ? '' : stateCode(s));

/** One place fragment -> {city?, state}, or null when it is not a US city or state. */
function placeOf(fragment, readState = stateCode) {
  const code = readState(fragment.trim());
  if (code) return { state: code };
  const cityState = /^(.+?),\s*(.+)$/.exec(fragment);
  if (cityState) {
    const st = readState(cityState[2].trim());
    if (st && /[A-Za-z]/.test(cityState[1])) return { city: cityState[1].trim(), state: st };
  }
  return null;
}

/** US places named in a label: "Richmond, VA and Springfield, IL", "CA, WA, NY", "Illinois residents". */
function placesIn(label) {
  // Mark part-of-a-state words so NOISE_RE cannot drop them before the split.
  const parts = label.replace(/\bD\.\s?C\.?/g, 'DC').replace(new RegExp(REGION_RE.source, 'gi'), '\x01').replace(NOISE_RE, ' ').replace(WORD_RE, ' ')
    .split(/\s*(;|\/|&|\b(?:[Aa]nd|AND|[Oo]r)\b|,|\(|\))\s*/)
    .map((s) => s.replace(/\s+/g, ' ').trim());
  // "Chicago", "IL" -> "Chicago, IL"; "CA", "WA" stay two states.
  // Odd entries are the separators: only "," or "(" makes "Washington, DC" one place.
  const frags = [];
  let commaOnly = true;
  for (const [i, p] of parts.entries()) {
    // "Washington (DC)" names the city the way "Washington, DC" does.
    if (i % 2) { commaOnly &&= p === ',' || p === '('; continue; }
    if (!p) continue;
    const prev = frags[frags.length - 1];
    // The part-of-a-state mark must not hide a state: "Northern California, Texas" is two places.
    const bare = prev?.replaceAll('\x01', ' ').trim();
    const cityOf = bare && CITY_LIKE_STATE[bare.toLowerCase()];
    if (prev && labelState(p) && ((!labelState(bare) && !placeOf(bare, labelState)) || (commaOnly && cityOf === labelState(p)))) frags[frags.length - 1] = `${prev}, ${p}`;
    else frags.push(p);
    commaOnly = true;
  }
  const out = [];
  for (const f of frags) {
    if (!/[A-Za-z]/.test(f)) continue;
    const place = placeOf(f.replaceAll('\x01', ' ').trim(), labelState);
    if (place) out.push(f.includes('\x01') ? { ...place, [place.city ? 'regionalCity' : 'region']: true } : place);
  }
  return out;
}

/** True when a label with no US place names another country: "Remote Canada". */
function abroad(label) {
  if (US_RE.test(label)) return false;
  return label.replace(OTHER_RE, ' ').replace(NOISE_RE, ' ').replace(WORD_RE, ' ')
    .split(/[()\/,;&:\-]|\b(?:and|or)\b/i)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    // Two letters can be a US state ("CA"); "UK" is not one.
    .some((s) => (s.length > 2 || !labelState(s)) && canonicalCountryName(s) !== '');
}

function classify(label) {
  const text = String(label || '').trim();
  if (!text) return null;
  const zone = ZONE_RE.exec(text)?.[0] ?? null;
  const cut = EXCEPT_RE.exec(text);
  const named = cut ? text.slice(0, cut.index) : text;
  const excluded = cut ? placesIn(text.slice(cut.index + cut[0].length)) : [];
  const places = placesIn(named.replace(ZONE_RE, ' ').replace(OTHER_RE, ' '));
  const other = OTHER_RE.test(text) || excluded.length > 0;
  const limited = places.length > 0 && !OTHER_RE.test(named.replace(LIMITED_RE, ' '));
  if (!zone && !other && places.length === 0) return null;
  // "Remote Canada" is a tier for Canada, not an open one for a US home.
  return { zone, other: other && !limited && !(places.length === 0 && abroad(text)), places, excluded };
}

function cleanLabel(s) {
  return s.replace(/\s+/g, ' ').replace(/^[\s:;,/|\-–—)]+|[\s:;,/|\-–—(]+$/g, '').trim();
}

// Text before a range, back to the previous band or separator.
function labelBefore(seg) {
  let cut = -1;
  for (const sep of [';', '\n', '|']) cut = Math.max(cut, seg.lastIndexOf(sep));
  // An open "(" ("annually (IL $149,100 ...") starts this label; a closed one is part of it.
  const open = seg.lastIndexOf('(');
  if (open > cut && !seg.includes(')', open)) cut = open;
  for (const m of seg.matchAll(/\.\s+(?=[A-Z])/g)) {
    // "Sr. Mgr" and "U.S. states" are not sentence ends.
    if (!/\b(?:[A-Z][a-z]{0,2}|[A-Z]\.[A-Z])$/.test(seg.slice(0, m.index))) cut = Math.max(cut, m.index);
  }
  let label = cleanLabel(seg.slice(cut + 1));
  label = label.replace(/\b(?:(?:usa?|u\.s\.?)\s+)?(?:base\s+)?(?:pay|salary)\s+range\b/gi, ' ')
    .replace(/\bin [A-Z]{3} per (?:year|hour) is\b/g, ' ');
  const colon = label.lastIndexOf(':');
  if (colon !== -1) label = label.slice(colon + 1);
  label = cleanLabel(label.replace(/\bper (?:year|annum|hour)\b/gi, ' '))
    .replace(/^(?:[Ff]or|[Ii]n)\s+/, '').replace(/\s+(?:is|are)$/i, '');
  const wrapped = /^\(([^()]*)\)$/.exec(label);
  return cleanLabel(wrapped ? wrapped[1] : label);
}

// "(Chicago and others)" right after a range. A parenthesis that runs into an
// amount ("(IL $149,100 - ...") labels that amount, not this range.
function labelAfter(text, end) {
  const m = /^[^\d$€£;()\n]{0,25}?\(/.exec(text.slice(end));
  if (!m) {
    // "$72,700 to $118,100 national; ...": a short bare label up to the band's end.
    const bare = /^([^\d$€£;:()\n.]{1,40})(?=;|\.\s|\.?$)/.exec(text.slice(end));
    return bare ? { label: cleanLabel(bare[1]), consumedTo: end + bare[0].length } : null;
  }
  const start = end + m[0].length;
  const rest = text.slice(start);
  const stop = /[;)]/.exec(rest);
  const money = MONEY_START_RE.exec(rest);
  if (!stop || (money && money.index < stop.index)) return null;
  return { label: cleanLabel(rest.slice(0, stop.index)), consumedTo: start + stop.index + (rest[stop.index] === ')' ? 1 : 0) };
}

/**
 * Every annual pay range in the text with the location label attached to it.
 *
 * @param {string|null|undefined} text advertised_comp or the JD's pay section
 * @returns {{label:string|null, min:number, max:number, places:{city?:string, state:string}[], excluded:{city?:string, state:string}[], zone:string|null, other:boolean}[]}
 */
export function parsePayBands(text) {
  if (!text || typeof text !== 'string') return [];
  // "$150 - $170 (in thousands)": the scale can sit outside the band it applies to.
  // The "(k)" of "401(k)" names the retirement plan.
  if (/\bin (?:[A-Z]{3} )?(?:thousands?(?! oaks\b)|millions?)\b|(?<!\b401\s?(?=\(k\)))\(\s*(?:in\s+)?(?:[A-Z]{3}\s+)?(?:thousands?|k|millions?|mm|mn)(?:\s+[A-Z]{3})?\s*\)/i.test(text)) return [];
  const src = text.replace(/[‒-―−]/g, '-').replace(/[\u00a0\u2000-\u200a\u202f]/g, ' ');
  const bands = [];
  let from = 0;
  for (const m of src.matchAll(RANGE_RE)) {
    const end = m.index + m[0].length;
    // "$170 000" or "$150 000 - ...": the range stops inside a figure grouped with a space.
    if ((/(?:^|[^\d,.])\d{1,3}$/.test(m[0]) && /^ (?!401\s?\(k\)|403\s?\(b\))\d{3}(?!\d)/i.test(src.slice(end)))
      || (/^\d{3}(?!\d)/.test(m[0].trimStart()) && /\d $/.test(src.slice(0, end - m[0].trimStart().length)))) return [];
    const tail = src.slice(end, end + 30).split(/[\d(;]/)[0];
    const period = compensationPeriod(tail);
    const parsed = period && period !== 'annual' ? null : parseAmount(m[0].replace(CURRENCY_CODE_RE, '').replace(/\s+to\s+/i, ' - '));
    if (!parsed || parsed.min === parsed.max) continue;
    const before = labelBefore(src.slice(from, m.index));
    const after = labelAfter(src, end);
    from = after ? after.consumedTo : end;
    const labels = [before, after?.label].filter(Boolean).map((l) => ({ l, c: classify(l) }));
    const parts = labels.filter((p) => p.c);
    // "Remote: $150,000 - $170,000 (Canada)": a bare country limits the band.
    const restricted = labels.some((p) => !p.c && abroad(p.l));
    bands.push({
      label: parts.length === 2 ? `${parts[0].l} (${parts[1].l})` : (parts[0]?.l ?? null),
      min: parsed.min,
      max: parsed.max,
      places: parts.flatMap((p) => p.c.places),
      excluded: parts.flatMap((p) => p.c.excluded),
      zone: parts.find((p) => p.c.zone)?.c.zone ?? null,
      // "Remote" or "Anywhere" beside a named place is limited to that place, not open to all.
      other: !restricted && parts.some((p) => p.c.other && !(/^(?:remote|anywhere)$/i.test(p.l) && parts.some((q) => q.c.places.length))),
    });
  }
  return bands;
}

/** True when the text has two or more bands and at least one names a location, zone, or "other" tier. */
export function locationBanded(bands) {
  return Array.isArray(bands) && bands.length >= 2 && bands.some((b) => b.places.length || b.zone || b.other);
}

/** Candidate location ("Chicago, IL", "Illinois") -> {city?, state}, or null. */
export function homePlace(location) {
  if (!location || typeof location !== 'string') return null;
  // "Washington, PA" is one place, not the two states a posting label could list.
  const one = placeOf(location.trim().replace(/,?\s*\b(?:usa?|u\.s\.a?\.?|united states)$/i, ''));
  return one ?? placesIn(location)[0] ?? null;
}

const sameCity = (p, h) => p.city && h.city && fold(p.city) === fold(h.city) && p.state === h.state;

/**
 * The band for a home location: same city, else a band labelled with the
 * home state alone, else an "all other" / national / remote tier. Null when
 * the text is not location-banded or no band fits.
 *
 * @returns {null|{min:number, max:number, label:string, matchedBy:'city'|'state'|'other'}}
 */
export function pickPayBand(bands, home) {
  // An unknown home matches nothing: an "all other" tier may exclude it.
  if (!locationBanded(bands) || !(home && typeof home === 'object' && home.state)) return null;
  const h = home;
  // "Southern San Diego": nothing says whether the home is in that part.
  if (bands.some((b) => [...b.places, ...b.excluded].some((p) => p.regionalCity && sameCity(p, h)))) return null;
  const excluded = (b) => b.excluded.some((p) => (p.city ? sameCity(p, h) : p.state === h.state));
  const steps = [
    ['city', (b) => b.places.some((p) => sameCity(p, h))],
    // A band whose label could not be read ("San Francisco" with no state) may be
    // the home band, so neither the state band nor the open tier is an answer beside it.
    ...(bands.every((b) => b.label) ? [
      ['state', (b) => b.places.some((p) => !p.city && p.state === h.state)],
      ['other', (b) => b.other && !b.places.length],
      ['other', (b) => b.other],
    ] : []),
  ];
  // A state-only home may or may not be in a city the posting lists or excludes.
  if (!h.city && bands.some((b) => [...b.places, ...b.excluded].some((p) => p.city && p.state === h.state))) return null;
  const open = bands.filter((b) => !excluded(b));
  const regional = bands.some((b) => [...b.places, ...b.excluded].some((p) => p.region && p.state === h.state));
  for (const [matchedBy, test] of steps) {
    if (matchedBy !== 'city' && regional) return null;
    const hits = open.filter(test);
    const hit = hits[0];
    if (hits.some((b) => b.min !== hit.min || b.max !== hit.max)) return null;
    if (hit) return { min: hit.min, max: hit.max, label: hit.label ?? 'all other locations', matchedBy };
  }
  return null;
}
