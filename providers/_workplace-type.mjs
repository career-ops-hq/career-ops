// @ts-check
/**
 * Labels in the languages European boards write, as a whole label after
 * folding (see foldLabel). Whole labels only, like the English ones: a longer
 * phrase ("Homeoffice nach Absprache", "Remote - Worldwide") states more than
 * the arrangement and stays undefined.
 * @type {Readonly<Record<'remote' | 'hybrid' | 'onsite', ReadonlySet<string>>>}
 */
const LOCALIZED_LABELS = Object.freeze({
  remote: new Set([
    // de
    'homeoffice', 'home office', 'telearbeit', 'komplett remote', 'voll remote', '100 remote', '100 homeoffice', 'mobiles arbeiten',
    // es, pt
    'remoto', 'trabajo remoto', '100 remoto', 'teletrabajo', 'teletrabalho', 'trabalho remoto', 'totalmente remoto', 'trabalho a distancia',
    // fr
    'teletravail', 'travail a distance', 'a distance', '100 teletravail', '100 a distance', 'full remote', 'en teletravail',
    // it
    'da remoto', 'lavoro da remoto', '100 da remoto', 'smart working', 'lavoro agile',
    // nl
    'thuiswerk', 'thuiswerken', 'op afstand', 'volledig thuiswerk', 'werken op afstand',
    // sv
    'distans', 'distansarbete', 'hemarbete', 'arbete pa distans', 'helt pa distans',
    // pl
    'zdalnie', 'zdalna', 'praca zdalna', 'praca zdalna 100', 'w pelni zdalnie',
  ]),
  hybrid: new Set([
    'hybride', 'hybrid arbeiten', 'teilweise homeoffice', 'teilweise remote', 'hybrides arbeiten', 'hybrides modell',
    'hibrido', 'hibrida', 'semipresencial', 'semi presencial', 'parcialmente remoto', 'teletrabajo parcial', 'modelo hibrido', 'trabalho hibrido',
    'teletravail partiel', 'modele hybride', 'partiellement a distance', 'mode hybride',
    'ibrido', 'ibrida', 'lavoro ibrido', 'parzialmente da remoto', 'modalita ibrida',
    'hybride werken', 'gedeeltelijk thuiswerk', 'deels thuiswerken', 'hybride werkwijze',
    'hybridarbete', 'delvis distans', 'delvis hemarbete',
    'hybrydowa', 'hybrydowo', 'praca hybrydowa', 'tryb hybrydowy',
  ]),
  onsite: new Set([
    'vor ort', 'im buro', 'vor ort im buro', 'prasenz', 'praesenz', 'prasenzarbeit', 'buro',
    'presencial', 'presenciais', 'trabajo presencial', 'trabalho presencial', 'en el centro',
    'sur site', 'sur place', 'presentiel', 'en presentiel', 'travail sur site',
    'in sede', 'in presenza', 'presenza', 'lavoro in sede',
    'op locatie', 'op kantoor', 'kantoor', 'op locatie werken',
    'pa plats', 'pa kontoret', 'pa arbetsplatsen', 'kontoret',
    'stacjonarnie', 'stacjonarna', 'praca stacjonarna', 'w biurze',
  ]),
});

/**
 * Lower-case, accent-free, punctuation-free form of a label, so "Télétravail",
 * "Home-Office" and "100% Remoto" meet the list above as "teletravail", "home
 * office" and "100 remoto". "sv" labels fold "å/ä" to "a" and "ö" to "o".
 * @param {string} s
 * @returns {string}
 */
function foldLabel(s) {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/ß/g, 'ss')
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Normalize dedicated workplaceType field to 'remote' | 'hybrid' | 'onsite'.
 * Trims + lowercases; maps 'on-site'/'onsite'/'on site'/'on_site'/'in office' -> 'onsite'. The whole-label
 * wording of German, Spanish, French, Italian, Portuguese, Dutch, Swedish and
 * Polish boards ("Homeoffice", "Télétravail", "Híbrido", "Vor Ort") maps the
 * same way. Anything else (blank, 'unspecified', unknown) returns undefined.
 *
 * @param {unknown} val
 * @returns {'remote' | 'hybrid' | 'onsite' | undefined}
 */
export function normalizeWorkplaceType(val) {
  if (typeof val !== 'string') return undefined;
  const s = val.trim().toLowerCase();
  if (s === 'remote') return 'remote';
  if (s === 'hybrid') return 'hybrid';
  if (s === 'onsite' || s === 'on-site') return 'onsite';
  const folded = foldLabel(s);
  if (folded === 'on site' || folded === 'in office') return 'onsite';
  for (const kind of /** @type {const} */ (['remote', 'hybrid', 'onsite'])) {
    if (LOCALIZED_LABELS[kind].has(folded)) return kind;
  }
  return undefined;
}

/**
 * Returns `{ workplaceType }` when valid, or `{}` when omitted.
 * Allows object literals in providers to spread it in one line without reindenting.
 *
 * @param {unknown} val
 * @returns {{ workplaceType: 'remote' | 'hybrid' | 'onsite' } | {}}
 */
export function workplaceField(val) {
  const wt = normalizeWorkplaceType(val);
  return wt ? { workplaceType: wt } : {};
}
