// title-keywords.mjs — one definition of how a `title_filter` keyword matches a
// job title, imported by every path that filters titles.
//
// It lives in its own module because there are two such paths and they must not
// drift: scan.mjs (the main pipeline) and openrouter-runner.mjs (the no-Claude
// path, which deliberately does not import scan.mjs because scan.mjs creates
// data/ at import time). Same reason user-agent.mjs and profile-language.mjs
// are separate modules rather than exports of a bigger one.
//
// The repo has already paid for a mirror once: tests/profile-keywords-parity
// exists because web/ carries a copy of the keyword logic and the copy was
// wrong. A second copy of THIS logic would repeat that, so there is one.

import { foldNonDecomposingLatin } from './lib/ascii-fold.mjs';

// Opt-in whole-word matching for a keyword too long to get it automatically.
// Chosen over widening the 2-3 char rule to every single-word keyword, because
// the right-hand boundary is exactly what a NEGATIVE usually wants to keep:
// "crypto" is meant to catch "Cryptocurrency" and "fellows" to catch
// "Fellowship", and anchoring the whole list would silently stop both. So the
// list says which entries want it, one entry at a time.
//
// The prefix cannot collide with a real keyword: a job title never contains a
// colon-suffixed "word", and an entry is one keyword, not a sentence.
export const WORD_PREFIX = 'word:';

// `stem:` is the other half of the same question, and it exists because the two
// halves are NOT the same setting seen from two sides.
//
// `word:agent` says "agent, and nothing longer" — it rejects Agentforce.
// `stem:agent` says "a word that STARTS with agent" — it keeps Agentforce and
// Agentic, and drops Reagents, where the keyword lands mid-word.
// A bare `agent`, today's default, keeps all three.
//
// So a plain substring is not "the loose option"; it is two loosenesses at once,
// and only one of them is usually wanted. `stem:` lets an entry ask for the one
// it means. Under today's substring default that is already a narrowing rather
// than a no-op: it is what separates Agentforce from Reagents (#3103).
export const STEM_PREFIX = 'stem:';

function escapeForRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// One definition of "inside a word", used by BOTH branches below. Anything else
// reintroduces, inside this module, exactly the drift the module exists to
// prevent: the acronym branch used ASCII \b while the `word:` branch had been
// made Unicode-aware, so `vp` still matched inside an accented word.
//
// String.raw, not a plain template literal: `\p` is not a recognised string
// escape, so an ordinary template drops the backslash and the class degenerates
// to the literal characters p, {, L, } — no error, and the anchor is simply off.
//
// Han, Hiragana, Katakana and Hangul are letters to \p{L}, but those scripts
// glue a Latin acronym straight onto the next word ("AI全栈工程师", "AIエンジニア",
// "AI엔지니어" — all "AI engineer"), so a CJK character next to a keyword is a
// word EDGE, not a continuation: `ai` must match them exactly as it matches
// "AI Engineer".
const WORD_CHAR = String.raw`(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{M}\p{N}_])`;
const anchoredPattern = (body) => new RegExp(`(?<!${WORD_CHAR})${body}(?!${WORD_CHAR})`, 'u');
// Same left boundary, no right one: the keyword must start a word, and the word
// may continue past it.
const stemPattern = (body) => new RegExp(`(?<!${WORD_CHAR})${body}`, 'u');

// `word:` and `stem:` mean the same thing wherever a keyword list is matched
// against text, so their handling lives here once rather than being copied into
// each compiler — the drift this module exists to prevent. Returns a matcher
// when `kw` carries a recognised prefix, or null when it is an ordinary keyword
// the caller compiles its own way (the title filter auto-anchors short
// acronyms and falls back to substring; the content filter goes straight to
// substring — see #3103, #3274).
//
// Explicit alphanumeric lookarounds rather than \b, because \b's meaning
// depends on the characters at the keyword's own edges: for `word:c++` a
// trailing \b would sit after "+" and assert the opposite of the intent.
// WORD_CHAR rather than [a-z0-9_]: an ASCII-only lookaround treats every
// accented letter as a separator, so `word:intern` matched inside "preintern"
// spelled with an accent and vetoed exactly the international titles this
// prefix exists to protect. \p{M} covers combining marks, so a decomposed "é"
// does not split a word either.
function compilePrefixedKeyword(kw) {
  if (kw.startsWith(WORD_PREFIX)) {
    const bare = stripGenderMarkers(kw.slice(WORD_PREFIX.length)).trim();
    // A bare `word:` is a config typo. Matching NOTHING is the safe reading: as
    // a positive it simply contributes no match, while the alternative — an
    // empty pattern matching everything — would veto an entire scan from one
    // stray colon. Same trade as the "C++" note on scan.mjs's AND_SEPARATOR:
    // prefer a silent drop of one entry over a silent flood.
    if (!bare) return () => false;
    const re = anchoredPattern(genderedBody(bare, { lastWord: true }));
    return (lower) => re.test(stripGenderMarkers(lower));
  }
  if (kw.startsWith(STEM_PREFIX)) {
    const bare = stripGenderMarkers(kw.slice(STEM_PREFIX.length)).trim();
    // Same reading as a bare `word:`: a stray prefix with nothing after it is a
    // typo, and matching nothing is the safe half of that trade.
    if (!bare) return () => false;
    const re = stemPattern(genderedBody(bare, { lastWord: true }));
    return (lower) => re.test(stripGenderMarkers(lower));
  }
  return null;
}

/**
 * Compile a lowercased keyword into a matcher.
 *
 * Short all-letter acronyms (2-3 chars: cfo, coo, sdr, bdr, gsi…) match on WORD
 * BOUNDARIES so "COO" does not match "Coordinator". A `word:` prefix asks for
 * the same treatment explicitly, at any length: `word:intern` rejects
 * "Operations Intern" and leaves "Internal Tools" and "International
 * Partnerships Manager" alone. Multi-word phrases and keywords containing
 * non-letters (".NET", "SAP ", "L&D") keep fast, permissive substring matching.
 *
 * @param {string} kw - already trimmed and lowercased.
 * @returns {(lower: string) => boolean}
 */
// Fold diacritics so a keyword and a title compare equal regardless of accents.
// Spanish/Portuguese boards routinely publish titles in UPPERCASE WITHOUT
// accents ("TECNICO CONTROL DE PRODUCCION") while portals.yml is written with
// them ("Producción"); with toLowerCase() alone they never match, and every
// such posting is silently counted as filtered_title. BOTH sides are folded,
// so the comparison stays symmetric.
// Not asciiFold(): that one deletes everything outside [a-z0-9] (".NET",
// "L&D"), and here those characters are part of the keyword. Its table of
// letters that have no combining mark to strip is shared, though: "YAZILIM"
// lowercases to "yazilim" while "Yazılım" keeps its dotless ı, so without the
// table one Turkish word is two keywords. Expects lowercased text.
export function foldAccents(s) {
  return foldNonDecomposingLatin(String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
}

// Lowercase, fold accents and collapse whitespace runs. Boards ship titles
// with no-break spaces and doubled spaces ("Product\u00a0Manager"), and a
// multi-word keyword is a substring test, so without the collapse the
// positive "product manager" missed and the negative "sales engineer" let
// the posting through.
export function foldTitle(s) {
  return foldAccents(String(s ?? '').normalize('NFC').toLowerCase()).replace(/\s+/g, ' ');
}

/**
 * Strip gender-inclusive markers that survive the accent fold: the interpunct
 * form "Chargé·e" and the parenthesized form "Chargé(e)". Applied to both the
 * keyword and the title so both sides agree.
 * @param {string} s
 */
export function stripGenderMarkers(s) {
  // Both singular and plural inclusive markers: "Chargé·e" / "Chargé·es" and
  // "Chargé(e)" / "Chargé(e)s" collapse to the plain stem. The gender letter is
  // required after the interpunct so unrelated separators are left intact, and
  // the marker must sit at a real word boundary — not before a hyphen, so
  // "·e-commerce" is preserved and still matches a negative "word:e-commerce".
  return s.replace(/\u00b7es?\b(?!-)/g, '').replace(/\(e\)s?/g, '');
}

/**
 * Build the escaped, gender-suffixed pattern body for a folded keyword. A word
 * that ends in a single "e" (folded from an accented -é stem) may take an
 * optional feminine suffix "e"/"es"; words ending in "ee" (like "musee" from
 * "musée") stay exact so a negative "musée" never matches the "muse" inside
 * "amusement". When `lastWord` is true the final word gets the suffix too —
 * needed for the boundary-anchored `word:`/`stem:` prefixed matchers, which
 * otherwise reject "Chargée de projets" because of the trailing "s".
 *
 * @param {string} foldedKw
 * @param {{lastWord?: boolean}} [opts]
 * @returns {string}
 */
function genderedBody(foldedKw, { lastWord = false } = {}) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = foldedKw.split(' ');
  return parts.map((word, i) => {
    const escWord = esc(word);
    const isLast = i === parts.length - 1;
    if (i < parts.length - 1) {
      if (word.endsWith('e') && !word.endsWith('ee')) return `${escWord}(?:e|es)?`;
      return escWord;
    }
    // Final word: allow the feminine suffix when the stem ends in a single "e"
    // (folded from -é). No plural "s" is added — the whole-word default
    // intentionally drops noun plurals (domain-filter contract), and marker
    // normalization is all the prefixed path needs (#7433 finding 3).
    if (isLast && lastWord) {
      if (word.endsWith('e') && !word.endsWith('ee')) return `${escWord}(?:e|es)?`;
      return escWord;
    }
    return escWord;
  }).join(' ');
}

/**
 * Build a substring matcher for a folded keyword that also accepts French
 * feminine gender forms of words ending in -é. E.g. the keyword "chargé de
 * projet" (folded "charge de projet") also matches "chargée/chargées de
 * projets". Ordinary words like "musée" (folded "musee") are left exact.
 *
 * @param {string} foldedKw
 * @returns {RegExp}
 */
function genderedSubstringPattern(foldedKw) {
  return new RegExp(genderedBody(foldedKw));
}

export function compileKeyword(kw) {
  const markerless = stripGenderMarkers(kw);
  // A keyword that collapses to empty or whitespace (e.g. "(e)") must not
  // become an empty pattern that matches everything — return a matcher that
  // rejects all titles.
  if (!markerless.trim()) return () => false;
  const prefixed = compilePrefixedKeyword(markerless);
  if (prefixed) {
    return (lower) => prefixed(stripGenderMarkers(lower));
  }
  if (/^[a-z]{2,3}$/.test(markerless)) {
    // The same boundary as above, not \b: \b is ASCII-only, so "vp" matched
    // inside an accented word while `word:vp` did not. Two spellings of one
    // rule in one file is the drift this module was extracted to end.
    const re = anchoredPattern(markerless);
    return (lower) => re.test(stripGenderMarkers(lower));
  }
  const re = genderedSubstringPattern(markerless);
  return (lower) => re.test(stripGenderMarkers(lower));
}

/**
 * Compile a lowercased `content_filter` keyword into a matcher.
 *
 * `content_filter` matches against the job DESCRIPTION, not the title, and its
 * default has always been a plain case-insensitive substring. That default is
 * why a bare negative `java` rejects every posting that merely mentions
 * "JavaScript", and `ios` rejects "curiosity" (#3274). Flipping the default is
 * a breaking change for every configured install — the same conclusion #3103
 * reached for `title_filter` — so the fix is opt-in: a `word:` or `stem:`
 * prefix asks for boundary-anchored matching on that one entry (identical
 * semantics to the title filter), and every other entry keeps the substring
 * behaviour byte-for-byte.
 *
 * Unlike compileKeyword(), there is no automatic anchoring of short keywords.
 * The title filter anchors 2-3 letter acronyms because "COO" inside
 * "Coordinator" is always wrong; a 2-3 letter run inside a paragraph of
 * description prose is routinely intended ("aws", "gcp", "sql", "go").
 *
 * @param {string} kw - already trimmed and lowercased.
 * @returns {(lower: string) => boolean}
 */
export function compileContentKeyword(kw) {
  // Content keywords arrive lowercased but not accent-folded (scan.mjs's
  // normalizeKeywordList; content matching is lowercase substring with no
  // accent folding by design). Strip gender markers so "word:charge(e)"
  // matches the stripped description "charge".
  const markerless = stripGenderMarkers(kw);
  // A keyword that collapses to empty or whitespace (e.g. "(e)") must not
  // become an empty pattern that matches everything.
  if (!markerless.trim()) return () => false;
  const prefixed = compilePrefixedKeyword(markerless);
  if (prefixed) return prefixed;
  return (lower) => stripGenderMarkers(lower).includes(markerless);
}

// content_filter trait matching (#6020): see the "Trait matching" header in
// scan.mjs for the semantics. Kept here so validate-portals.mjs can count
// distinct traits without importing scan.mjs, which imports it.
//
// JD text spells hyphenated words with typographic hyphens and soft hyphens,
// which foldTitle leaves in place. The en dash (U+2013) is left alone: in JD
// prose it separates ranges and clauses, not compound words.
export function foldContentText(text) {
  return foldTitle(String(text ?? '').replace(/[\u2010-\u2012]/g, '-').replace(/\u00AD/g, ''));
}

const TRAIT_ALTERNATIVE_SEPARATOR = /\s+\|\s+/;

// A bare `word:` or `stem:` compiles to a matcher that never matches (see
// compilePrefixedKeyword). In an any-one list that is a harmless no-op, but a
// trait counts toward min_match, so an unmatchable one would make every
// posting fail. Such an alternative is dropped instead, and a trait left with
// none is not counted, so the min_match range check reports the typo.
const isBarePrefix = (folded) => [WORD_PREFIX, STEM_PREFIX]
  .some(prefix => folded.startsWith(prefix) && !folded.slice(prefix.length).trim());

// Compile a trait list: trimmed, case-insensitively deduplicated (first
// spelling kept), each entry split into its " | " alternatives. Returns
// [{ original, match(foldedText) }]. Tolerates a bare string like
// normalizeKeywordList does; non-string and empty entries are dropped.
export function compileContentTraits(value) {
  if (value == null) return [];
  const list = Array.isArray(value) ? value : [value];
  const seen = new Set();
  const traits = [];
  for (const entry of list) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    const original = entry.trim();
    const key = foldContentText(original);
    if (seen.has(key)) continue;
    seen.add(key);
    const alternatives = original.split(TRAIT_ALTERNATIVE_SEPARATOR)
      .map(part => foldContentText(part).trim())
      .filter(part => part && !isBarePrefix(part))
      .map(compileContentKeyword);
    if (alternatives.length === 0) continue;
    traits.push({ original, match: (folded) => alternatives.some(m => m(folded)) });
  }
  return traits;
}

// A negative entry may name exceptions: "alert unless manager | director".
// The entry vetoes a title only when none of the exception terms is present,
// so "Alert Tuning Manager" passes while "AML Alert Analyst" is still dropped.
// Each side keeps compileKeyword's rule (`word:`, `stem:`, short acronyms).
// An old build reads the whole entry as one substring that no title contains,
// so the entry fails open there rather than vetoing too much.
export const UNLESS_SEPARATOR = /\s+unless\s+/;

/**
 * Compile one `title_filter.negative` entry into a matcher.
 *
 * @param {string} kw - already trimmed and lowercased.
 * @returns {(lower: string) => boolean} true when the entry vetoes the title.
 */
export function compileNegativeKeyword(kw) {
  const parts = kw.split(UNLESS_SEPARATOR);
  if (parts.length !== 2 || !parts[0].trim()) return compileKeyword(kw);
  const veto = compileKeyword(parts[0].trim());
  const exceptions = parts[1].split('|').map(t => t.trim()).filter(Boolean).map(compileKeyword);
  if (exceptions.length === 0) return veto;
  return (lower) => veto(lower) && !exceptions.some(m => m(lower));
}

// An AND-group: " + " (whitespace-delimited) between terms means EVERY term
// must appear in the title, in any order. `title_filter.positive` is otherwise
// matched by compileKeyword — a plain substring, EXCEPT for a 2-3 letter
// keyword ("AI", "ML", "VP") or a `word:`-prefixed one, both of which are
// anchored so they cannot hit inside another word. Either way an entry
// expresses one exact spelling and nothing else, and real titles vary in
// separator and word order:
//
//   "Director of Engineering" misses  Director - Software Engineering
//                                     Director Engineering (Mobile Platform)
//                                     Senior Director, Platform Engineering
//
// The combinations are {level} x {, - of none} x {optional domain word}: no
// hand-maintained list of literal spellings converges, and every miss is
// silent — the summary reports one "filtered by title" count that cannot tell
// a well-tuned filter from a leaking one (#2544).
//
// The separator REQUIRES surrounding whitespace on purpose. A bare split('+')
// would turn the perfectly ordinary keyword "C++" into "c", which matches
// almost every title — trading a silent drop for a silent flood.
// Exported because a caller that must reason about the TERMS of a group — the
// dead-positive guard in tests/title-filter-word-prefix.test.mjs — has to split
// them exactly as this file does, and a second copy of the rule is the drift
// this module was extracted to end.
export const AND_SEPARATOR = /\s+\+\s+/;

/**
 * Compile one `positive` entry into a matcher.
 *
 * Entries without " + " keep their exact previous behaviour, so existing
 * configs are unaffected.
 *
 * @param {string} keyword - already trimmed and lowercased.
 * @returns {(lower: string) => boolean}
 */
export function compilePositiveKeyword(keyword) {
  // Each term keeps compileKeyword's own rule, so a short term like "vp" is
  // still matched on a word boundary and cannot hit "vp" inside another word.
  return compileAndGroup(keyword, compileKeyword);
}

// The " + " split, separated from the per-term rule because there are now two
// kinds of keyword that share the group syntax and disagree only about how a
// single term matches: a `title_filter.positive` entry (compileKeyword) and a
// `domain_filter` entry (compileDomainKeyword, below). Reimplementing the split
// for the second one is the drift this module exists to prevent, and leaving it
// out is worse than it looks: a user who learned " + " on title_filter and
// tried it on domain_filter would get an entry that silently never matches,
// which in a board gate costs an entire board rather than one row.
function compileAndGroup(keyword, compileTerm) {
  if (!AND_SEPARATOR.test(keyword)) return compileTerm(keyword);
  const terms = keyword.split(AND_SEPARATOR).map(t => t.trim()).filter(Boolean);
  if (terms.length === 0) return compileTerm(keyword);
  const matchers = terms.map(compileTerm);
  return (lower) => matchers.every(m => m(lower));
}

// Normalize defensively: a malformed keyword list (a null, numeric, or
// otherwise non-string entry in the YAML) must not crash the scan via
// k.toLowerCase(). Shared by both builders below — a second copy is how a
// null entry ends up crashing one scanner and not the other.
function normalizeKeywords(arr, compile) {
  return (Array.isArray(arr) ? arr : [])
    .filter(k => typeof k === 'string')
    .map(k => foldTitle(k).trim())
    .filter(k => k.length > 0)
    .map(compile);
}

/**
 * Compile one `domain_filter` entry into a matcher.
 *
 * A domain keyword answers a different question from a title keyword — "is this
 * employer in my industry" rather than "is this the right role" — and it is
 * read at a different granularity: the board gate in scan-ats-full.mjs decides
 * a whole catalogue on one match (#3105). The default differs for that reason.
 *
 * A plain entry here means `word:`. Measured over 546 reverse-sweep postings on
 * 249 boards, a plain substring admitted 32 boards of which 28 were junk, and
 * 25 of those came from `defi` landing inside a longer word. What the junk has
 * in common is that the domain term STARTS that word, so only the right-hand
 * anchor closes it:
 *
 *   defi   -> Deficiência, Defiance, Software Defined, Product Definition
 *   solana -> Solanaceae          crypto -> Cryptography
 *
 * `stem:` reaches exactly one of those (Indefinido, where the term lands
 * mid-word) and is the wrong default here, notwithstanding the "a domain list
 * is a list of stems by nature" reasoning on #3105 that this corrects: the
 * 4/7 split re-measured on #3297 is the same finding from the title side.
 *
 * The asymmetry is what settles it. A false positive admits an entire
 * catalogue while a false negative costs one board, and the run summary counts
 * skipped boards, so the loose direction is the one that fails silently.
 *
 * `word:` charges for that, and the charge is a real one: it drops "Digital
 * AssetS", "Smart ContractS" and "CryptoCURRENCY", which are genuine finds
 * rather than noise. An entry that needs a longer form asks for it with
 * `stem:`, one entry at a time, the way `title_filter` asks for the opposite —
 * and `stem:digital asset` carries no junk risk, because no unrelated word
 * begins with it. Both prefixes are honoured here, so the vocabulary a user
 * learned on title_filter is the same one; only which end of it is free
 * changes.
 *
 * @param {string} kw - already trimmed and lowercased.
 * @returns {(lower: string) => boolean}
 */
export function compileDomainKeyword(kw) {
  return compileAndGroup(kw, compileDomainTerm);
}

function compileDomainTerm(term) {
  if (term.startsWith(WORD_PREFIX) || term.startsWith(STEM_PREFIX)) return compileKeyword(term);
  // Delegated rather than pattern-matched here on purpose: what `word:` MEANS
  // is defined once, above, including the lookarounds that make it Unicode-safe
  // (the whole reason "Deficiência" is a case this has to get right). This is a
  // statement about which default a domain keyword gets, not a second
  // implementation of the anchor. It also subsumes the 2-3 letter acronym rule
  // — `evm` and `dao` were already anchored, and now agree with everything else
  // rather than being an exception a reader has to hold.
  return compileKeyword(WORD_PREFIX + term);
}

/**
 * Indices of `domain_filter` entries with a bare `word:` or `stem:` prefix,
 * alone or as one term of an AND-group (`solana + word:`).
 *
 * Such a term is nonblank, so normalization keeps it, but it compiles to a
 * matcher that never fires: the gate stays ON and drops every complete board.
 * validate-portals.mjs reports these and scan-ats-full.mjs refuses to start on
 * them, so the definition lives here, beside the prefixes it is about.
 *
 * @param {unknown} domainKeywords - the raw `domain_filter` value from portals.yml.
 * @returns {number[]}
 */
export function barePrefixDomainKeywords(domainKeywords) {
  if (!Array.isArray(domainKeywords)) return [];
  const bare = (t) => [WORD_PREFIX, STEM_PREFIX].some((p) => t.startsWith(p) && t.slice(p.length).trim() === '');
  return domainKeywords.flatMap((item, idx) => (
    typeof item === 'string' && item.split(AND_SEPARATOR).map((t) => t.trim().toLowerCase()).some(bare) ? [idx] : []
  ));
}

/**
 * Compile a `domain_filter` list into one predicate, or null when the feature
 * is off.
 *
 * Null rather than an always-true predicate: the gate is opt-in (#3105), and
 * "no domain_filter configured" has to be distinguishable from "configured and
 * everything matches" — the caller reports the gate in its run summary only
 * when it actually ran, and an always-true predicate would make a config typo
 * look like a working gate that happened to admit every board.
 *
 * @param {unknown} domainKeywords - the raw `domain_filter` value from portals.yml.
 * @returns {((title: string) => boolean) | null}
 */
export function buildDomainFilter(domainKeywords) {
  const matchers = normalizeKeywords(domainKeywords, compileDomainKeyword);
  if (matchers.length === 0) return null;
  return (title) => {
    // Folded like the keywords, so an accented posting still matches (#4458).
    const lower = foldTitle(title);
    return matchers.some(m => m(lower));
  };
}

/**
 * Compile a whole `title_filter` into one predicate.
 *
 * This lives here, rather than in scan.mjs beside its main caller, because
 * openrouter-runner.mjs filters titles too and cannot import scan.mjs. It used
 * to keep a second implementation, and the two had drifted in three separate
 * ways: an empty positive list meant "accept everything" here and "reject
 * everything" there, AND-groups worked only here, and a non-string YAML entry
 * was dropped here but coerced into a real keyword there. One shared predicate
 * removes the class rather than those three instances.
 *
 * @param {{positive?: unknown, negative?: unknown}} [titleFilter]
 * @returns {(title: string) => boolean}
 */
export function buildTitleFilter(titleFilter) {
  // AND-groups are a POSITIVE-side feature only. On the negative side an entry
  // is a veto, and " + " there would read as "reject when both appear", which
  // is a different and much easier thing to write as two entries.
  const positive = normalizeKeywords(titleFilter?.positive, compilePositiveKeyword);
  const negative = normalizeKeywords(titleFilter?.negative, compileNegativeKeyword);

  return (title) => {
    // String(), not `title || ''`: openrouter-runner used String(title ?? '')
    // before both paths were merged here, and scan.mjs threw on a truthy
    // non-string. Consolidating on scan.mjs's version would have carried that
    // throw onto a path that never had it, where it aborts jobs.filter and
    // drops a whole company's results for one malformed title.
    const lower = foldTitle(title);
    // An empty positive list is "no positive constraint", not "match nothing":
    // a negative-only title_filter is a legitimate config that rejects a few
    // roles and keeps the rest.
    const hasPositive = positive.length === 0 || positive.some(m => m(lower));
    const hasNegative = negative.some(m => m(lower));
    return hasPositive && !hasNegative;
  };
}
