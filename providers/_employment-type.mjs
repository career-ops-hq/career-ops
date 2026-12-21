// @ts-check
// Shared employment-type normalization: one reading of the many ways a source
// says "contract" or "part-time" ("Contractor", "PartTime", "Full-Time",
// "freelance", "Fixed-Term") for every provider that exposes the field and for
// scan.mjs's employment_type_filter. Files prefixed with _ are never loaded as
// providers (see _registry.mjs).
//
// The values follow schema.org/JobPosting `employmentType` (FULL_TIME,
// PART_TIME, CONTRACTOR, TEMPORARY, INTERN), lower-cased and with the two
// nouns spelled as the arrangement rather than the person:
//
//   full_time | part_time | contract | temporary | internship
//
// Anything else a source can say (Himalayas' "Volunteer" and "Other",
// Remotive's "other", Lever's "Permanent", which states the term but not the
// hours) has no value here: the normalizer returns undefined and the provider
// leaves `employmentType` off the Job, the same "the source didn't say" a
// posting with no field at all gets. A guess would be worse than a gap: a
// filter that keeps contract roles must not drop a posting because it read
// "Permanent" as full-time.

/** @typedef {'full_time'|'part_time'|'contract'|'temporary'|'internship'} EmploymentType */

/**
 * Every value `employmentType` can take, most specific first. When a source
 * states more than one ("Full-time Contract", "Part-time, Temporary"), the
 * first one in this order wins: a full-time contract is a contract to someone
 * looking for (or avoiding) contracts, and the hours are the less specific
 * fact. The order is also the order the values are listed in messages.
 * @type {readonly EmploymentType[]}
 */
export const EMPLOYMENT_TYPES = Object.freeze(['internship', 'temporary', 'contract', 'part_time', 'full_time']);

// A term right after a negation ("Non-Contract", "No contractors", "Not a
// contract role", "Without freelancers") states the opposite of the type, so it
// does not count. Only the term the negation precedes is skipped: "Full-time,
// non-contract" still reads as full_time. Applied to the folded text, where
// "Non-Contract" has become "non contract".
//
// The negations of the other languages sources write in are listed too
// ("nicht befristet", "sans stage", "senza stage", "geen stagiair", "bez
// stazu", "ikke midlertidig"), each optionally followed by a small article or
// "de" ("pas de stage", "ohne ein Praktikum", "inte ett tillfälligt jobb").
// Swedish "icke" and "ej" are the formal "inte": "icke tidsbegränsad
// anställning", "ej tidsbegränsade anställningar". A form of "to be" may
// sit between the negation and the term: "som inte är tidsbegränsade", "que
// no son temporales", "che non è temporaneo", "nie jest tymczasowa".
const NEGATION = '(?:non|no|not|without|nicht|kein|keine|keinen|ohne|sin|sans|pas|senza|niet|geen|zonder|inte|icke|ej|ikke|utan|bez|nie|nao|sem)';
const COPULA = '(?:is|are|ist|sind|es|son|est|sont|e|sono|sao|ar|er|zijn|jest|sa)';
const ARTICLE = '(?:an?|de|d|ein|eine|einen|un|una|um|uma|een|en|ett|et)';
const NOT_NEGATED = String.raw`(?<!\b${NEGATION}(?: ${COPULA})?(?: ${ARTICLE})? )`;

/**
 * @param {string} terms - the alternation of whole-word terms for one type.
 * @returns {RegExp}
 */
const termPattern = (terms) => new RegExp(String.raw`${NOT_NEGATED}\b(?:${terms})\b`);

// Each canonical value, with the words that state it. Matched as whole words
// on the folded text (see foldEmploymentText), so "contract" never matches
// inside "contractual obligations" text — the inputs here are short labels, not
// job descriptions, but a label like "Contract-to-hire" still has to work.
/** @type {ReadonlyArray<[EmploymentType, RegExp]>} */
const PATTERNS = [
  ['internship', termPattern([
    'intern|interns|internship|internships',
    // de, es, fr, it, pt, nl, sv/da, pl (accent-folded, see foldEmploymentText)
    'praktikum|praktikant|praktikantin|praktika|pflichtpraktikum|practicas|practica|becario|becaria|pasante|stagiaire|stagiaires',
    'tirocinio|tirocinante|stagista|estagio|estagiario|estagiaria|stagiair|stagiaire|praktik|praktikplats|praktyka|praktyki|staz|stazysta|stage',
  ].join('|'))],
  // An adjective agrees with the noun it describes, so its inflected forms are
  // listed too: "Befristeter Vertrag", "Posizione temporanea", "Contratos
  // temporales", "Tijdelijke baan", "Tillfälligt jobb".
  ['temporary', termPattern([
    'temporary|temp|fixed term|short term|seasonal',
    'befristet(?:e[mnrs]?)?|zeitarbeit|zeitlich begrenzt(?:e[mnrs]?)?|saisonarbeit|saisonal(?:e[mnrs]?)?|aushilfe',
    'temporal(?:es)?|temporada|plazo fijo|duracion determinada|eventual(?:es)?',
    'temporaires?|interimaires?|interim|saisonni(?:er|ere)s?|cdd|duree determinee',
    'tempo determinato|temporane[oaie]|stagional[ei]',
    'temporari[oa]s?|prazo determinado|termo certo|sazona(?:l|is)',
    'tijdelijke?|bepaalde tijd|seizoenswerk',
    'tidsbegransa(?:d|t|de)|tidsbegr(?:ae|e)nse(?:t|de)|visstid|tillfallig[at]?|sasongsarbete|midlertidig[et]?',
    'czas okreslony|tymczasow(?:a|e|y|ej|ego|emu|ych|ym|ymi)|sezonow(?:a|e|y|ej|ego|emu|ych|ym|ymi)',
  ].join('|'))],
  ['contract', termPattern([
    'contract|contractor|contractors|contracts|freelance|freelancer|freelancers|freelancing',
    'freiberuflich|freiberufler|freiberuflerin|werkvertrag|honorarbasis|projektbasis',
    'autonomo|contratista|por obra|por proyecto',
    'independant|prestataire|freelances',
    'libero professionista|partita iva|collaborazione',
    'prestador de servicos|pj',
    'zzp|zzper|opdrachtbasis',
    'frilans|konsultuppdrag|uppdrag|konsult',
    'kontrakt|b2b|umowa zlecenie|zlecenie|umowa o dzielo',
  ].join('|'))],
  ['part_time', termPattern([
    'part time|parttime',
    'teilzeit',
    'tiempo parcial|media jornada|jornada parcial|jornada reducida',
    'temps partiel|mi temps',
    'tempo parziale|part time',
    'meio periodo|meio expediente|tempo parcial',
    'deeltijd|deeltijds',
    'deltid|deltidsanstallning',
    'niepelny etat|polowa etatu|pol etatu|czesc etatu',
  ].join('|'))],
  ['full_time', termPattern([
    'full time|fulltime',
    'vollzeit',
    'tiempo completo|jornada completa|jornada total',
    'temps plein|temps complet',
    'tempo pieno|tempo integral|periodo integral|tempo completo',
    'voltijd|voltijds',
    'heltid|heltidsanstallning|fuldtid',
    'pelny etat|caly etat',
  ].join('|'))],
];

// A contract the label calls permanent ("Permanent contract", "Open-ended
// contract", Dutch "Vast contract" and "Contract voor onbepaalde tijd") is an
// employee's agreement named by its term. It says what "Permanent" alone says,
// so the phrase is dropped before the types are read and its "contract" never
// counts as the contractor arrangement; hours stated beside it still do. The
// words have to sit together, joined by spaces, hyphens or underscores:
// "Permanent / Contract" offers two types, and "Non-permanent contract" is not
// a permanent one, however "non" is joined to it ("Non - permanent").
const JOIN = String.raw`[\s_-]+`;
const PERMANENT_CONTRACT = new RegExp(
  String.raw`(?<![a-z0-9]|\bno[nt]${JOIN})`
  + String.raw`(?:(?:permanent|indefinite|open${JOIN}ended|unlimited|vast)${JOIN}(?:employment${JOIN})?contracts?`
  + String.raw`|contract${JOIN}voor${JOIN}onbepaalde${JOIN}tijd)(?![a-z0-9])`,
  'g',
);

/**
 * Fold a raw label into lower-case, accent-free words: split camelCase ("PartTime" →
 * "part time"), drop a permanent contract (see PERMANENT_CONTRACT), and turn `-`,
 * `_`, `/`, `,` and other punctuation into spaces.
 * @param {string} raw
 * @returns {string}
 */
function foldEmploymentText(raw) {
  return raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    // Accents are dropped so "Prácticas", "Estágio" and "Praktikplatz" read as
    // the plain words the vocabulary lists. Letters with no decomposition are
    // spelled out the way each language does.
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/ß/g, 'ss')
    .replace(/ł/g, 'l')
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .replace(PERMANENT_CONTRACT, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Normalize a source's employment-type label (or list of labels) to one
 * canonical value.
 *
 * Accepts a string or an array of strings (schema.org JSON-LD allows both).
 * Already-canonical values pass through unchanged, so calling it twice is
 * safe: scan.mjs normalizes again what a local parser emitted raw.
 *
 * @example
 *   normalizeEmploymentType('Contractor')   // 'contract'   (Himalayas)
 *   normalizeEmploymentType('PartTime')     // 'part_time'  (Ashby)
 *   normalizeEmploymentType('Full-Time')    // 'full_time'  (We Work Remotely)
 *   normalizeEmploymentType('freelance')    // 'contract'   (Remotive)
 *   normalizeEmploymentType('Fixed-Term')   // 'temporary'  (Lever)
 *   normalizeEmploymentType('Full-time Contract') // 'contract'
 *   normalizeEmploymentType('Permanent')    // undefined — states the term, not the type
 *   normalizeEmploymentType('Permanent contract') // undefined — the same term, not a contractor
 *   normalizeEmploymentType('Non-Contract') // undefined — a negated type is not that type
 *
 * @param {unknown} raw - the source's value: a label, an array of labels, or anything else.
 * @returns {EmploymentType | undefined} the canonical value, or undefined when
 *   the input is empty, not a string, or names no type this module knows.
 */
export function normalizeEmploymentType(raw) {
  const labels = Array.isArray(raw) ? raw : [raw];
  // Each label is read on its own, so a negation in one ("ej") never reaches
  // the next ("full_time"); the type order still decides between them.
  const texts = labels
    .filter((v) => typeof v === 'string' && v.trim() !== '')
    .map((v) => foldEmploymentText(/** @type {string} */ (v)))
    .filter(Boolean);
  for (const [type, pattern] of PATTERNS) {
    if (texts.some((text) => pattern.test(text))) return type;
  }
  return undefined;
}

/**
 * `{ employmentType }` when `raw` normalizes to a known type, else `{}`: spread
 * into a Job literal so the key is absent, not `undefined`, when the source
 * didn't say (`...employmentTypeField(j.employmentType)`).
 * @param {unknown} raw - the source's value, as for {@link normalizeEmploymentType}.
 * @returns {{ employmentType?: EmploymentType }}
 */
export function employmentTypeField(raw) {
  const employmentType = normalizeEmploymentType(raw);
  return employmentType ? { employmentType } : {};
}

/**
 * Whether `value` is one of {@link EMPLOYMENT_TYPES}, exactly as written.
 * Used to validate config, where a near miss ("contractor", "part-time") must
 * be reported rather than normalized silently.
 * @param {unknown} value
 * @returns {value is EmploymentType}
 */
export function isEmploymentType(value) {
  return typeof value === 'string' && /** @type {readonly string[]} */ (EMPLOYMENT_TYPES).includes(value);
}

/**
 * @typedef {object} EmploymentTypeFilterConfig
 * @property {ReadonlySet<EmploymentType>} allow  The types a posting may have.
 * @property {boolean} includeUnknown  Whether a posting whose source states no
 *   type passes. Default true.
 */

/**
 * Parse portals.yml's `employment_type_filter` block. The one reading of it,
 * shared by scan.mjs (which exits on an error before any network call) and
 * validate-portals.mjs (which reports it), so the two cannot disagree about
 * what is valid.
 *
 *   employment_type_filter:
 *     allow: [contract, part_time]   # required, non-empty, values from EMPLOYMENT_TYPES
 *     include_unknown: true          # optional, default true
 *
 * A value outside EMPLOYMENT_TYPES is an error rather than a warning: a typo
 * such as "contractor" would otherwise leave `allow` narrower than written and
 * drop every contract posting while the config looks right.
 *
 * @param {unknown} block - the raw `employment_type_filter` value.
 * @returns {EmploymentTypeFilterConfig | null} null when the block is absent.
 * @throws {Error} with a message naming the offending key when the block is malformed.
 */
export function parseEmploymentTypeFilterConfig(block) {
  if (block === undefined || block === null) return null;
  if (typeof block !== 'object' || Array.isArray(block)) {
    throw new Error('employment_type_filter must be an object with an `allow` list');
  }
  const cfg = /** @type {Record<string, unknown>} */ (block);
  for (const key of Object.keys(cfg)) {
    if (key !== 'allow' && key !== 'include_unknown') {
      throw new Error(`employment_type_filter: unknown key "${key}" (expected allow, include_unknown)`);
    }
  }
  const { allow, include_unknown: includeUnknown } = cfg;
  if (!Array.isArray(allow) || allow.length === 0) {
    throw new Error(`employment_type_filter.allow must be a non-empty list of: ${EMPLOYMENT_TYPES.join(', ')}`);
  }
  const bad = allow.filter((v) => !isEmploymentType(v));
  if (bad.length > 0) {
    const hints = bad.map((v) => {
      const near = normalizeEmploymentType(v);
      return near ? `${JSON.stringify(v)} (did you mean "${near}"?)` : JSON.stringify(v);
    });
    throw new Error(`employment_type_filter.allow has unknown value(s) ${hints.join(', ')}; expected: ${EMPLOYMENT_TYPES.join(', ')}`);
  }
  if (includeUnknown !== undefined && typeof includeUnknown !== 'boolean') {
    throw new Error('employment_type_filter.include_unknown must be true or false');
  }
  return {
    allow: new Set(/** @type {EmploymentType[]} */ (allow)),
    includeUnknown: includeUnknown !== false,
  };
}
