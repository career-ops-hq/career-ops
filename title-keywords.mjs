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
function compilePrefixedKeyword(kw, { feminine = false } = {}) {
  if (kw.startsWith(WORD_PREFIX)) {
    const bare = kw.slice(WORD_PREFIX.length).trim();
    // A bare `word:` is a config typo. Matching NOTHING is the safe reading: as
    // a positive it simply contributes no match, while the alternative — an
    // empty pattern matching everything — would veto an entire scan from one
    // stray colon. Same trade as the "C++" note on scan.mjs's AND_SEPARATOR:
    // prefer a silent drop of one entry over a silent flood.
    if (!bare) return () => false;
    // A prefixed keyword kept plain substring's reach while the unprefixed one
    // grew the feminine forms, so `word:Directeur` rejected "Directrice
    // financière" that a bare `Directeur` matched. The requested boundary is
    // kept: it now applies to every form of the word (#10390 review).
    const body = (feminine && feminineKeywordPattern(bare)) || escapeForRegExp(bare);
    const re = anchoredPattern(body);
    return (lower) => re.test(lower);
  }
  if (kw.startsWith(STEM_PREFIX)) {
    const bare = kw.slice(STEM_PREFIX.length).trim();
    // Same reading as a bare `word:`: a stray prefix with nothing after it is a
    // typo, and matching nothing is the safe half of that trade.
    if (!bare) return () => false;
    const body = (feminine && feminineKeywordPattern(bare)) || escapeForRegExp(bare);
    const re = stemPattern(body);
    return (lower) => re.test(lower);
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
// Not lib/ascii-fold.mjs: that one deletes everything outside [a-z0-9]
// (spaces, ".NET", "L&D"), and here those characters are part of the keyword.
export function foldAccents(s) {
  return String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Lowercase, fold accents and collapse whitespace runs. Boards ship titles
// with no-break spaces and doubled spaces ("Product\u00a0Manager"), and a
// multi-word keyword is a substring test, so without the collapse the
// positive "product manager" missed and the negative "sales engineer" let
// the posting through.
export function foldTitle(s) {
  return foldAccents(String(s ?? '').toLowerCase()).replace(/\s+/g, ' ');
}

// Inclusive and feminine spellings (#7433). In Quebec, France, Spain, Portugal
// and Germany a title is routinely written in the inclusive form, and the
// feminine form is a different word rather than a different title. A plain
// substring keyword caught neither, so a correctly configured `title_filter`
// dropped most of those markets and counted every drop as `filtered_title` —
// indistinguishable from a genuinely irrelevant title.
//
// The two halves are different problems and are solved in different places:
//
//   - An inclusive marker is orthography: `Chargé·e` and `Chargé(e)` are the
//     same word as `Chargé`. Stripped from BOTH sides, so a keyword written
//     inclusively and a title written plainly meet in the middle.
//   - A feminine ending is morphology: `Chargée`, `Directrice`, `Vendeuse` are
//     forms of the keyword's word. Allowed on the KEYWORD side only, so a
//     keyword keeps its one spelling and reaches the forms of that word.
//
// Both are read on the folded text, so an accented and an unaccented spelling
// take the same path (foldAccents already removed the diacritics).
const INCLUSIVE_MARKER = new RegExp([
  // Chargé·e, Chargé·e·s, Directeur·rice, Projektleiter·in
  // The plural marker rides on the marker itself: `Chargé·e·s` is `Chargé·e`
  // plus `·s`, and stripping only `·e` left `·s` behind, so the positive
  // `Chargé de projet` stopped matching that spelling (#10390 review).
  String.raw`[·\u00b7](?:trice|rice|euse|eure|ère|ere|e|se|ne|le|in|innen|a|o|es|as|os)(?:[·\u00b7]s)?\b`,
  // Chargé(e), Gestor(a), Projektleiter (m/w/d), (f/m/x), (h/f)
  String.raw`\((?:[mfwdxh]\s*\/\s*[mfwdxh](?:\s*\/\s*[mfwdxh])?|e\/a|a\/e|o\/a|e|a|o|es|as|os|in|innen|ne|rice|trice)\)`,
  // Coordinador/a, Coordinador/as. The slash must follow a word of at least
  // three letters, or "I/O" and "R/E" lose their second half and a one-letter
  // keyword is left matching everything.
  String.raw`(?<=[a-z]{3})\/(?:a|e|o|as|es|os|in|innen|ne)\b`,
  // Projektleiter:in, Projektleiter*in
  String.raw`[:*](?:in|innen|a|e|o)\b`,
].join('|'), 'gi');

export function stripInclusiveMarkers(s) {
  return String(s ?? '').replace(INCLUSIVE_MARKER, '');
}

// The title filter's own folding. Kept apart from foldTitle so `content_filter`
// and `domain_filter`, which never saw a gendered title, keep the exact
// behaviour they had: a JD that says "chargé(e)" must still match a
// `content_filter` keyword written either way, and that is a different call.
export function foldTitleFilterText(s) {
  const raw = String(s ?? '');
  // A `word:` or `stem:` prefix is syntax, not text: the `:in` at the end of
  // `stem:in` is the German inclusive marker, so stripping markers before the
  // prefix is read turns `stem:in` into `stem` and the entry matches nothing.
  const prefix = /^(word:|stem:)\s*/i.exec(raw);
  if (prefix) {
    return prefix[1].toLowerCase() + foldTitleFilterText(raw.slice(prefix[0].length));
  }
  return stripInclusiveMarkers(foldTitle(raw)).replace(/\s+/g, ' ').trim();
}

// One word, with the feminine forms a French, Spanish or Portuguese ending can
// produce. Returns a pattern, or null for a word this cannot reason about — a
// `.NET`, an `L&D`, a `c++` — which then keeps plain substring matching.
//
// The endings are the regular ones only. An irregular pair (roi/reine) is not
// guessed at: a wrong guess here would quietly widen a NEGATIVE, which is the
// direction that costs a user postings without telling them.
function feminineWordPattern(word) {
  if (!/^[a-z]+$/.test(word)) return null;
  const forms = new Set([word]);
  const add = (form) => { if (form && form !== word) forms.add(form); };
  const stem = (n) => word.slice(0, word.length - n);
  if (word.endsWith('teur') && word.length > 5) {
    add(stem(4) + 'trice');   // animateur -> animatrice
    add(stem(4) + 'teuse');   // porteur    -> porteuse
    add(word + 'e');          // auteur     -> auteure
  } else if (word.endsWith('eur') && word.length > 4) {
    add(stem(3) + 'euse');    // vendeur  -> vendeuse
    add(stem(3) + 'rice');    // acteur   -> actrice
    add(stem(3) + 'eure');    // auteur   -> auteure
    add(word + 'e');
  } else if (word.endsWith('er') && word.length > 3) {
    add(stem(2) + 'ere');     // infirmier -> infirmière
  } else if (word.endsWith('eux') && word.length > 4) {
    add(stem(3) + 'euse');    // curieux -> curieuse
  } else if (word.endsWith('if') && word.length > 4) {
    // Restricted to -if: right for sportif, actif and positif, and wrong for
    // the English "leaf", where it invents "leave" and widens a negative over
    // every posting that mentions leave.
    add(stem(1) + 've');      // sportif -> sportive
  } else if (word.endsWith('or') && word.length > 3) {
    add(word + 'a');          // coordinador -> coordinadora
  } else if (word.endsWith('o') && word.length > 2) {
    add(stem(1) + 'a');       // gestor? no: -o -> -a, as in "técnico -> técnica"
  } else if (/(?:ien|on|el|et|ot|an)$/.test(word) && word.length > 3) {
    add(word + word.slice(-1) + 'e');  // bon -> bonne, chien -> chienne
  } else {
    // The regular case, and the one this issue is about: chargé -> chargée,
    // employé -> employée. Also applied to a word already ending in "e", where
    // the fold has hidden whether the accent was there: "employe" must still
    // reach "employee".
    add(word + 'e');
  }
  // The plural rides on the FEMININE forms only: "chargees" is a form of
  // "charge", while the base word keeps whatever reach its caller gave it.
  // Appending `s?` to the whole alternation widened a `word:` keyword too —
  // `word:agent` then matched "AI Agents Manager", which is the plural that
  // boundary exists to reject — so the base form is left exactly as it was.
  // The base keeps the reach its caller gave it — a substring match stays a
  // substring match. A DERIVED form is a whole word of its own, so it is
  // bounded on the right: without that, "chief" -> "chieve" matches inside
  // "achievement" and a negative quietly vetoes the posting.
  const alternatives = [escapeForRegExp(word),
    ...[...forms].filter((f) => f !== word).map((f) => `${escapeForRegExp(f)}s?(?![\\p{L}\\p{M}])`)].join('|');
  return `(?:${alternatives})`;
}

function feminineKeywordPattern(kw) {
  const words = kw.split(' ');
  const patterns = [];
  for (const word of words) {
    const pattern = feminineWordPattern(word);
    if (pattern === null) return null;
    patterns.push(pattern);
  }
  return patterns.join(' ');
}

export function compileKeyword(kw, { feminine = true } = {}) {
  const prefixed = compilePrefixedKeyword(kw, { feminine });
  if (prefixed) return prefixed;
  if (/^[a-z]{2,3}$/.test(kw)) {
    // The same boundary as above, not \b: \b is ASCII-only, so "vp" matched
    // inside an accented word while `word:vp` did not. Two spellings of one
    // rule in one file is the drift this module was extracted to end.
    const re = anchoredPattern(kw);
    return (lower) => re.test(lower);
  }
  // The feminine forms of the same word, so a keyword written in the masculine
  // reaches the posting written in the feminine (#7433). The plain form stays
  // first, and the whole pattern is unanchored, so this is the substring match
  // it has always been plus the forms that substring was missing.
  const femininePattern = feminineKeywordPattern(kw);
  if (femininePattern) {
    const re = new RegExp(femininePattern, 'u');
    return (lower) => re.test(lower);
  }
  return (lower) => lower.includes(kw);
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
  return compilePrefixedKeyword(kw) ?? ((lower) => lower.includes(kw));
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
function normalizeKeywords(arr, compile, fold = foldTitle) {
  return (Array.isArray(arr) ? arr : [])
    .filter(k => typeof k === 'string')
    .map(k => fold(k).trim())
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
  // No feminine forms here: a domain keyword names an industry, and a board
  // gate that started accepting "directrice" for "directeur" would widen a
  // whole catalogue instead of one posting.
  return compileKeyword(WORD_PREFIX + term, { feminine: false });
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
  const positive = normalizeKeywords(titleFilter?.positive, compilePositiveKeyword, foldTitleFilterText);
  const negative = normalizeKeywords(titleFilter?.negative, compileNegativeKeyword, foldTitleFilterText);
  // A positive list that had entries and folded away to none is a config
  // mistake, not "no positive constraint": matching everything would turn one
  // stray marker into a flood, the same trade a bare `word:` makes.
  const positiveGiven = Array.isArray(titleFilter?.positive)
    && titleFilter.positive.some((k) => typeof k === 'string' && k.trim() !== '');
  if (positiveGiven && positive.length === 0) return () => false;

  return (title) => {
    // String(), not `title || ''`: openrouter-runner used String(title ?? '')
    // before both paths were merged here, and scan.mjs threw on a truthy
    // non-string. Consolidating on scan.mjs's version would have carried that
    // throw onto a path that never had it, where it aborts jobs.filter and
    // drops a whole company's results for one malformed title.
    const lower = foldTitleFilterText(title);
    // An empty positive list is "no positive constraint", not "match nothing":
    // a negative-only title_filter is a legitimate config that rejects a few
    // roles and keeps the rest.
    const hasPositive = positive.length === 0 || positive.some(m => m(lower));
    const hasNegative = negative.some(m => m(lower));
    return hasPositive && !hasNegative;
  };
}
