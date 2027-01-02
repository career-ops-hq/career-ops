// @ts-check

// Shared ISO 3166-1 country-code → English-name lookup for providers whose
// payload carries a country only as a code. location_filter matches on the
// names users write ("United Kingdom", "Germany"), so a bare code never reaches
// it. Names come from Intl.DisplayNames (CLDR via Node's ICU), so a few differ
// from everyday spelling (CZ → "Czechia", TR → "Türkiye") and can shift between
// Node versions — tests should not pin those exact strings.

import { foldNonDecomposingLatin } from '../lib/ascii-fold.mjs';
// location-normalize.mjs imports this module too. Its table is read only
// inside functions (usStateName below), so either module can load first.
import { USPS_STATES } from '../lib/location-normalize.mjs';
import { locationNameVariants } from './_location-names.mjs';

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

/**
 * Resolve a two-letter ISO country code to an English name. Returns '' for
 * anything that isn't a resolvable two-letter code.
 * @param {unknown} code
 */
export function countryName(code) {
  if (typeof code !== 'string' || !/^[A-Za-z]{2}$/.test(code)) return '';
  try {
    const name = regionNames.of(code.toUpperCase());
    return name && name !== code.toUpperCase() ? name : '';
  } catch {
    return '';
  }
}

// ISO 3166-1 alpha-3 → alpha-2. Intl.DisplayNames only accepts alpha-2, and
// some payloads (Gem's `isoCountry`: "USA", "GBR") carry alpha-3. Generated
// from the ISO 3166-1 list (249 assigned codes).
/** @type {Readonly<Record<string, string>>} */
const ALPHA3_TO_ALPHA2 = Object.freeze({
  ABW: 'AW', AFG: 'AF', AGO: 'AO', AIA: 'AI', ALA: 'AX', ALB: 'AL', AND: 'AD', ARE: 'AE',
  ARG: 'AR', ARM: 'AM', ASM: 'AS', ATA: 'AQ', ATF: 'TF', ATG: 'AG', AUS: 'AU', AUT: 'AT',
  AZE: 'AZ', BDI: 'BI', BEL: 'BE', BEN: 'BJ', BES: 'BQ', BFA: 'BF', BGD: 'BD', BGR: 'BG',
  BHR: 'BH', BHS: 'BS', BIH: 'BA', BLM: 'BL', BLR: 'BY', BLZ: 'BZ', BMU: 'BM', BOL: 'BO',
  BRA: 'BR', BRB: 'BB', BRN: 'BN', BTN: 'BT', BVT: 'BV', BWA: 'BW', CAF: 'CF', CAN: 'CA',
  CCK: 'CC', CHE: 'CH', CHL: 'CL', CHN: 'CN', CIV: 'CI', CMR: 'CM', COD: 'CD', COG: 'CG',
  COK: 'CK', COL: 'CO', COM: 'KM', CPV: 'CV', CRI: 'CR', CUB: 'CU', CUW: 'CW', CXR: 'CX',
  CYM: 'KY', CYP: 'CY', CZE: 'CZ', DEU: 'DE', DJI: 'DJ', DMA: 'DM', DNK: 'DK', DOM: 'DO',
  DZA: 'DZ', ECU: 'EC', EGY: 'EG', ERI: 'ER', ESH: 'EH', ESP: 'ES', EST: 'EE', ETH: 'ET',
  FIN: 'FI', FJI: 'FJ', FLK: 'FK', FRA: 'FR', FRO: 'FO', FSM: 'FM', GAB: 'GA', GBR: 'GB',
  GEO: 'GE', GGY: 'GG', GHA: 'GH', GIB: 'GI', GIN: 'GN', GLP: 'GP', GMB: 'GM', GNB: 'GW',
  GNQ: 'GQ', GRC: 'GR', GRD: 'GD', GRL: 'GL', GTM: 'GT', GUF: 'GF', GUM: 'GU', GUY: 'GY',
  HKG: 'HK', HMD: 'HM', HND: 'HN', HRV: 'HR', HTI: 'HT', HUN: 'HU', IDN: 'ID', IMN: 'IM',
  IND: 'IN', IOT: 'IO', IRL: 'IE', IRN: 'IR', IRQ: 'IQ', ISL: 'IS', ISR: 'IL', ITA: 'IT',
  JAM: 'JM', JEY: 'JE', JOR: 'JO', JPN: 'JP', KAZ: 'KZ', KEN: 'KE', KGZ: 'KG', KHM: 'KH',
  KIR: 'KI', KNA: 'KN', KOR: 'KR', KWT: 'KW', LAO: 'LA', LBN: 'LB', LBR: 'LR', LBY: 'LY',
  LCA: 'LC', LIE: 'LI', LKA: 'LK', LSO: 'LS', LTU: 'LT', LUX: 'LU', LVA: 'LV', MAC: 'MO',
  MAF: 'MF', MAR: 'MA', MCO: 'MC', MDA: 'MD', MDG: 'MG', MDV: 'MV', MEX: 'MX', MHL: 'MH',
  MKD: 'MK', MLI: 'ML', MLT: 'MT', MMR: 'MM', MNE: 'ME', MNG: 'MN', MNP: 'MP', MOZ: 'MZ',
  MRT: 'MR', MSR: 'MS', MTQ: 'MQ', MUS: 'MU', MWI: 'MW', MYS: 'MY', MYT: 'YT', NAM: 'NA',
  NCL: 'NC', NER: 'NE', NFK: 'NF', NGA: 'NG', NIC: 'NI', NIU: 'NU', NLD: 'NL', NOR: 'NO',
  NPL: 'NP', NRU: 'NR', NZL: 'NZ', OMN: 'OM', PAK: 'PK', PAN: 'PA', PCN: 'PN', PER: 'PE',
  PHL: 'PH', PLW: 'PW', PNG: 'PG', POL: 'PL', PRI: 'PR', PRK: 'KP', PRT: 'PT', PRY: 'PY',
  PSE: 'PS', PYF: 'PF', QAT: 'QA', REU: 'RE', ROU: 'RO', RUS: 'RU', RWA: 'RW', SAU: 'SA',
  SDN: 'SD', SEN: 'SN', SGP: 'SG', SGS: 'GS', SHN: 'SH', SJM: 'SJ', SLB: 'SB', SLE: 'SL',
  SLV: 'SV', SMR: 'SM', SOM: 'SO', SPM: 'PM', SRB: 'RS', SSD: 'SS', STP: 'ST', SUR: 'SR',
  SVK: 'SK', SVN: 'SI', SWE: 'SE', SWZ: 'SZ', SXM: 'SX', SYC: 'SC', SYR: 'SY', TCA: 'TC',
  TCD: 'TD', TGO: 'TG', THA: 'TH', TJK: 'TJ', TKL: 'TK', TKM: 'TM', TLS: 'TL', TON: 'TO',
  TTO: 'TT', TUN: 'TN', TUR: 'TR', TUV: 'TV', TWN: 'TW', TZA: 'TZ', UGA: 'UG', UKR: 'UA',
  UMI: 'UM', URY: 'UY', USA: 'US', UZB: 'UZ', VAT: 'VA', VCT: 'VC', VEN: 'VE', VGB: 'VG',
  VIR: 'VI', VNM: 'VN', VUT: 'VU', WLF: 'WF', WSM: 'WS', YEM: 'YE', ZAF: 'ZA', ZMB: 'ZM',
  ZWE: 'ZW',
});

/**
 * Resolve a two- or three-letter ISO 3166-1 country code to an English name.
 * Returns '' for anything else, including an unassigned code.
 * @param {unknown} code
 */
export function countryNameFromIso(code) {
  if (typeof code !== 'string') return '';
  const c = code.trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(c)) return Object.hasOwn(ALPHA3_TO_ALPHA2, c) ? countryName(ALPHA3_TO_ALPHA2[c]) : '';
  return countryName(c);
}

// A three-letter country code that ends a place: "Ottawa, ON, CAN", "Remote (Pune, IND)".
const TRAILING_ALPHA3 = /,\s*([A-Z]{3})(?=\s*(?:$|[;·|()]|\s[/–—-]\s))/gu;
// "USA" is what users write in their own lists, and "Georgia" reads as the US state.
const ALPHA3_SKIPPED = new Set(['USA', 'GEO']);

/**
 * Two-letter codes of the countries that a three-letter code ending a place stands
 * for: "Ottawa, ON, CAN" gives CA. ADP and some Workday boards print the code, and a
 * location_filter names the country. Only an uppercase, assigned code after a comma
 * counts. Codes, not names: "Hong Kong SAR China" would also match "China".
 * @param {unknown} location
 * @returns {string[]}
 */
export function trailingCountryCodes(location) {
  if (typeof location !== 'string') return [];
  return [...location.matchAll(TRAILING_ALPHA3)].map(([, code]) => code)
    .filter(code => !ALPHA3_SKIPPED.has(code) && Object.hasOwn(ALPHA3_TO_ALPHA2, code))
    .map(code => ALPHA3_TO_ALPHA2[code]);
}

/**
 * ISO codes of the countries whose English name ends a place, for a provider that
 * writes "City, Region, Country" and joins places with "; ": "Berlin, BE, Germany" gives DE.
 * @param {unknown} location
 * @returns {string[]}
 */
export function countryCodesOfPlaces(location) {
  if (typeof location !== 'string') return [];
  const names = location.split(';').map(place => fold(place.split(',').at(-1)));
  return [...new Set(names.flatMap(name => COUNTRY_NAMES.filter(c => c.name === name && isAssignedCountryCode(c.code)).map(c => c.code)))];
}

/** Opt-in conditional workplace geography. Missing evidence stays out of Inbox.
 * This is a deterministic admission gate, not a claim that employment/visa or
 * working-hours eligibility has been verified. Country restrictions in provider
 * metadata and explicit eligibility clauses narrow broad remote-region labels.
 */

const fold = (v) => typeof v === 'string' ? foldNonDecomposingLatin(v.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()).replace(/[–—−]/g, '-').replace(/\s+/g, ' ').trim() : '';
const list = (v) => Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.trim()).map(fold) : [];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (s) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(s)}(?![\\p{L}\\p{N}])`, 'u');
// The same whole-word match, compiled the first time a text contains the word.
// Building a \p{L} pattern takes about 0.4 ms, and the tables below hold several
// hundred names, most of which never occur in the text a process reads.
const wordMatcher = (s) => {
  let re;
  return { test: (text) => text.includes(s) && (re ??= word(s)).test(text) };
};
const has = (text, values) => values.some(v => text.includes(v) && word(v).test(text));

/**
 * Case-insensitive whole-word match for raw board text. Providers pass titles
 * and location strings as the board writes them, so the fold-to-lowercase that
 * `has` relies on does not apply.
 * @param {string} text
 * @param {string} needle
 * @returns {boolean}
 */
export function hasWholeWord(text, needle) {
  return new RegExp(word(needle).source, 'iu').test(text);
}
const COUNTRY_NAMES = [];
for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
  const code = String.fromCharCode(a, b), name = countryName(code);
  if (name && name !== 'Unknown Region' && !['EU', 'EZ', 'UN'].includes(code)) COUNTRY_NAMES.push({ code, name: fold(name), match: wordMatcher(fold(name)) });
}
const COUNTRY_ALIASES = [
  ['US', 'usa'], ['US', 'u.s.'], ['US', 'u.s.a.'], ['US', 'united states of america'],
  ['GB', 'uk'], ['GB', 'u.k.'], ['GB', 'great britain'], ['GB', 'england'],
  ['ES', 'espana'], ['ES', 'esp'],
  // CLDR's long or local names ("Türkiye", "Czechia", "Côte d’Ivoire",
  // "Hong Kong SAR China") miss the everyday English spelling that boards
  // write, so "Remote - Turkey" would name no country at all.
  ['TR', 'turkey'], ['CZ', 'czech republic'], ['CI', 'ivory coast'], ['AE', 'uae'], ['HK', 'hong kong'], ['MO', 'macau'], ['MO', 'macao'], ['PS', 'palestine'], ['MM', 'myanmar'], ['MM', 'burma'],
  // The country as a board in that language prints it ("Deutschland",
  // "Allemagne", "España"), accent-folded like every name here. Words that
  // double as everyday words or US places are left out. Names of several
  // words are separated by "|".
  ...Object.entries({
    DE: 'deutschland|allemagne|alemania|germania|duitsland|tyskland|niemcy|alemanha',
    AT: 'osterreich|autriche|oostenrijk|osterrike|ausztria',
    CH: 'schweiz|suisse|suiza|svizzera|zwitserland|szwajcaria|suica',
    ES: 'spanien|espagne|spagna|espanha|spanje|hiszpania',
    FR: 'frankreich|francia|frankrijk|frankrike|francja|franca',
    IT: 'italien|italia|italie|wlochy|włochy',
    NL: 'niederlande|paises bajos|pays bas|pays-bas|paesi bassi|nederland|nederlanderna|holandia|paises baixos',
    BE: 'belgien|belgica|belgique|belgio|belgie|belgia',
    SE: 'schweden|suecia|suede|svezia|zweden|sverige|szwecja',
    PL: 'polen|polonia|pologne|polska',
    PT: 'portogallo|portugalia',
    DK: 'danemark|dinamarca|danimarca|denemarken|danmark|dania',
    NO: 'norwegen|noruega|norvege|norvegia|noorwegen|norge|norwegia',
    FI: 'finnland|finlandia|finlande|suomi',
    IE: 'irland|irlanda|irlande|ierland|irlandia',
    CZ: 'tschechien|republica checa|republique tcheque|repubblica ceca|tsjechie|tjeckien|czechy|cesko',
    GB: 'reino unido|royaume uni|royaume-uni|regno unito|verenigd koninkrijk|storbritannien|wielka brytania|vereinigtes konigreich',
    GR: 'griechenland|grecia|grece|griekenland|grekland|grecja',
    HU: 'ungarn|hungria|hongrie|ungheria|hongarije|ungern|wegry|magyarorszag',
    RO: 'rumanien|rumania|roumanie|romenia|roemenie|rumunia',
    BR: 'brasilien|brasil|bresil|brasile|brazilie|brazylia',
  }).flatMap(([code, names]) => names.split('|').map((name) => [code, name])),
].map(([code, name]) => ({ code, name, match: wordMatcher(name) }));
// A few alias spellings are everyday words in another language: "franca" is
// Portugal's spelling of France, but "lingua franca" is English prose that
// names no country. They still resolve a country label of their own (a config
// value, an ISO token, a location string), never a mention in a description.
const PROSE_AMBIGUOUS_ALIASES = new Set(['franca']);
const PROSE_PLACES = [...COUNTRY_NAMES, ...COUNTRY_ALIASES.filter(c => !PROSE_AMBIGUOUS_ALIASES.has(c.name))];
const PROSE_WORD_CODES = new Set(['in', 'as', 'at', 'be', 'is', 'it', 'no', 'so', 'to', 'do', 'me', 'my', 'am']);
// A USPS code in "City, ST", before a US country token, or before a
// trailing "(Hybrid)", is a state. The skip stays inside that place.
// "Remote Europe - DE | Wilmington, DE" still sees Germany.
// "Remote Europe, DE" is that same region label, not a US city.
// "City, Region, CC", "Remote - DE", and a bare code stay ISO countries.
const USPS_STATE_CODES = new Set(['al', 'ak', 'az', 'ar', 'ca', 'co', 'ct', 'de', 'fl', 'ga', 'hi', 'id', 'il', 'in', 'ia', 'ks', 'ky', 'la', 'me', 'md', 'ma', 'mi', 'mn', 'ms', 'mo', 'mt', 'ne', 'nv', 'nh', 'nj', 'nm', 'ny', 'nc', 'nd', 'oh', 'ok', 'or', 'pa', 'ri', 'sc', 'sd', 'tn', 'tx', 'ut', 'vt', 'va', 'wa', 'wv', 'wi', 'wy']);
const US_COUNTRY_PLACE_TOKENS = new Set(['us', 'usa', 'u.s.', 'u.s.a.', 'united states', 'united states of america']);
const WORKPLACE_PLACE_WORDS = new Set(['remote', 'hybrid', 'onsite', 'on', 'site', 'in', 'office', 'based', 'work', 'from', 'home', 'anywhere', 'global', 'worldwide']);
const cityWords = (head) => head.replace(/[-–—:|/]+/g, ' ').split(/\s+/).filter(word => word && !WORKPLACE_PLACE_WORDS.has(word));
const regionLabel = (head) => /^(?:eu|europe|asia|africa|emea|apac|latam|(?:north|south|latin) america)$/.test(cityWords(head).join(' '));
// Places in one location string. Besides ";", "·" and "|", a slash or dash
// with a space on each side separates places: "San Francisco, CA / Seattle, WA"
// and "Remote - Austin, TX - Denver, CO" are each several "City, ST" places, so
// their state codes are not read as Canada or Colombia. A dash or slash with no
// spaces stays inside one place ("Winston-Salem, NC", "Dallas/Fort Worth, TX").
// A piece that is only a country names the country of the place before it, so
// it stays attached with its separator: "Berlin - Germany", "Berlin / Germany"
// and "Remote - DE" each remain one place, read exactly as before. A trailing
// parenthesized note does not change that: "Berlin - Germany (Hybrid)".
const SPACED_PLACE_SEPARATOR = /(\s[/\u2013\u2014-]\s)/;
const countryOnlyPiece = (piece) => {
  const text = fold(piece).replace(/(\S)\s*\([^()]*\)\s*$/, '$1').replace(/^\(|\)$/g, '').trim();
  if (!text) return false;
  if (US_COUNTRY_PLACE_TOKENS.has(text)) return true;
  if ([...COUNTRY_NAMES, ...COUNTRY_ALIASES].some(country => country.name === text)) return true;
  return /^[a-z]{2,3}$/.test(text) && Boolean(fold(countryNameFromIso(text)));
};
const splitPlaces = (text) => {
  const places = [];
  for (const chunk of text.split(/[;·|]/)) {
    const parts = chunk.split(SPACED_PLACE_SEPARATOR);
    let current = parts[0];
    for (let i = 1; i < parts.length; i += 2) {
      if (countryOnlyPiece(parts[i + 1])) current += parts[i] + parts[i + 1];
      else {
        places.push(current);
        current = parts[i + 1];
      }
    }
    places.push(current);
  }
  return places;
};
const trailingUspsCode = (head) => {
  const match = /(?:^|[^\p{L}\p{M}\p{N}])([a-z]{2})$/u.exec(head);
  return match && USPS_STATE_CODES.has(match[1]) ? match[1] : '';
};
const uspsStateCodesBeatingIso = (text) => {
  const ignore = new Set();
  for (const raw of splitPlaces(text)) {
    const place = raw.trim();
    if (!place) continue;
    const parts = place.split(',').map(part => part.trim()).filter(Boolean);
    const last = parts.at(-1) || '';
    if (parts.length >= 2 && US_COUNTRY_PLACE_TOKENS.has(last)) {
      const code = trailingUspsCode(parts.at(-2));
      if (code) ignore.add(code);
      continue;
    }
    if (parts.length >= 3 && /^[a-z]{2}$/.test(last)) {
      if (USPS_STATE_CODES.has(last) && parts.at(-2) === last) ignore.add(last);
      continue;
    }
    if (parts.length === 2 && USPS_STATE_CODES.has(last)) {
      const headCode = trailingUspsCode(parts[0]);
      if (headCode && headCode === parts[0]) {
        ignore.add(headCode);
        ignore.add(last);
      } else if (cityWords(parts[0]).length && !regionLabel(parts[0])) ignore.add(last);
      continue;
    }
    if (parts.length === 1 && !/-\s*[a-z]{2,3}$/.test(place)) {
      const code = trailingUspsCode(place);
      const head = place.slice(0, place.length - code.length);
      if (code && code !== place && cityWords(head).length && !regionLabel(head)) ignore.add(code);
    }
  }
  return ignore;
};
// Two- and three-letter pieces of a "City, ST" name are the city, not a
// country. "St Louis, MO" is Missouri. "Remote Germany, DE" still names
// Germany through the country word, which the name matcher still records.
// "Home based - Worldwide" is how some Greenhouse boards (Canonical) label
// remote roles; Greenhouse sends no workplaceType to say so. "Office based"
// stays an office marker (OFFICE below).
// Words for the same ideas in German, Spanish, French, Italian, Portuguese,
// Dutch, Swedish and Polish, accent-folded like the text they are tested on.
// "à distance" folds to a phrase that also reads as English prose, so the
// French telework word is the only one listed for French; the folded label is
// read on its own below, where a location string can only be that label.
const REMOTE_LOCAL = 'remoto|trabajo remoto|trabalho remoto|home ?office|telearbeit|teletravail|teletrabajo|teletrabalho|lavoro da remoto|da remoto|thuiswerk|op afstand|distansarbete|hemarbete|pa distans|praca zdalna|zdalnie';
// Partial remote work is hybrid work: "télétravail partiel", "teilweise
// homeoffice" and their equivalents describe a split week, so they take the
// office path and are checked against onsite_locations.
const OFFICE_LOCAL = 'hybride|hibrido|ibrido|hybrydowa|hybrydowo|hybridarbete|teilweise home ?office|teletravail partiel|teletrabajo parcial|teletrabalho parcial|lavoro parziale da remoto|thuiswerk deels|delvis distansarbete|vor ort|presencial|sur site|sur place|presentiel|in sede|in presenza|op locatie|pa plats|stacjonarnie';
const REMOTE_WORDS = `remote|work from (?:home|anywhere)|home[ -]?based|distributed|${REMOTE_LOCAL}`;
const OFFICE_WORDS = `hybrid|on[ -]?site|in[ -]?office|office[ -]?based|${OFFICE_LOCAL}`;
const REMOTE = new RegExp(String.raw`\b(?:${REMOTE_WORDS})\b`);
// "À distance" is how French boards label a remote role. Folded it is "a
// distance", which is also ordinary English prose ("within a distance of"), so
// it is read only where the location string is that label.
const REMOTE_LABEL_FR = /(?:^|[-\u2013\u2014,:(]\s*)a distance(?=\s*(?:$|[-\u2013\u2014,):]))/;
// A work-mode phrase names no place, but its letters can read as a country code:
// "på distans" folds to "pa distans", and "pa" is Panama. The phrase is removed
// before a location string's ISO tokens are read.
const WORK_MODE_PHRASE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${REMOTE_WORDS}|${OFFICE_WORDS})(?![\p{L}\p{N}])`, 'gu');
const stripWorkMode = (text) => text.replace(WORK_MODE_PHRASE, ' ').replace(/\s+/g, ' ').trim();
// Mirror scan.mjs's titleSignalsRemote marker: "Remote Sensing" describes a
// discipline, not a work arrangement. The policy must not convert an office
// job outside onsite_locations into an eligible country-wide remote role.
export const REMOTE_TITLE = new RegExp(String.raw`(?<![a-z])(?:remote|${REMOTE_LOCAL})(?=$|\s*[^a-z\s]|\s+in\b)`);
export const NOT_REMOTE = new RegExp(String.raw`\b(?:non|not|no|nao|sem|nicht|kein|keine|ohne|sin|sans|senza|niet|geen|zonder|inte|utan|nie|bez)[^a-z]*(?:remote|${REMOTE_LOCAL})\b`);
const OFFICE = new RegExp(String.raw`\b(?:${OFFICE_WORDS})\b`);

const cityHeadIsoTokens = (segment) => {
  const place = segment.replace(/\s*\(hybrid\)\s*$/, '').trim();
  const parts = place.split(',').map(part => part.trim()).filter(Boolean);
  const last = parts.at(-1) || '';
  if (parts.length !== 2 || !USPS_STATE_CODES.has(last)) return new Set();
  if (!cityWords(parts[0]).length || regionLabel(parts[0])) return new Set();
  const headCode = trailingUspsCode(parts[0]);
  if (headCode && headCode === parts[0]) return new Set();
  const tokens = new Set();
  for (const token of parts[0].split(/[,;/|()\s-]+/)) {
    if (/^[a-z]{2,3}$/.test(token)) tokens.add(token);
  }
  return tokens;
};
const countries = (text, codes = false, prose = false) => {
  const found = new Set((prose ? PROSE_PLACES : [...COUNTRY_NAMES, ...COUNTRY_ALIASES]).filter(c => c.match.test(text)).map(c => c.code));
  if (codes) {
    for (const raw of splitPlaces(text)) {
      const segment = raw.trim();
      if (!segment) continue;
      const stateCodes = uspsStateCodesBeatingIso(withoutTrailingHybrid(segment));
      const cityTokens = cityHeadIsoTokens(segment);
      // A work-mode word is not a place name, so it cannot name a country.
      for (const token of stripWorkMode(segment).split(/[,;/|()\s-]+/)) {
        if (stateCodes.has(token) || cityTokens.has(token)) continue;
        if (/^[a-z]{2,3}$/.test(token) && !PROSE_WORD_CODES.has(token)) {
          const name = fold(countryNameFromIso(token));
          const c = COUNTRY_NAMES.find(c => c.name === name);
          if (c) found.add(c.code);
        }
      }
    }
  }
  return found;
};
const withoutTrailingHybrid = (segment) => segment.replace(/\s*\(hybrid\)\s*$/, '');
const isoCountryCode = (token) => {
  const name = fold(countryNameFromIso(token));
  return COUNTRY_NAMES.find(country => country.name === name)?.code || '';
};
const placeSegments = (text) => splitPlaces(text).map(part => part.trim()).filter(Boolean);
const recognizedStateCodes = (text) => {
  const found = new Set();
  for (const segment of placeSegments(text)) {
    for (const code of uspsStateCodesBeatingIso(withoutTrailingHybrid(segment))) found.add(code);
  }
  return found;
};
// A state code is a US place when the policy's country does not use those
// letters. France rejects "Paris, ID". Germany still accepts "Bremen, DE".
// Each place is judged on its own. Austin, TX does not erase Bremen, DE.
const stateOutsideAllowedCountries = (text, allowed, found) => {
  if (allowed.has('US')) return false;
  if ([...found].some(code => allowed.has(code))) return false;
  let sawOutside = false;
  for (const segment of placeSegments(text)) {
    const codes = [...recognizedStateCodes(segment)];
    if (!codes.length) continue;
    const named = countries(segment, true);
    if ([...named].some(code => allowed.has(code))) return false;
    if (codes.some(code => allowed.has(isoCountryCode(code)))) return false;
    sawOutside = true;
  }
  return sawOutside;
};
const stateMatchesAllowedCountry = (text, allowed) => {
  const codes = [...recognizedStateCodes(text)];
  if (!codes.length) return false;
  if (allowed.has('US')) return true;
  return codes.some(code => {
    const iso = isoCountryCode(code);
    return Boolean(iso && allowed.has(iso));
  });
};
// A listed state can answer a remote country check only for its own place.
// A US policy still counts a bare state, but not when that same place names
// another country. "Remote Germany, DE" stays Germany. "Remote, SC, US" stays
// the United States, not Seychelles.
const stateAlternativeForRemote = (text, allowed) => {
  if (!recognizedStateCodes(text).size) return false;
  return placeSegments(text).some(segment => {
    const codes = [...recognizedStateCodes(segment)];
    if (!codes.length) return false;
    const named = countries(segment, true);
    if (named.size && ![...named].some(code => allowed.has(code))) return false;
    if (allowed.has('US')) return true;
    return codes.some(code => {
      const iso = isoCountryCode(code);
      return Boolean(iso && allowed.has(iso));
    });
  });
};
// A full US state name, read lazily (see the import). Georgia is left out: it
// is also a country, and "Tbilisi, Georgia" has the same shape as a US place.
let usStateNames;
const usStateName = (name) => (usStateNames ??= new Set(USPS_STATES.map(([state]) => state).filter(state => state !== 'georgia'))).has(name);
// A US town can share a country's name: "Lebanon, PA", "Peru, IN", "Jersey
// City, New Jersey". In a "Town, ST" or "Town, State" place the state after the
// comma puts it in the US, so the country word is the town's, not a country
// (#8986). "Germany, DE" stays Germany: there DE is Germany's own code.
//
// A full state name is read first: its own words can name a country ("New
// Jersey", "New Mexico"), so "Newark, New Jersey" and "Lebanon, New Jersey"
// are US places even though Jersey is not in the town.
const usTownPlace = (segment, found) => {
  const parts = withoutTrailingHybrid(segment).split(',').map(part => part.trim()).filter(Boolean);
  if (parts.length !== 2 || !found.size) return false;
  const [town, state] = parts;
  if (usStateName(state)) return true;
  if (![...found].every(code => countries(town).has(code))) return false;
  if (!recognizedStateCodes(segment).has(state)) return false;
  return !found.has(isoCountryCode(state));
};
// A listed town's own short words are not countries: "de" in "palma de mallorca"
// is not Germany. #6871 fixed the same misreading for US state codes. So a short
// word before the next word of a listed name becomes "x": no code, but still a
// town word, so "LA Office, CA" stays in California.
// An allowed country's code is kept, or "Stuttgart, DE-BW" would be left with
// BW, Botswana. The longest name goes first, so a shorter one inside it does
// not break it up.
// Limits: onsite roles and names as listed only. A code that ends the entry, or
// stands before a comma or postcode, still counts. A foreign code before another
// word of the entry does not ("DE Berlin" for Spain). Once "la" is no country,
// "La Crosse, AK 12345" passes for Germany, as "Springfield, AK 12345" does.
const withoutTownCodes = (place, towns, allowed) => towns.filter(town => place.includes(town)).sort((a, b) => b.length - a.length).reduce((text, town) => (
  text.replace(new RegExp(word(town), 'gu'), name => name.replace(/(?<![\p{L}\p{N}])[a-z]{2,3}(?=[ -]\p{L})/gu, part => {
    const code = isoCountryCode(part);
    return code && !allowed.has(code) ? 'x' : part;
  }))
), place);
const segmentOnsiteAllowed = (segment, onsite, allowed) => {
  if (!has(segment, onsite)) return false;
  let found = countries(segment, true);
  const onlyElsewhere = () => found.size > 0 && ![...found].some(code => allowed.has(code));
  // Asked about the place as written: "La Crosse, Wisconsin" is in the US.
  if (usTownPlace(segment, found)) found = new Set(['US']);
  else if (onlyElsewhere()) {
    // Read the countries again only when a short word was replaced.
    const place = withoutTownCodes(segment, onsite, allowed);
    if (place === segment) return false;
    found = countries(place, true);
  }
  if (onlyElsewhere()) return false;
  return !stateOutsideAllowedCountries(segment, allowed, found);
};
// Config country lists and structured applicant-country fields have an exact
// country token, unlike prose where "in", "it" or "no" are ordinary words.
// Resolve those tokens before applying the prose ambiguity guard.
const countryValue = value => fold(countryNameFromIso(value)) || value;

// CLDR also names subdivisions, aggregates and pseudo-regions. Limit this
// classifier to the existing assigned ISO countries/territories plus Kosovo
// (XK), without changing the workplace policy's shared country vocabulary.
const COUNTRY_KEYWORD_CODES = new Set([...Object.values(ALPHA3_TO_ALPHA2), 'XK']);

/** An assigned ISO 3166-1 alpha-2 code (or Kosovo, XK): not an aggregate such as EU or UN.
 * @param {string} code
 */
export function isAssignedCountryCode(code) {
  return COUNTRY_KEYWORD_CODES.has(code);
}

/** Exact country name, alias or ISO token in a config list, not a city or region.
 * @param {unknown} value
 */
export function isCountryKeyword(value) {
  const name = countryValue(fold(value));
  return COUNTRY_NAMES.some(country => COUNTRY_KEYWORD_CODES.has(country.code) && country.name === name)
    || COUNTRY_ALIASES.some(country => country.name === name);
}

/** Display name of an exact country name, alias or ISO code ("USA" -> "United States"), or ''.
 * @param {unknown} value
 */
export function canonicalCountryName(value) {
  if (!isCountryKeyword(value)) return '';
  const name = countryValue(fold(value));
  const found = [...COUNTRY_NAMES, ...COUNTRY_ALIASES].find(country => country.name === name);
  return found ? countryName(found.code) : '';
}

// A generic "Remote" allow token says nothing about where a role is. These
// read free location text against the home countries a config names, so
// "Remote (Hong Kong)" does not pass a US list. CLDR's long names ("Hong Kong
// SAR China") miss the everyday spelling, so a few aliases and well-known
// cities are listed. Cities that are also US place names (London, Paris,
// Dublin) count only with no US marker in the same string.
const PLACE_ALIASES = [
  ['TW', 'taiwan'], ['KR', 'korea'], ['RU', 'russia'], ['VN', 'vietnam'], ['GB', 'scotland'], ['GB', 'wales'],
  ['CA', 'toronto'], ['CA', 'vancouver'], ['CA', 'montreal'], ['CA', 'ottawa'], ['CA', 'calgary'], ['IN', 'bangalore'], ['IN', 'bengaluru'], ['IN', 'hyderabad'], ['IN', 'mumbai'], ['IN', 'pune'], ['IN', 'delhi'], ['IN', 'gurgaon'], ['IN', 'gurugram'], ['IN', 'chennai'], ['IN', 'noida'], ['IN', 'kolkata'],
  ['JP', 'tokyo'], ['AU', 'sydney'], ['AU', 'melbourne'], ['NL', 'amsterdam'], ['ES', 'madrid'], ['PL', 'warsaw'], ['PL', 'krakow'], ['PH', 'manila'], ['CN', 'shanghai'], ['CN', 'beijing'], ['CN', 'shenzhen'], ['KR', 'seoul'], ['IL', 'tel aviv'], ['MX', 'mexico city'], ['BR', 'sao paulo'], ['AR', 'buenos aires'],
  ['AE', 'dubai'], ['CH', 'zurich'], ['DE', 'munich'], ['SE', 'stockholm'], ['PT', 'lisbon'], ['CZ', 'prague'], ['HU', 'budapest'], ['RO', 'bucharest'], ['MY', 'kuala lumpur'], ['ID', 'jakarta'], ['TH', 'bangkok'],
];
// Cities as a board in the local language prints them, for the same reason.
PLACE_ALIASES.push(
  ...Object.entries({
    DE: 'munchen|koln|nurnberg|hannover|frankfurt am main|dusseldorf',
    AT: 'wien|salzburg|graz|innsbruck',
    CH: 'genf|geneve|zurigo',
    CZ: 'praha|prag|praga',
    PL: 'warszawa|warschau|krakau|wroclaw|gdansk|poznan',
    PT: 'lisboa|lisbonne|lissabon',
    IT: 'milano|mailand|torino|firenze|napoli|bologna',
    DK: 'kobenhavn|kopenhagen',
    BE: 'brussel|bruxelles|brussels|brussel|antwerpen|anvers',
    SE: 'goteborg|gothenburg',
    NL: 'den haag|utrecht|eindhoven',
    ES: 'sevilla',
  }).flatMap(([code, names]) => names.split('|').map((name) => [code, name])),
);
const AMBIGUOUS_CITIES = [['GB', 'london'], ['FR', 'paris'], ['IE', 'dublin'], ['DE', 'berlin'], ['GB', 'manchester'], ['GB', 'birmingham'], ['GB', 'cambridge'], ['AU', 'perth'], ['AU CA', 'victoria'], ['AT', 'vienna'], ['IT', 'rome'], ['RU', 'moscow'], ['PE', 'lima'], ['EG', 'cairo'], ['GR', 'athens']]
  .map(([codes, name]) => ({ codes: codes.split(' '), match: wordMatcher(name) }));
const PLACES = [...COUNTRY_NAMES, ...COUNTRY_ALIASES].map(c => ({ codes: [c.code], match: c.match }))
  .concat(PLACE_ALIASES.map(([code, name]) => ({ codes: [code], match: wordMatcher(name) })));
// A country's well-known cities in every spelling boards print, as a pattern:
// "Muenchen" and "Munchen" are Munich too.
const citySpellings = (code) => [...new Set(PLACE_ALIASES.filter(([c]) => c === code)
  .flatMap(([, name]) => locationNameVariants(name)).map(name => escape(fold(name))))].join('|');
// Per country code, its known cities followed right there by that code: "Pune, IN",
// "pune in". In "Pune or Indianapolis, IN" the IN belongs to Indianapolis.
// Built on first use, like citiesOfCountry below: most processes that import
// this module never read a location.
/** @type {Map<string, RegExp> | undefined} */
let cityBeforeOwnCodeMap;
const cityBeforeOwnCode = () => (cityBeforeOwnCodeMap ??= new Map([...new Set(PLACE_ALIASES.map(([code]) => code))].map((code) => {
  const cities = citySpellings(code);
  const own = `(?:\\s*,\\s*|\\s+)${code.toLowerCase()}(?![\\p{L}\\p{N}])`;
  return [code, new RegExp(`(?<![\\p{L}\\p{N}])(${cities})(?:${own})+`, 'gu')];
})));

/**
 * The location without a two-letter code that is the country of the well-known
 * city right before it. "Pune, IN" names Pune, so IN there is India, not
 * Indiana; "Toronto, CA" is Canada and "München, DE, 80802" is Germany. Only
 * that code goes, so a US state named elsewhere in the text still counts,
 * whatever separates the places: "Pune, IN/Indianapolis, IN" keeps Indiana.
 * Only the curated city list counts, which leaves out names US towns share:
 * "Ontario, CA" and "Malta, MT" keep their state. "Holland, MI" and "Paris, TX"
 * keep it too, because MI and TX are not the city's country.
 * @param {string} location - one or more places, any case
 * @param {string} code - the two-letter code, any case
 * @returns {string} the folded text without those codes, or the input unchanged
 *   when it has none
 */
export function withoutCityCountryCode(location, code) {
  const pairs = cityBeforeOwnCode().get(code.toUpperCase());
  if (!pairs) return location;
  const text = fold(location);
  const rest = text.replace(pairs, '$1');
  return rest === text ? location : rest;
}

/**
 * Two-letter codes of the countries the places in a location end in: a
 * three-letter code ("Ottawa, ON, CAN"), a country slot ("Bengaluru, KA, IN",
 * see countrySlot), a city's country code ("Paris, FR", see cityCountryCode) or
 * a well-known city's own code ("Pune, IN"). A location
 * names a country this way without writing its name, so a location_filter
 * entry that names the country ("India") is read against these. A US state
 * code is no country here: "Dublin, OH", "Indianapolis, IN" and "Austin TX,
 * US" give nothing but the US.
 *
 * A slot that is also a US state code (IN, CA, DE, IL) counts only with more
 * evidence in the same place, because US boards list places with commas too:
 * "Seattle, WA, San Francisco, CA" and "Chicago, Cook County, IL" are no
 * country. The evidence is a region code right before the slot that is no US
 * state's and is one of that country's regions ("Toronto, ON, CA", "München,
 * BY, DE"; SLOT_REGIONS), or a well-known city of that country ("Chennai, TN, IN").
 * @param {unknown} location
 * @returns {string[]}
 */
// Per country code, its well-known cities anywhere in a place: "chennai, tn" for IN.
/** @type {Map<string, RegExp> | undefined} */
let citiesOfCountryMap;
const citiesOfCountry = () => (citiesOfCountryMap ??= new Map([...new Set(PLACE_ALIASES.map(([code]) => code))].map((code) => {
  const cities = citySpellings(code);
  return [code, new RegExp(`(?<![\\p{L}\\p{N}])(?:${cities})(?![\\p{L}\\p{N}])`, 'u')];
})));
// Region codes that boards print before a slot that is also a US state code, and
// that are no US code themselves ("Toronto, ON, CA", "München, BY, DE",
// "Bengaluru, KA, IN"). DC, US and SF are not here: "Remote - NY, DC, CA" is US.
const SLOT_REGIONS = new Map(Object.entries({
  CA: 'ab bc mb nb nl ns nt nu on pe qc sk yt',
  DE: 'bw by be bb hb hh he mv ni nw rp sl sn st sh th',
  IN: 'an ap br cg ch dl dn gj hp hr jh jk ka kl ld mh ml mz od pb py rj sk tg ts tr up uk wb',
}).map(([country, regions]) => [country, new Set(regions.split(' '))]));
// A part that is only a postcode: digits ("600001", "560 001"), or the Canadian
// ("M5V 2T6") or British ("SW1A 1AA") shape.
const POSTCODE_PART = /^\s*(?:\d[\d -]{2,9}|[a-z]\d[a-z] ?\d[a-z]\d|[a-z]{1,2}\d[a-z\d]? ?\d[a-z]{2})\s*$/i;
// The parts of the text before a code that name a place. Work-mode words come off
// each part before the postcode test, so "600001 (Hybrid)" is a postcode too; the
// parts themselves stay as written.
const placeParts = (head) => head.split(',').filter((part) => {
  const bare = withoutWorkModeWords(part);
  return bare && !POSTCODE_PART.test(bare);
});
// Italian provinces, Swiss cantons and Brazilian states whose code is also another
// country's, each with the city it is written after: "Firenze, FI" is no Finland,
// "Bern, BE" no Belgium and "Salvador, BA" no Bosnia. Only that city's own code is
// its region, so "Ghent, BE" is still Belgium. Codes that are also US states are left
// out (foreignSlotEvidence reads those), and so is Vitória, ES: Vitoria is in Spain too.
const REGION_SEATS = [
  { // Italy
    AG: 'agrigento', AO: 'aosta', AQ: "l'aquila|aquila", AT: 'asti', BA: 'bari', BG: 'bergamo', BI: 'biella',
    BL: 'belluno', BN: 'benevento', BO: 'bologna', BR: 'brindisi', BS: 'brescia', BT: 'barletta|andria|trani',
    BZ: 'bolzano|bozen', CH: 'chieti', CL: 'caltanissetta', CN: 'cuneo', CR: 'cremona', CZ: 'catanzaro',
    FI: 'firenze', FM: 'fermo', FR: 'frosinone', GE: 'genova|genoa|genua', GR: 'grosseto', IM: 'imperia',
    IS: 'isernia', KR: 'crotone', LC: 'lecco', LI: 'livorno', LT: 'latina', LU: 'lucca', MC: 'macerata',
    NA: 'napoli|naples|neapel', NO: 'novara', NU: 'nuoro', PE: 'pescara', PG: 'perugia', PN: 'pordenone',
    PR: 'parma', PT: 'pistoia', RE: "reggio emilia|reggio nell'emilia", RO: 'rovigo', SA: 'salerno', SI: 'siena',
    SO: 'sondrio', SR: 'siracusa|syracuse', SS: 'sassari', SV: 'savona', TO: 'torino', TR: 'terni',
    TV: 'treviso', VC: 'vercelli', VE: 'venezia|venice|venedig', VI: 'vicenza',
  },
  { // Switzerland, each city in German, French and Italian, and Chur in Romansh too.
    // Geneva's other names come from locationNameVariants.
    AG: 'aarau', AI: 'appenzell|appenzello', BE: 'bern|berne|berna', BL: 'liestal', BS: 'basel|basle|bale|basilea',
    FR: 'fribourg|freiburg|friburgo', GE: 'geneve', GL: 'glarus|glaris|glarona', GR: 'chur|coire|coira|cuira',
    LU: 'luzern|lucerne|lucerna', SG: 'st gallen|sankt gallen|saint gallen|saint gall|st gall|san gallo',
    SH: 'schaffhausen|schaffhouse|sciaffusa', SO: 'solothurn|soleure|soletta', SZ: 'schwyz|schwytz|svitto',
    TG: 'frauenfeld',
  },
  { // Brazil
    AM: 'manaus', BA: 'salvador', MG: 'belo horizonte', PE: 'recife', PR: 'curitiba', RO: 'porto velho',
    RS: 'porto alegre', SE: 'aracaju', TO: 'palmas',
  },
];
// The names of each country's regions, in the order of REGION_SEATS, as a board prints
// them between the city and the code: "Firenze, Toscana, FI", "Aarau, Kanton Aargau,
// AG". A canton with its city's own name needs no entry; one that adds a word to it
// ("Basel-Stadt", "Appenzell Innerrhoden") does.
const SEAT_REGION_NAMES = [
  'abruzzo|basilicata|calabria|campania|emilia romagna|friuli venezia giulia|lazio|latium|liguria|lombardia'
  + '|lombardy|marche|molise|piemonte|piedmont|puglia|apulia|sardegna|sardinia|sicilia|sicily|toscana|tuscany'
  + '|trentino|alto adige|south tyrol|sudtirol|suedtirol|umbria|valle d aosta|aosta valley|veneto',
  'aargau|argovie|argovia|appenzell innerrhoden|appenzell inner rhodes|appenzell rhodes interieures|appenzello interno'
  + '|basel stadt|bale ville|basel landschaft|baselland|basel land|basel country|bale campagne|basilea campagna'
  + '|glaris|glarona|graubunden|graubuenden|grisons|grigioni|grischun|saint gall|st gall|san gallo|schaffhouse|sciaffusa'
  + '|schwytz|svitto|soletta|thurgau|thurgovie|turgovia',
  'amazonas|bahia|minas gerais|parana|pernambuco|rio grande do sul|rondonia|sergipe|tocantins',
].map((names) => names.split('|'));
// The words a board writes around a region's name: "Canton of Geneva", "Provincia di Firenze".
const REGION_WORDS = 'canton|kanton|cantone|state|estado|region|regione|regiao|province|provincia|prov|metropolitan|metropolitana|citta'
  + '|city|area|autonomous|autonoma|of|de|di|do|da|della|del';
// "St.Gallen", "Saint-Gallen" and "L’Aquila" without their punctuation.
const plainName = (text) => fold(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// The same for a part of an address, without its work mode and postcode: "50123
// Firenze (Hybrid)", "CH-3011 Bern", "40010-000 Salvador".
const plainPlace = (part) => plainName(withoutWorkModeWords(part)).replace(/^(?:[a-z]{1,2} )?\d{4,5}(?: \d{3})? | \d{4,5}(?: \d{3})?$/g, '');
// Each code's cities, one entry per country: FR is Frosinone in Italy and Fribourg in
// Switzerland, and neither city is a region of the other's. Built on first use, like
// cityBeforeOwnCode above.
/** @type {Map<string, { cities: string[], region: RegExp }[]> | undefined} */
let seatsByCodeMap;
const seatsByCode = () => (seatsByCodeMap ??= buildSeatsByCode());
function buildSeatsByCode() {
  const seats = new Map();
  REGION_SEATS.forEach((codes, country) => {
    for (const [code, names] of Object.entries(codes)) {
      const cities = names.split('|').flatMap(locationNameVariants).map(plainName);
      // A label is region names and those words only, "Trentino-Alto Adige" with two names
      // included. "Rue de Frosinone" is a street that has the name in it.
      // Two spellings of a city can fold to one name. Each is in the pattern once, so a long
      // label that repeats it cannot make the match slow.
      const regions = [...new Set([...cities, ...SEAT_REGION_NAMES[country]])].join('|');
      const entry = { cities, region: new RegExp(`^(?:(?:${REGION_WORDS}) )*(?:${regions})(?: (?:${regions}|${REGION_WORDS}))*$`) };
      seats.set(code, [...(seats.get(code) ?? []), entry]);
    }
  });
  return seats;
}
// Whether the code after this text is the region of the city it names: "Firenze, FI",
// "Firenze, Toscana, FI", "Genève, Canton of Geneva, GE". The city has to be the whole
// address. With another place beside it ("Helsinki, FI, Firenze, FI", "Bern, Ghent, BE")
// the code can be the country, and it stays one.
function isOwnRegionCode(head, code) {
  const entries = seatsByCode().get(code);
  if (!entries) return false;
  const [city, region = '', ...more] = placeParts(head).map(plainPlace);
  if (more.length) return false;
  return entries.some((entry) => entry.cities.includes(city) && (!region || entry.region.test(region)));
}
function foreignSlotEvidence(slot, code) {
  const head = placeParts(slot.head);
  const region = withoutWorkModeWords(head.at(-1) ?? '');
  if (SLOT_REGIONS.get(code)?.has(region)) return true;
  // A US state right before the slot names a US city, "Vancouver, WA, 98660, CA" or "Vancouver, Washington, CA",
  // unless the slot's country has that region too: "Chennai, TN, IN" is Tamil Nadu.
  if (USPS_STATE_CODES.has(region) && !REGIONS_LIKE_US_STATES.get(code)?.has(region)) return false;
  if (usStateName(region)) return false;
  // Only the address the slot ends: the city and its region, the two parts
  // before the code once a postcode is set aside. "Vancouver, WA, San
  // Francisco, CA" names a US Vancouver; "Chennai, TN, 600001, IN" names Chennai.
  return citiesOfCountry().get(code)?.test(fold(head.slice(-2).join(','))) ?? false;
}
// The country of a place that is only a city and a code: "Paris, FR", "Dublin, IE",
// "London, UK". A US state code is the state here ("Indianapolis, IN"), and a code
// that is also a region is read only when it is clearly the country. "St. John's, NL"
// and "Adelaide, SA" are how Canadian and Australian places are written, so NL, PE,
// SK and SA name no country; "Berlin, BE" is the city's own state, not Belgium, and
// "Firenze, FI" the city's own province, not Finland (REGION_SEATS). A
// known city's own code ("Amsterdam, NL") is read by cityBeforeOwnCode.
// A work mode can stand for the city ("Remote, FR"), except after a dash, where the
// code belongs to the country before it: "Australia - Remote, VC" is Victoria.
// "Remote, US" is left to scan.mjs, which reads it with the posting's work mode.
function cityCountryCode(segment, afterDash) {
  const written = segment.split(',');
  const parts = written.filter((part) => withoutWorkModeWords(part));
  const workModeOnly = parts.length === 1 && withoutWorkModeWords(written[0]) === '' && written[0].trim() !== '';
  if (parts.length !== 2 && (!workModeOnly || afterDash)) return '';
  const token = withoutWorkModeWords(parts.at(-1));
  if (!/^[a-z]{2}$/.test(token) || USPS_STATE_CODES.has(token)) return '';
  const code = token === 'uk' ? 'GB' : token.toUpperCase();
  if (!isAssignedCountryCode(code) || SLOT_REGIONS.get('CA').has(token) || token === 'sa') return '';
  if (workModeOnly) return code === 'US' ? '' : code;
  if (isOwnRegionCode(parts[0], code)) return '';
  const city = fold(parts[0]);
  for (const [country, regions] of SLOT_REGIONS) {
    if (regions.has(token) && (citiesOfCountry().get(country).test(city)
      || AMBIGUOUS_CITIES.some(c => c.codes.includes(country) && c.match.test(city)))) return '';
  }
  return code;
}
export function placeCountryCodes(location) {
  if (typeof location !== 'string') return [];
  const codes = new Set(trailingCountryCodes(location));
  // A spaced dash between two addresses ends a place, as in REGION_BEFORE_COUNTRY:
  // "Toronto, ON, CA - Austin, TX" is two places, and "Toronto, ON, CA - Hybrid"
  // keeps its slot in the first.
  const pieces = location.split(/([;·|/]|\s(?:or|and|&)\s|\s[–—-]\s)/);
  for (let i = 0; i < pieces.length; i += 2) {
    const segment = pieces[i];
    const slot = countrySlot(segment);
    if (!slot) {
      const code = cityCountryCode(segment, /[–—-]/.test(pieces[i - 1] ?? ''));
      if (code) codes.add(code);
      continue;
    }
    const code = slot.code === 'uk' ? 'GB' : slot.code.toUpperCase();
    if (!isAssignedCountryCode(code)) continue;
    if (USPS_STATE_CODES.has(slot.code) && !foreignSlotEvidence(slot, code)) continue;
    if (isOwnRegionCode(slot.head, code)) continue;
    codes.add(code);
  }
  const text = fold(location);
  for (const [code, cities] of cityBeforeOwnCode()) {
    if (text.search(cities) !== -1) codes.add(code);
  }
  return [...codes];
}
// "MI, Italy" or "WA 6000, Australia" at the end of a place: a two-letter region, its
// postcode if there is one, and the country after it, up to the next separator. A "/"
// needs spaces around it, as in TRAILING_ALPHA3, so both read the same places. No two
// parts of the pattern match the same spaces, so a long run of them stays cheap.
const REGION_BEFORE_COUNTRY = /,\s*(\p{L}{2})(?:\s+\d[\d-]{3,8})?(\s*,\s*(\p{L}(?:[^,;·|/()\s]|\s(?![–—-]\s))*))(?=[;·|()]|\s[–—-]\s|(?<=\s)\/\s|$)/gu;
// Region codes of other countries that are also USPS state codes (ISO 3166-2, plus
// India's older CT, OR and UT). Any other pair, such as "Boston, MA, Germany", is a
// list of two places and keeps its state.
const REGIONS_LIKE_US_STATES = new Map(Object.entries({
  AU: 'wa',
  BR: 'al ma ms mt pa sc',
  IE: 'co ky mn mo',
  IN: 'ar ct ga la mn or tn ut',
  IT: 'al ar ca co ct me mi mn mo ms mt or pa ri tn va vt',
}).map(([country, regions]) => [country, new Set(regions.split(' '))]));
// The same by name, alias and three-letter code, so a lookup does not scan every country.
const REGIONS_BY_COUNTRY_NAME = new Map([
  ...[...COUNTRY_NAMES, ...COUNTRY_ALIASES].filter(c => c.name.length > 2).map(c => [c.name, c.code]),
  ...Object.entries(ALPHA3_TO_ALPHA2).map(([alpha3, code]) => [alpha3.toLowerCase(), code]),
].filter(([, code]) => REGIONS_LIKE_US_STATES.has(code)).map(([name, code]) => [name, REGIONS_LIKE_US_STATES.get(code)]));

/**
 * The location without a region code that its own country follows: in
 * "Perth, WA, Australia" WA is Western Australia, not Washington, and in
 * "MILANO, MI, ITA" MI is Milan's province. Only a place that ends in the country's
 * name, alias or three-letter code counts, so "Austin, TX, USA" keeps Texas and
 * "Remote, US, Canada" keeps the US.
 * @param {string} location - any case
 * @param {string} [mark] - put where each region was
 * @returns {string}
 */
export function withoutForeignRegionCode(location, mark = '') {
  return location.replace(REGION_BEFORE_COUNTRY, (all, region, rest, country) => (
    REGIONS_BY_COUNTRY_NAME.get(fold(country))?.has(region.toLowerCase()) ? mark + rest : all));
}

// The text without the cities that stand before a foreign region: "Victoria Park, WA,
// Australia" is not Canada, but the other place in "Victoria, BC · Cagliari, CA, Italy" is.
function withoutForeignRegionCities(text) {
  return withoutForeignRegionCode(text, '\0').split(/(?=[,;·|/])/).filter(piece => !piece.includes('\0')).join('');
}
// These regions never include the US or Canada.
const REGION_LABEL = /(?<![\p{L}\p{N}])(?:emea|apac|europe|latam)(?![\p{L}\p{N}])/u;
const NORTH_AMERICA = new Set(['US', 'CA']);
// A region in the config is wider than any home country list.
const REGION_KEYWORD = /^(?:eu|european union|europe|emea|apac|asia|africa|latam|(?:north|south|latin) america|worldwide|global|international)$/;

/** A region name in a config list ("Europe", "Worldwide"), not a country or a city.
 * @param {unknown} value
 */
export function isRegionKeyword(value) {
  return REGION_KEYWORD.test(fold(value));
}

// "New Mexico", "New Jersey" and "Georgia" contain a country word.
const US_STATE_NAMES_WITH_COUNTRY_WORD = /(?<![\p{L}\p{N}])(?:new mexico|new jersey|georgia)(?![\p{L}\p{N}])/gu;
const GEORGIA = /(?<![\p{L}\p{N}])georgia(?![\p{L}\p{N}])/u;
const US_MARKER = /(?<![\p{L}\p{N}])(?:united states(?: of america)?|usa|u\.s\.a?\.?|us)(?![\p{L}\p{N}])/u;

/**
 * ISO codes of the keywords that are, as a whole, a country name or alias or a
 * three-letter code: "Equatorial Guinea" is GQ and not GN. A two-letter entry is
 * skipped because US configs use them for states.
 * @param {unknown} keywords
 * @returns {Set<string>}
 */
export function countryKeywordCodes(keywords) {
  const names = new Set(list(keywords).filter(v => !/^[a-z]{2}$/.test(v)).map(countryValue));
  return new Set([...COUNTRY_NAMES, ...COUNTRY_ALIASES].filter(c => names.has(c.name)).map(c => c.code));
}

/**
 * Home countries named by a location keyword list: full country names and
 * aliases, plus the US for a US state name. A bare two-letter entry is skipped
 * because US configs use them for states ("IL" is Illinois, not Israel). Any
 * region keyword returns an empty set, which turns the home check off.
 * @param {unknown} keywords
 * @param {Set<string>} usStateNames
 * @returns {Set<string>}
 */
export function homeCountryCodes(keywords, usStateNames = new Set()) {
  const values = list(keywords);
  if (values.some(v => REGION_KEYWORD.test(v))) return new Set();
  const codes = new Set(values.filter(v => !/^[a-z]{2}$/.test(v) && isCountryKeyword(v)).flatMap(v => [...countries(countryValue(v))]));
  if (values.some(v => usStateNames.has(v))) codes.add('US');
  return codes;
}

/**
 * A Workday URL hint is "austin tx": the state code loses the comma that
 * marks it as a US place. Put it back, only for codes that are not also a
 * country ("IN", "CA", "DE"), so "bangalore in" stays India.
 * @param {string} hint folded URL location hint
 * @returns {string}
 */
export function withUsStateComma(hint) {
  return hint.replace(/^(.*\S)\s([a-z]{2})$/, (whole, head, code) =>
    USPS_STATE_CODES.has(code) && !isAssignedCountryCode(code.toUpperCase()) ? `${head}, ${code}` : whole);
}

// What is left of a place part once its work mode goes: "IN (Remote)" is "in", "Hybrid" is "".
const withoutWorkModeWords = (part) => stripWorkMode(fold(part)).replace(/[()[\]|/-]+/g, ' ').trim();

/**
 * The comma parts of one place without the work mode at its end: "Madrid, MD,
 * Spain, Remote" and "Madrid, MD, Spain (Remote)" both end in "spain". A last
 * part with no work mode is returned as written.
 * @param {string[]} parts - the parts of one place, in lower case
 * @returns {string[]}
 */
export function withoutEndingWorkMode(parts) {
  const kept = parts.slice();
  while (kept.length > 1 && !withoutWorkModeWords(kept.at(-1))) kept.pop();
  const last = kept.at(-1).trim();
  const bare = stripWorkMode(last);
  if (bare !== last) kept[kept.length - 1] = bare.replace(/[\s()[\]\u2013\u2014-]+$/u, '');
  return kept;
}

/**
 * The country code that ends one place, and the text before it. Several ISO
 * codes are also USPS codes, so "Bengaluru, Karnataka, IN" must not read as
 * Indiana nor "Toronto, ON, CA" as California. A two-letter last part with two
 * or more parts before it is the country slot, unless it is a US state code that
 * is no country's ("Downtown, Austin, TX") or DC. So is the last part of "Austin TX, US" or "Perth WA, AU", where a state
 * code ends the city part. "Dublin, OH" and "Santa Fe, NM" end in their state.
 * "LA, CA" is two state codes, and "Brooklyn, NY, NY" writes the state twice,
 * so neither has a slot. A part that is only a work mode names no place and is
 * not counted, wherever it stands: "Bengaluru, KA, IN, Remote" and "Toronto,
 * ON, CA (Hybrid)" keep their slot, and "Remote, Los Angeles, CA" has none.
 * @param {string} place - one place, any case
 * @returns {{code: string, head: string} | null} the code in lower case and
 *   the place before it, or null when the place has no country slot
 */
export function countrySlot(place) {
  const text = String(place);
  if (!text.includes(',')) return null;
  // scan.mjs asks once per place for each of ~50 state codes: keep recent answers.
  if (COUNTRY_SLOTS.has(text)) return COUNTRY_SLOTS.get(text);
  if (COUNTRY_SLOTS.size >= 2000) COUNTRY_SLOTS.clear();
  const slot = readCountrySlot(text);
  COUNTRY_SLOTS.set(text, slot);
  return slot;
}
const COUNTRY_SLOTS = new Map();
// A US state code that is no country's ("Downtown, Austin, TX"), and DC: such a
// last part is the state. Any other code stays a slot, assigned or not ("Modena,
// MO, EU"), so it never lends its region a US state.
const US_ONLY_CODES = new Set([...USPS_STATE_CODES, 'dc'].filter(code => !isAssignedCountryCode(code.toUpperCase())));
function readCountrySlot(place) {
  const parts = place.split(',').filter((part) => withoutWorkModeWords(part));
  const code = parts.length >= 2 ? withoutWorkModeWords(parts.at(-1)) : '';
  if (!/^\p{L}{2}$/u.test(code) || US_ONLY_CODES.has(code)) return null;
  if (parts.length === 2) {
    const cityTail = /(?:^|[^\p{L}\p{M}\p{N}])(\p{L}{2})\s*$/u.exec(parts[0]);
    if (!cityTail || !USPS_STATE_CODES.has(cityTail[1].toLowerCase()) || USPS_STATE_CODES.has(code)) return null;
  } else if (USPS_STATE_CODES.has(code) && parts.at(-2).trim().toLowerCase() === code) {
    return null;
  }
  return Object.freeze({ code, head: parts.slice(0, -1).join(',') });
}

/**
 * @param {unknown} location
 * @param {Set<string>} home ISO codes from homeCountryCodes
 * @param {boolean | ((segment: string) => boolean)} namesUsState whether the
 *   caller found a US state name, or a test run on each `;` segment
 * @returns {boolean} whether the text names a place and none of them is home.
 */
export function namesPlaceOutsideHome(location, home, namesUsState = false) {
  if (!home.size) return false;
  const text = fold(location);
  if (!text) return false;
  const named = trailingCountryCodes(location).map(code => [code]);
  // A US marker in one `;` segment must not hide a city named in another.
  for (const segment of text.split(';')) {
    // "Georgia" is the country or the state: foreign to a German home, home to a US one.
    if (GEORGIA.test(segment)) named.push(['GE', 'US']);
    const part = segment.replace(US_STATE_NAMES_WITH_COUNTRY_WORD, ' ');
    const ownRegions = withoutForeignRegionCode(part);
    // "Toronto, ON, CA" ends in its country, so its CA is Canada. The slot and
    // the region code before it ("Madrid, MD, ES", "Madrid, MD - Remote, ES")
    // are no US state, and the city is no other country's ("London, ON, CA" is
    // not England). Places joined by "or", "and" or "&" are read one by one, so
    // the CA in "Toronto, Canada or San Francisco, CA" stays California. A known
    // city's own code goes first, as scan.mjs does: in "Pune, IN or
    // Indianapolis, IN" the last IN is Indiana's.
    // Separators are kept, so the rest of the text reads as it did.
    const pieces = part.split(/([·|/]|\s(?:or|and|&)\s)/);
    const cityPieces = [...pieces];
    for (let i = 0; i < pieces.length; i += 2) {
      const place = pieces[i];
      const slot = countrySlot(place);
      if (!slot || slot.code === 'us' || !countrySlot(withoutCityCountryCode(place, slot.code))) continue;
      const code = isoCountryCode(slot.code);
      pieces[i] = stripWorkMode(slot.head).replace(/[\s()[\]\u2013\u2014-]+$/u, '').replace(/,\s*\p{L}{2}\s*$/u, '');
      // An unresolved code ("Berlin, BE, EU") names no country, so its city still
      // counts. A resolved one rules out the city it ends, not a place before a
      // spaced dash ("London - Paris, Île-de-France, FR"). Without a dash every
      // part before it is the same address ("London, Middlesex County, ON, CA").
      // A dash before a work mode ("Madrid, MD - Remote, ES") is no boundary, and
      // nor is one between a region code and a country, which restates the
      // address ("London, ON - Canada, Ontario, CA"). Otherwise a country with
      // more parts is a second place ("London, Greater London - Singapore,
      // Central Region, SG").
      if (!code) continue;
      named.push([code]);
      const before = [...slot.head.matchAll(/\s-\s/g)]
        .filter((m) => {
          const rest = slot.head.slice(m.index + m[0].length).split(/\s-\s/)[0];
          const first = rest.split(',')[0];
          if (!withoutWorkModeWords(first)) return false;
          if (!countryOnlyPiece(first)) return true;
          if (rest === first) return false;
          const prefix = slot.head.slice(0, m.index).split(',').map(withoutWorkModeWords).filter(Boolean);
          const region = prefix.length >= 2 && /^\p{L}{2}$/u.test(prefix.at(-1)) ? prefix.at(-1) : '';
          return !region || countryOnlyPiece(region);
        }).at(-1);
      cityPieces[i] = before ? slot.head.slice(0, before.index) : '';
    }
    const stateText = pieces.join('');
    const stateRegions = withoutForeignRegionCode(stateText);
    // After a foreign region, "aus" in lower case is a country code too.
    if (ownRegions !== part) named.push(...trailingCountryCodes(part.toUpperCase()).map(code => [code]));
    named.push(...PLACES.filter(p => p.match.test(part)).map(p => p.codes));
    // "Remote (FR)": a lone ISO code next to the work mode names that country.
    // "Remote (CA)" is California or Canada, so a USPS code also counts as the US.
    const lone = stripWorkMode(part).replace(/[()[\],:|/\u2013\u2014-]+/g, ' ').trim();
    const loneCode = /^[a-z]{2}$/.test(lone) && isAssignedCountryCode(lone.toUpperCase()) ? isoCountryCode(lone) : '';
    if (loneCode) named.push(USPS_STATE_CODES.has(lone) ? [loneCode, 'US'] : [loneCode]);
    // "Bremen, DE" stays Germany for a German home; elsewhere ", DE" is Delaware.
    // With the US at home too, the state and the country are both home, so the code counts.
    const usStateCode = [...USPS_STATE_CODES].some(code => (home.has('US') || !home.has(isoCountryCode(code)))
      && new RegExp(`,\\s*${code}(?![\\p{L}\\p{N}])`, 'u').test(withoutCityCountryCode(stateRegions, code)));
    const usState = typeof namesUsState === 'function' ? namesUsState(segment) : namesUsState;
    if (usState || usStateCode || US_MARKER.test(part)) named.push(['US']);
    else {
      const cities = withoutForeignRegionCities(cityPieces.join(''));
      named.push(...AMBIGUOUS_CITIES.filter(p => p.match.test(cities)).map(p => p.codes));
    }
  }
  if (REGION_LABEL.test(text) && [...home].every(code => NORTH_AMERICA.has(code))) named.push([]);
  return named.length > 0 && !named.some(codes => codes.some(code => home.has(code)));
}

const plain = (v) => fold(v).replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag)).replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ');

function excludedHome(text, homes) {
  return homes.some(h => [
    `(?:excluding|except|excludes|not(?: available| eligible| supported| open)?(?: in| from)?|no candidates from)\\s+${escape(h)}(?![\\p{L}\\p{N}])`,
    `(?<![\\p{L}\\p{N}])${escape(h)}(?:[ -]based)?(?:\\s+(?:candidates|applicants|residents))?\\s+(?:(?:is|are)\\s+)?(?:excluded|not (?:eligible|supported|available|included))`,
  ].some(pattern => new RegExp(pattern, 'u').test(text)));
}

// Country-bearing structured eligibility is authoritative, unlike an office
// address mentioned somewhere in a description. Only known fields are read.
function requirementText(offer) {
  const flatten = (v) => typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(flatten) : v && typeof v === 'object' ? ['name', 'country', 'addressCountry'].flatMap(k => flatten(v[k])) : [];
  return ['applicantLocationRequirements', 'eligibleCountries', 'allowedCountries', 'remoteCountries', 'hiringCountries', 'countriesAllowed'].flatMap(k => flatten(offer?.[k])).map(countryValue).join('; ');
}

/** Only provider geography evidence needed by the same gate after discovery. */
export function captureWorkplaceEvidence(offer) {
  const evidence = {};
  for (const key of ['description', 'workplaceType', 'workplace_type', 'workArrangement', 'isRemote', 'applicantLocationRequirements', 'eligibleCountries', 'allowedCountries', 'remoteCountries', 'hiringCountries', 'countriesAllowed']) {
    if (offer?.[key] !== undefined) evidence[key] = offer[key];
  }
  return evidence;
}

/** Existing malformed user config must not silently disable an admission gate.
 * The web's synchronous config copier mirrors this shape check behind a parity
 * test; scanner/policy execution always stays in the core.
 */
export function workplacePolicyFromConfig(config) {
  const mapping = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  };
  if (!mapping(config)) throw new Error('portals.yml must contain a YAML mapping');
  if (config.location_filter === undefined) return undefined;
  if (!mapping(config.location_filter)) throw new Error('location_filter must be an object');
  const policy = config.location_filter.workplace_policy;
  if (policy !== undefined && !mapping(policy)) throw new Error('location_filter.workplace_policy must be an object');
  return policy;
}

export function buildWorkplacePolicy(policy) {
  if (policy === undefined) return () => ({ eligible: true, reason: 'policy_absent' });
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('location_filter.workplace_policy must be an object');
  for (const key of ['onsite_locations', 'onsite_countries', 'remote_countries', 'remote_regions']) {
    if (policy[key] != null && !Array.isArray(policy[key])) throw new Error(`workplace_policy.${key} must be a list`);
  }
  const onsite = list(policy.onsite_locations), home = list(policy.remote_countries), regions = list(policy.remote_regions);
  if (!onsite.length || !home.length) throw new Error('workplace_policy requires onsite_locations and remote_countries lists');
  const homeCodes = new Set(home.flatMap(v => [...countries(countryValue(v), true)]));
  if (!homeCodes.size) throw new Error('workplace_policy.remote_countries must name a country or ISO country code');
  const supportsHome = (text) => [...countries(text, true)].some(c => homeCodes.has(c));
  // Description prose uses names/aliases only: ordinary "us", "by" or "id"
  // must not become eligibility evidence. Structured fields still accept ISO.
  const supportsHomeProse = (text) => [...countries(text, false, true)].some(c => homeCodes.has(c));
  const timezoneCodes = ['et', 'pt', 'mt', 'ct', 'est', 'pst', 'cst', 'mst', 'edt', 'pdt', 'cdt', 'mdt', 'cet', 'cest', 'gmt', 'utc'];
  const timezoneNames = [...new Set([...regions, ...COUNTRY_NAMES.flatMap(c => [c.name, c.code.toLowerCase()]), ...COUNTRY_ALIASES.map(c => c.name), ...timezoneCodes])].sort((a, b) => b.length - a.length);
  const timezonePhrase = new RegExp(`(?<![\\p{L}\\p{N}])(?:${timezoneNames.map(escape).join('|')})(?:[- ]compatible)? (?:working hours|time[ -]?zones?|hours|overlap)\\b`, 'gu');
  const overlapPhrase = new RegExp(`\\b(?:overlap(?: (?:until|with))?|hours(?: (?:in|until))?) +(?:\\d{1,2}(?::\\d{2})? *(?:am|pm)? *)?(?:${timezoneCodes.join('|')})\\b`, 'gu');
  const geographyText = text => text.replace(timezonePhrase, ' ').replace(overlapPhrase, ' ');
  const geographyNames = [...new Set([...COUNTRY_NAMES, ...COUNTRY_ALIASES].map(c => c.name).concat(regions, onsite))].sort((a, b) => b.length - a.length);
  const geographyAtom = new RegExp(`^(?:the +)?(${geographyNames.map(escape).join('|')}|[a-z]{2,3})(?![\\p{L}\\p{N}])`, 'u');
  // Read the geography immediately attached to a worker-location phrase, plus
  // genuine country alternatives. Stop before unrelated duties/office mentions.
  const geographyTarget = (text, { allowAmbiguousCodes = true } = {}) => {
    let rest = geographyText(text).trim().replace(/^(?:(?:a|an|any) (?:eligible )?country (?:in|within) |(?:a|an|any) )/, '')
      .replace(/^(?:and )?around /, ''), region = false, local = false;
    const codes = new Set();
    while (rest) {
      const match = rest.match(geographyAtom);
      if (!match) break;
      const token = match[1], tail = rest.slice(match[0].length);
      // AND may be followed by a worker qualification in an explicit location
      // requirement. General "work in and with ..." prose is not that evidence.
      if (token === 'and' && !/^\s*(?:$|[,/]|(?:and|or|only)\b)/.test(tail)
        && !(allowAmbiguousCodes && /^\s+with\b/.test(tail))) break;
      const found = countries(countryValue(token), true);
      if (!found.size && !has(token, regions) && !has(token, onsite)) break;
      // "IT systems" is not Italy. A bounded geographic token such as
      // "based in IT" can resolve the same ISO code without admitting prose.
      if (PROSE_WORD_CODES.has(token) && (!allowAmbiguousCodes || (/^\s+[a-z]/.test(tail) && !/^\s+(?:only|and|or)\b/.test(tail)))) break;
      for (const code of found) codes.add(code);
      region ||= has(token, regions);
      local ||= has(token, onsite);
      const separator = tail.match(/^\s*(?:,|\/|\band\b|\bor\b)\s*/);
      if (!separator) break;
      rest = tail.slice(separator[0].length);
    }
    return { codes, region, local };
  };
  const explicitHomeGeography = text => [...geographyText(text).matchAll(/\b(based|located|reside|live|work remotely|work remote|remote work|remote role|work from home|work)\s+(?:in|from|within)\s+([^.!?;\n]+)/g)]
    .some(match => [...geographyTarget(match[2], { allowAmbiguousCodes: /^(?:based|located|reside|live)$/.test(match[1]) }).codes].some(c => homeCodes.has(c)));
  const supportsHomeGeography = text => supportsHomeProse(geographyText(text)) || explicitHomeGeography(text);
  // Only immediate, explicit geography qualifiers are grammar here. Do not
  // scan through considered/reviewed prose to discover a country elsewhere.
  const eligibilityTargetText = text => text.trim().replace(/^(?:(?:currently|only)\s+|(?:restricted|limited|open)\s+(?:only\s+)?to\s+|(?:allowed|permitted|available)\s+(?:only\s+)?(?:in|from)\s+)+/, '');
  // Preserve commas only within an explicit, country-only eligibility list.
  // Unknown tails and independent restrictions remain separate clauses.
  const completeCountryList = text => {
    let rest = text.trim();
    while (rest) {
      const match = rest.match(geographyAtom);
      if (!match || !countries(countryValue(match[1]), true).size) return false;
      const tail = rest.slice(match[0].length);
      if (!tail.trim()) return true;
      const separator = tail.match(/^\s*(?:,|\/|\band\b|\bor\b)\s*/);
      if (!separator) return false;
      rest = tail.slice(separator[0].length);
    }
    return false;
  };
  const descriptionClauses = text => text.split(/[.!?;\n]+|\s+(?:but|however)\s+/).flatMap(sentence => {
    const clauses = [];
    let eligibleList = false;
    for (const part of sentence.split(/,|\s+and\s+(?=(?:eligible (?:countries|locations) are\b|must\b|(?:candidates?|applicants?|residents?) (?:must|need to)\b))/)) {
      let continuation = part;
      if (eligibleList) {
        const coordinated = part.replace(/^\s*(?:and|or)\s+/, '');
        if (coordinated !== part && completeCountryList(coordinated)) continuation = coordinated;
      }
      if (eligibleList && completeCountryList(continuation)) clauses[clauses.length - 1] += ',' + continuation;
      else {
        clauses.push(part);
        const list = [...part.matchAll(/\beligible (?:countries|locations) are\s+/g)].at(-1);
        eligibleList = !!list && completeCountryList(eligibilityTargetText(part.slice(list.index + list[0].length)));
      }
    }
    return clauses;
  });
  const restricted = (text, codes = false, prose = false) => {
    const found = countries(text, codes, prose);
    return found.size > 0 && ![...found].some(c => homeCodes.has(c));
  };
  const onsiteCountries = list(policy.onsite_countries);
  const localCountries = onsiteCountries.length ? onsiteCountries : home;
  const localCodes = new Set(localCountries.flatMap(v => [...countries(countryValue(v), true)]));
  if (!localCodes.size) throw new Error('workplace_policy.onsite_countries must name a country or ISO country code');
  const homeAliases = [...home.map(countryValue), ...COUNTRY_NAMES.filter(c => homeCodes.has(c.code)).flatMap(c => PROSE_WORD_CODES.has(c.code.toLowerCase()) ? [c.name] : [c.name, c.code.toLowerCase()]), ...COUNTRY_ALIASES.filter(c => homeCodes.has(c.code)).map(c => c.name)];
  const foreignOnly = [...COUNTRY_NAMES, ...COUNTRY_ALIASES].filter(c => !homeCodes.has(c.code)).map(country => new RegExp(`(?<![\\p{L}\\p{N}])${escape(country.name)}(?:[ -]based)?(?:\\s+(?:candidates|applicants|residents))?\\s*[- ]?only\\b`, 'u'));
  return (location, title = '', offer = {}) => {
    if (offer.geographyEvidence && typeof offer.geographyEvidence === 'object' && !Array.isArray(offer.geographyEvidence)) offer = { ...offer, ...offer.geographyEvidence };
    const loc = fold(location), heading = fold(title), description = plain(offer.description);
    const meta = fold(requirementText(offer));
    const workplace = fold(offer.workplaceType || offer.workplace_type || offer.workArrangement);
    const all = `${loc}. ${heading}. ${meta}. ${description}`;
    const fail = reason => ({ eligible: false, reason });
    if (excludedHome(all, homeAliases)) return fail('candidate_country_excluded');
    // An explicitly exclusive foreign country cannot be rescued by a mention
    // of Spain elsewhere in the same field ("Spain / UK only").
    if (foreignOnly.some(pattern => pattern.test(all))) return fail('exclusive_foreign_country');
    if (meta && !supportsHome(meta) && (restricted(meta, true) || !has(meta, regions))) return fail('metadata_country_restricted');
    for (const sentence of description.split(/[.!?\n]+/)) {
      if (!/\bmust (?:be |currently )?(?:based|located|reside|live)\b/.test(sentence)) continue;
      for (const match of sentence.matchAll(/[,;]\s*([^,;]{1,60}?)\s+only\b/g)) {
        const narrower = match[1];
        const explicitCode = /^[a-z]{2,3}$/.test(narrower.trim()) && supportsHome(countryValue(narrower.trim())) && supportsHomeGeography(sentence);
        if (!supportsHomeProse(narrower) && !explicitCode && !has(narrower, regions) && !has(narrower, onsite)) return fail('description_locality_restricted');
      }
    }
    // Narrow eligibility clauses, not arbitrary country mentions. A company
    // describing its London office must not erase a worldwide-remote listing.
    const eligibleHomeCodes = new Set(homeCodes);
    const applyCountryRestriction = required => {
      for (const code of eligibleHomeCodes) {
        if (!required.has(code)) eligibleHomeCodes.delete(code);
      }
      return eligibleHomeCodes.size > 0;
    };
    for (const clause of descriptionClauses(description)) {
      if (/\b(?:hybrid|on[ -]?site|in[ -]?office|office[ -]?based) (?:role|position)(?: is)? (?:based |located )?in\b/.test(clause) && !has(clause, onsite)) return fail('description_onsite_restricted');
      if (!/\b(?:only|must (?:be |currently )?(?:based|located|reside|live)|(?:candidates?|applicants?|residents?) (?:must|need to)|restricted to|eligible (?:countries|locations)|hiring (?:only )?in|open (?:only )?to)\b/.test(clause)) continue;
      const targetCountries = new Set(), workerClause = geographyText(clause);
      for (const match of workerClause.matchAll(/\bmust (?:be |currently )?(?:based|located|reside|live) (?:in|within)\s+/g)) {
        const required = geographyTarget(workerClause.slice(match.index + match[0].length));
        if (required.codes.size && !applyCountryRestriction(required.codes)) return fail('description_country_restricted');
        if (!required.codes.size && !required.region && !required.local) return fail('description_location_restricted');
        for (const code of required.codes) targetCountries.add(code);
      }
      // Each explicit eligibility list is another restriction, not a union
      // with earlier worker-location alternatives in the same clause.
      for (const match of workerClause.matchAll(/\beligible (?:countries|locations) are\s+/g)) {
        const required = geographyTarget(eligibilityTargetText(workerClause.slice(match.index + match[0].length))).codes;
        if (!required.size) continue;
        if (!applyCountryRestriction(required)) return fail('description_country_restricted');
        for (const code of required) targetCountries.add(code);
      }
      // A hiring-only target narrows earlier alternatives even when it repeats
      // a country already seen in the same clause.
      for (const match of workerClause.matchAll(/\bhiring (?:only in|in only)\s+/g)) {
        const required = geographyTarget(workerClause.slice(match.index + match[0].length)).codes;
        if (!required.size) continue;
        if (!applyCountryRestriction(required)) return fail('description_country_restricted');
        for (const code of required) targetCountries.add(code);
      }
      // An actual home-compatible target may mix ISO and country names. Only
      // those parsed alternatives qualify; foreign evidence elsewhere keeps
      // the existing generic veto, and every separate mandatory target is read.
      if (restricted(clause, false, true) && ![...countries(clause, false, true)].every(c => targetCountries.has(c))) return fail('description_country_restricted');
      if (/\bmust (?:be |currently )?(?:based|located|reside|live)(?: in| within)?\b/.test(clause)
        && !supportsHomeGeography(clause) && !has(clause, regions) && !has(clause, onsite)) return fail('description_location_restricted');
      // A mandatory commute elsewhere is also narrower than a remote tag.
      if (/\b(?:hybrid|on[ -]?site|in[ -]?office|office[ -]?based)\b/.test(clause) && !has(clause, onsite)) return fail('description_onsite_restricted');
    }
    const structuredOffice = OFFICE.test(loc) || OFFICE.test(workplace) || OFFICE.test(heading);
    const remote = !structuredOffice && !NOT_REMOTE.test(loc) && !NOT_REMOTE.test(heading)
      && (REMOTE.test(loc) || REMOTE_LABEL_FR.test(loc) || workplace === 'remote' || offer.isRemote === true || (!workplace && REMOTE_TITLE.test(heading)));
    if (!remote) {
      // Each place needs its own city and country. Berlin, TX does not borrow
      // Germany from another place in the same posting.
      const places = placeSegments(loc);
      if (places.some(segment => segmentOnsiteAllowed(segment, onsite, localCodes))) {
        return { eligible: true, reason: 'onsite_location_allowed' };
      }
      const cityHit = places.some(segment => has(segment, onsite));
      return fail(cityHit ? 'onsite_country_restricted' : (loc ? 'onsite_outside_allowed_locations' : 'location_unknown'));
    }
    // Explicit structured countries narrow a covering region. Europe + UK-only
    // never implies Spain. Multiple genuine eligible countries including Spain
    // are allowed. No timezone token is an eligibility signal.
    const geoLoc = geographyText(loc);
    const locationCountries = countries(geoLoc, true);
    const stateHome = stateMatchesAllowedCountry(geoLoc, homeCodes);
    // Berlin, Germany does not erase a separate Austin, TX for a US policy.
    if (locationCountries.size && ![...locationCountries].some(c => homeCodes.has(c)) && !stateAlternativeForRemote(geoLoc, homeCodes)) return fail('remote_country_restricted');
    if (stateOutsideAllowedCountries(geoLoc, homeCodes, locationCountries)) return fail('remote_country_restricted');
    const remoteDescription = description.split(/[.!?;\n]+/).some(clause => /\b(?:work remotely|work remote|remote work|remote role|work from home|work from)\b/.test(clause) && supportsHomeGeography(clause));
    const conditionalRegion = description.split(/[.!?;\n]+/).some(clause => REMOTE.test(clause) && has(clause, regions)
      && /\bwhere (?:we|the company|the employer) (?:have|has) (?:a |an |our )?hiring presence\b/.test(clause));
    if (conditionalRegion && !supportsHome(geoLoc) && !stateHome && !supportsHome(meta) && !explicitHomeGeography(description)) return fail('remote_eligibility_unconfirmed');
    if (supportsHome(geoLoc) || stateHome || has(geoLoc, regions) || (meta && (supportsHome(meta) || has(meta, regions))) || remoteDescription) return { eligible: true, reason: 'remote_region_allowed' };
    return fail(loc ? 'remote_eligibility_unconfirmed' : 'location_unknown');
  };
}
