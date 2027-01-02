// @ts-check
// Native-language names for the countries and cities European boards print
// ("Deutschland", "München", "Allemagne", "Wien") and the words they use for a
// remote role ("Homeoffice", "Télétravail", "Teletrabajo"). A location_filter
// is written in English ("Germany", "Munich", "remote"), so without this a
// board that localises its labels never matches the keyword the user wrote.
//
// Each group is one place or one idea: a keyword that names any member of a
// group matches every member. Members are lower-case, as scan.mjs lower-cases
// the location before matching. Accents are ignored on both sides, so an
// unaccented spelling ("Munchen") needs no entry of its own; a respelling
// ("Muenchen") does.
// Only names that cannot mean another place are listed: "Georgia", "Paris,
// TX" and the like are left to the English matcher. "UK" and "UAE" are here
// because boards print them anywhere in a place ("UK - London", "Remote - UAE").

import { foldNonDecomposingLatin } from '../lib/ascii-fold.mjs';

/** @type {ReadonlyArray<readonly string[]>} */
export const LOCATION_NAME_GROUPS = Object.freeze([
  // countries
  ['germany', 'deutschland', 'allemagne', 'alemania', 'germania', 'duitsland', 'tyskland', 'niemcy', 'alemanha'],
  ['austria', 'österreich', 'osterreich', 'autriche', 'oostenrijk', 'österrike', 'osterrike', 'áustria', 'austria', 'ausztria'],
  ['switzerland', 'schweiz', 'suisse', 'suiza', 'svizzera', 'zwitserland', 'schweiz', 'szwajcaria', 'suíça', 'suica'],
  ['spain', 'spanien', 'españa', 'espana', 'espagne', 'spagna', 'espanha', 'spanje', 'hiszpania'],
  ['france', 'frankreich', 'francia', 'frankrijk', 'frankrike', 'francja', 'frança', 'franca'],
  ['italy', 'italien', 'italia', 'italie', 'italië', 'italie', 'włochy', 'wlochy', 'itália'],
  ['netherlands', 'niederlande', 'países bajos', 'paises bajos', 'pays-bas', 'pays bas', 'paesi bassi', 'nederland', 'nederländerna', 'nederlanderna', 'holandia', 'países baixos', 'paises baixos'],
  ['belgium', 'belgien', 'bélgica', 'belgica', 'belgique', 'belgio', 'belgië', 'belgie', 'belgia'],
  ['sweden', 'schweden', 'suecia', 'suède', 'suede', 'svezia', 'zweden', 'sverige', 'szwecja', 'suécia', 'suecia'],
  ['poland', 'polen', 'polonia', 'pologne', 'polska', 'polônia', 'polonia'],
  ['portugal', 'portugal', 'portogallo', 'portugalia'],
  ['denmark', 'dänemark', 'danemark', 'dinamarca', 'danimarca', 'denemarken', 'danmark', 'dania'],
  ['norway', 'norwegen', 'noruega', 'norvège', 'norvege', 'norvegia', 'noorwegen', 'norge', 'norwegia'],
  ['finland', 'finnland', 'finlandia', 'finlande', 'finlândia', 'finlandia', 'finland', 'suomi', 'finlandia'],
  ['ireland', 'irland', 'irlanda', 'irlande', 'ierland', 'irlandia'],
  ['czech republic', 'czechia', 'tschechien', 'república checa', 'republica checa', 'république tchèque', 'republique tcheque', 'repubblica ceca', 'tsjechië', 'tsjechie', 'tjeckien', 'czechy', 'česko', 'cesko'],
  ['united kingdom', 'vereinigtes königreich', 'vereinigtes konigreich', 'reino unido', 'royaume-uni', 'royaume uni', 'regno unito', 'verenigd koninkrijk', 'storbritannien', 'wielka brytania', 'uk', 'u.k.'],
  ['united arab emirates', 'uae', 'u.a.e.'],
  ['greece', 'griechenland', 'grecia', 'grèce', 'grece', 'griekenland', 'grekland', 'grecja', 'grécia'],
  ['hungary', 'ungarn', 'hungría', 'hungria', 'hongrie', 'ungheria', 'hongarije', 'ungern', 'węgry', 'wegry', 'magyarország', 'magyarorszag'],
  ['romania', 'rumänien', 'rumanien', 'rumania', 'roumanie', 'romênia', 'romenia', 'roemenië', 'roemenie', 'rumänien', 'rumunia', 'românia'],
  ['brazil', 'brasilien', 'brasil', 'brésil', 'bresil', 'brasile', 'brazilië', 'brazilie', 'brazylia'],
  ['turkey', 'türkiye', 'türkei', 'turquie', 'turquía', 'turchia', 'turkije', 'turkiet', 'turcja', 'turquia'],
  // cities
  ['munich', 'münchen', 'munchen', 'muenchen', 'monaco di baviera', 'múnich', 'munique', 'monachium'],
  ['cologne', 'köln', 'koln', 'koeln', 'colonia', 'colonge', 'keulen', 'kolonia'],
  ['vienna', 'wien', 'viena', 'vienne', 'vienna', 'wenen', 'wiedeń', 'wieden'],
  ['zurich', 'zürich', 'zuerich', 'zúrich', 'zurigo', 'zurique'],
  ['geneva', 'genf', 'genève', 'geneve', 'ginebra', 'ginevra', 'genebra', 'genewa'],
  ['nuremberg', 'nürnberg', 'nurnberg', 'nuernberg', 'norimberga', 'núremberg', 'nuremberga', 'norymberga'],
  ['prague', 'prag', 'praga', 'praha', 'praag'],
  ['warsaw', 'warschau', 'varsovia', 'varsovie', 'varsavia', 'warschau', 'warszawa', 'varsóvia', 'varsovia'],
  ['krakow', 'kraków', 'krakau', 'cracovia', 'cracovie', 'cracóvia', 'krakau'],
  ['lisbon', 'lissabon', 'lisboa', 'lisbonne', 'lisbona'],
  ['milan', 'mailand', 'milán', 'milan', 'milano', 'mediolan', 'milão', 'milao'],
  ['rome', 'roma', 'rzym'],
  ['turin', 'turin', 'turín', 'torino', 'turijn', 'turyn'],
  ['florence', 'florenz', 'florencia', 'firenze', 'florentie', 'florencja', 'florença', 'florenca'],
  ['copenhagen', 'kopenhagen', 'copenhague', 'copenaghen', 'köpenhamn', 'kopenhamn', 'kopenhaga', 'københavn', 'kobenhavn'],
  ['brussels', 'brüssel', 'brussel', 'bruselas', 'bruxelles', 'bruxelas', 'bruksela'],
  ['gothenburg', 'göteborg', 'goteborg', 'gotemburgo', 'göteborg', 'goteborg', 'gotenburg'],
  ['the hague', 'den haag', 'la haya', 'la haye', "l'aia"],
  ['seville', 'sevilla', 'séville', 'seville', 'siviglia', 'sevilha', 'sewilla'],
  ['luxembourg', 'luxemburg', 'luxemburgo', 'lussemburgo', 'luksemburg'],
  ['frankfurt', 'frankfurt am main', 'francfort', 'francoforte', 'frankfurt a. m.', 'frankfurt a.m.'],
  ['hanover', 'hannover'],
  ['bruges', 'brügge', 'brugge', 'brujas', 'bruges'],
  ['antwerp', 'antwerpen', 'amberes', 'anvers', 'anversa', 'antuérpia', 'antuerpia'],
  // work arrangement: the generic "remote" allow token
  ['remote', 'homeoffice', 'home office', 'home-office', 'telearbeit', 'remoto', 'teletrabajo', 'teletrabalho', 'trabajo remoto', 'trabalho remoto', 'télétravail', 'teletravail', 'à distance', 'a distance', 'lavoro da remoto', 'da remoto', 'thuiswerk', 'thuiswerken', 'op afstand', 'distansarbete', 'hemarbete', 'på distans', 'pa distans', 'praca zdalna', 'zdalnie'],
]);

// "TÜRKİYE" lowercases to a "türki̇ye" with a combining dot, so a group is looked
// up by its folded name.
const fold = (name) => foldNonDecomposingLatin(name.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));

const dedupe = (names) => [...new Set(names)];

/** @type {ReadonlyMap<string, readonly string[]>} */
const GROUP_BY_NAME = new Map();
for (const raw of LOCATION_NAME_GROUPS) {
  const group = dedupe(raw);
  for (const name of group) {
    // A name used by two groups (a city spelled the same in two languages
    // that is also a country) keeps its first group: no cross-over.
    if (!GROUP_BY_NAME.has(fold(name))) GROUP_BY_NAME.set(fold(name), group);
  }
}

/**
 * Every spelling of the place or idea a location keyword names, the keyword
 * itself first. A keyword with no group comes back alone.
 * @param {string} keyword
 * @returns {readonly string[]}
 */
export function locationNameVariants(keyword) {
  const key = keyword.trim().toLowerCase();
  const group = GROUP_BY_NAME.get(fold(key));
  if (!group) return [keyword];
  return [keyword, ...group.filter((n) => n !== key)];
}

// A remote marker in a title, in the languages above. A bare word is not
// enough ("Remoto" can start "Remoto Sensing" is English only because
// scan.mjs's own marker covers that), so each marker must be followed by the
// end of the title, punctuation or a closing bracket. A hybrid or partial
// qualifier anywhere in the title cancels it: "Teilweise Homeoffice" and
// "Híbrido / Remoto" describe an office job.
const MARKER_WORDS = String.raw`(?:home[ -]?office|work(?:ing)?[ -]from[ -]home|wfh|telearbeit|telecommuting|t[eé]l[eé]travail|teletrabajo|teletrabalho|remoto|[àa] distance|lavoro da remoto|da remoto|thuiswerk|op afstand|distansarbete|hemarbete|p[aå] distans|praca zdalna|zdalnie)`;
const POSSIBLE_WORDS = String.raw`(?:m[oö]glich|possible|posible|poss[ií]vel|possibile|mogelijk|m[oö]jligt|mo[zż]liwa)`;
// What a negation after the marker can deny: that it is possible, allowed or
// available, in each gender and number ("non autorisés", "no permitidas",
// "non disponibili", "nie dozwolona").
const ALLOWED_WORDS = String.raw`(?:${POSSIBLE_WORDS}|erlaubt|gestattet|vorgesehen|verf[uü]gbar|allowed|permitted|available|permitid[oa]s?|autorizad[oa]s?|disponibles?|autoris[eé]e?s?|permis(?:es?)?|consentit[oaie]|autorizzat[oaie]|disponibil[ei]|dispon[ií]ve(?:l|is)|toegestaan|beschikbaar|till[aå](?:te[nt]|tna)|tillg[aä]nglig[at]?|dozwolon[aey]|dost[eę]pn[aey])`;
const NEW_REMOTE_MARKER = new RegExp(
  String.raw`(?<![\p{L}\p{N}])${MARKER_WORDS}(?=$|\s*[^\p{L}\s]|\s+${POSSIBLE_WORDS}(?![\p{L}\p{N}]))`,
  'iu',
);
// A negation cancels the marker only where it negates the marker: before it
// in the same clause, with at most three words between ("kein Homeoffice",
// "pas de télétravail", "sin posibilidad de teletrabajo"), or after it at the
// end of a clause ("Homeoffice: nicht möglich", "Homeoffice: nicht möglich
// (m/w/d)", "Remoto: no"). A dash, comma or bracket between the two ends the
// clause: in "Homeoffice - ohne Vorkenntnisse" or "Kundenberater ohne
// Vorkenntnisse - Homeoffice" the negation is about the experience, and the
// role is remote. The marker must be a whole word, so "ohne
// Homeofficepflicht" does not negate a later "Homeoffice". A hyphen inside a
// word ends no clause and starts no negation: in "Entwickler (Homeoffice) -
// No-Code", "No-Code Entwickler Homeoffice" and "Low-No Homeoffice" the "No" is
// part of a longer word. A negation joined straight to the marker still counts
// ("Non-Homeoffice", "kein‑Homeoffice" with a non-breaking hyphen). Right
// after the marker, or after a colon or an opening bracket, a negated
// "possible", "allowed" or "available" negates it wherever the clause goes on
// ("Homeoffice: nicht möglich für diese Stelle", "Homeoffice: nicht erlaubt",
// "Télétravail : non autorisé"). Past a dash, comma or closing bracket it has
// to end the clause, as a bare negation always does: in "Engineer
// (telecommuting) - not available for C2C" the denial is about the contract
// type, and "Entwickler (Homeoffice) - nicht möglich" still denies the home
// office.
const NEGATION_WORDS = String.raw`(?:nicht|kein|keine|ohne|not|without|no|sin|non|senza|sans|pas|niet|geen|zonder|inte|utan|nie|bez|n[aã]o|sem)`;
// The characters that join two words into one: the hyphen, the hyphen and
// non-breaking hyphen of Unicode (U+2010, U+2011) and the apostrophes.
const WORD_JOIN = String.raw`[-\u2010\u2011'’]`;
const WORD_GAP = String.raw`(?:\s+|${WORD_JOIN})`;
const NEGATED_REMOTE_MARKER = new RegExp(
  String.raw`(?<![\p{L}\p{N}]|[\p{L}\p{N}]${WORD_JOIN})${NEGATION_WORDS}(?:${WORD_JOIN}|\s+(?:[\p{L}\p{N}%]+${WORD_GAP}){0,3})${MARKER_WORDS}(?![\p{L}\p{N}])`
  + String.raw`|(?<![\p{L}\p{N}])${MARKER_WORDS}[\s:(\[]+${NEGATION_WORDS}\s+${ALLOWED_WORDS}(?![\p{L}\p{N}])`
  + String.raw`|(?<![\p{L}\p{N}])${MARKER_WORDS}[^\p{L}\p{N}]+${NEGATION_WORDS}(?:\s+${ALLOWED_WORDS})?(?=\s*(?:$|(?!${WORD_JOIN}[\p{L}\p{N}])[^\p{L}\p{N}\s]))`,
  'iu',
);
const REMOTE_PARTIAL = /(?<![\p{L}\p{N}])(?:hybrid|hybride|hybrido|h[ií]brido|ibrido|hybrydowa|hybrydowo|teilweise|teils|partiel|partiellement|parcial|parcialmente|parziale|parzialmente|gedeeltelijk|deels|delvis|cz[eę][sś]ciowo|onsite|on-site|vor ort|presencial|sur site|in sede|op locatie)(?![\p{L}\p{N}])/iu;
// "2 days WFH", "WFH: 2-3 days" and "Occasional WFH" describe an office job too. Five days
// at home is the whole week, and "5 days a week (WFH)" counts the week.
const SOME_DAYS_AT_HOME = /(?<![\p{L}\p{N}])(?:[1-4]\s?days?(?:\s(?:a|per)\sweek)?\s|occasional(?:ly)?\s|partial(?:ly)?\s|temporar(?:y|ily)\s)(?:wfh|work(?:ing)?[ -]from[ -]home)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:wfh|work(?:ing)?[ -]from[ -]home)[\s:,(-]{1,3}[1-4](?:\s?-\s?[2-4])?\s?days?(?![\p{L}\p{N}])/iu;

/**
 * Whether a title in German, Spanish, French, Italian, Portuguese, Dutch,
 * Swedish or Polish, or an English "Work From Home" or "WFH", marks the role
 * remote. Complements scan.mjs's English marker; the two are combined by `titleSignalsRemote`.
 * @param {unknown} title
 * @returns {boolean}
 */
export function localizedTitleSignalsRemote(title) {
  if (typeof title !== 'string' || title.trim() === '') return false;
  const text = title.normalize('NFC');
  if (!NEW_REMOTE_MARKER.test(text)) return false;
  if (NEGATED_REMOTE_MARKER.test(text) || REMOTE_PARTIAL.test(text) || SOME_DAYS_AT_HOME.test(text)) return false;
  return true;
}
