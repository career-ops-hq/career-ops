/**
 * reply-matcher.mjs — deterministic matcher that maps email reply candidates to application tracker entries.
 */

import { inviteEvidence, refusedInviteSpans, undecidedInvites } from './lib/invite-evidence.mjs';
import { isPlaceholderCompany } from './lib/placeholder-cell.mjs';
import { parseAppliedDate } from './followup-cadence.mjs';
import { companiesMatchIgnoringCorporateForm, LEGAL_SUFFIXES } from './tracker-utils.mjs';
import { normalizeTextKey, plainTypography } from './tracker-parse.mjs';

export function extractDomain(emailStr) {
  if (!emailStr) return null;
  const match = emailStr.match(/@([\w.-]+)/);
  return match ? match[1].toLowerCase() : null;
}

function withoutTrailingMailboxComments(from) {
  let end = from.length;
  while (from[end - 1] === ')') {
    let depth = 0;
    let index = end - 1;
    for (; index >= 0; index--) {
      const character = from[index];
      let start = index;
      while (from[start - 1] === '\\') start--;
      const escaped = (index - start) % 2 !== 0;
      if (escaped && index === end - 1) return from;
      index = start;
      if (escaped) continue;
      if (character === ')') depth++;
      if (character === '(' && --depth === 0) break;
    }
    if (depth !== 0) return from;
    end = index;
    while (end > 0 && /\s/.test(from[end - 1])) end--;
  }
  return from.slice(0, end);
}

// local@domain.tld. The domain's first character is taken on its own, so the
// part before its first later dot cannot also match a run of dots.
const MAILBOX_RE = /^[^\s@]+@[^\s@][^\s@.]*\.[^\s@]+$/;

// `Name <address>` or `"Name" <address>`, split in two steps: the address,
// then the name with at most one quote on each end.
function splitAngleAddress(header) {
  const parts = /^([^<]*)<([^<>]+)>$/.exec(header);
  const name = parts && /^"?([^"]*)"?$/.exec(parts[1].trim());
  return name ? [header, name[1], parts[2]] : null;
}

/**
 * Parse an email "From:" header into {name, email}. Handles the three shapes
 * real mail clients produce: `"Name" <email>`, `Name <email>`, and a bare
 * address with no display name. A value that is neither is treated as a bare
 * name with no email (still useful — a contact can be saved without one, just
 * not looked up for a follow-up draft later).
 *
 * With decodeQuotedPairs disabled, the result is the identity older imports saved.
 *
 * The sender writes this header, so every pattern here runs in linear time:
 * a long run of spaces or dots cannot make a match retry each split of it.
 */
export function parseFromHeader(from, { decodeQuotedPairs = true } = {}) {
  if (!from || !from.trim()) return { name: '', email: null };
  const trimmed = from.trim();
  const mailbox = decodeQuotedPairs ? withoutTrailingMailboxComments(trimmed) : trimmed;
  // RFC 5322 quoted-pairs are part of the display name, including an escaped quote.
  const quoted = decodeQuotedPairs ? mailbox.match(/^"((?:[^"\\\r\n]|\\[\t\x20-\x7e])*)"\s*<([^<>]+)>$/) : null;
  const angleMatch = quoted ?? splitAngleAddress(mailbox);
  if (angleMatch) {
    const name = quoted ? quoted[1].replace(/\\(.)/g, '$1') : angleMatch[1];
    const email = angleMatch[2].trim();
    return {
      name: name.trim(),
      email: MAILBOX_RE.test(email) ? email.toLowerCase() : null,
    };
  }
  if (MAILBOX_RE.test(mailbox)) {
    return { name: '', email: mailbox.toLowerCase() };
  }
  return { name: trimmed, email: null };
}

export function normalizeStr(s) {
  return (s || '').toLowerCase().replace(/\s+/g, '');
}

export function normalizeChinese(s) {
  return (s || '')
    .replace(/有限公司/g, '')
    .replace(/公司/g, '')
    .replace(/股份/g, '')
    .replace(/集团/g, '')
    .trim();
}

// A company value that carries no letter and no digit is a PLACEHOLDER, not a
// name: `?` is the documented marker for an unknown end employer (#1596), and a
// hand-edited row can hold the tracker's other no-data sentinels (`—`, `-`).
// Substring-matching those turns punctuation into a company signal — and since
// replies ask questions, `?` matched almost every mail, scoring 2, corroborating
// partial role matches, and reaching confidence `high` next to any
// post-application keyword.
// Definition in lib/placeholder-cell.mjs — it lived here and in
// process-quality.mjs, and a third reader of the same files had neither.

const SHORT_NAME_MAX = 3;

// Spaces do not consistently mark word boundaries in these scripts.
const CJK_NAME_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const JOINED_NAME_RE = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

// Korean particles and copulas and Marathi and Bengali case suffixes can
// attach directly to names. The right boundary still follows the whole suffix.
const COMPANY_SUFFIXES = [
  [/\p{Script=Hangul}/u, '(?:의|이|가|은|는|을|를|에|에서|에게|께|께서|과|와|으로|로|도|만|부터|까지|입니다|이에요|예요)?'],
  [/\p{Script=Devanagari}/u, '(?:मध्ये|मधून|कडून|कडे|साठी|पासून|पर्यंत|चा|ची|चे|च्या|ला|ने)?'],
  [/\p{Script=Bengali}/u, '(?:তে|কে|এর|ের|র|এ|ে|য়|য়)?'],
];

// \p{M} sits alongside \p{L}/\p{N} in both lookarounds so a combining mark counts
// as part of a word rather than as a boundary. Without it, "data" matches inside
// "datá" — the mark belongs to the preceding base letter, so that is the middle
// of a word, not the end of one. This has to agree with LATIN_WORD_RE: a needle
// allowed to CONTAIN marks needs boundaries that treat marks as word material,
// or the two halves of the rule disagree about where a word ends.
function matchesOnWordBoundary(text, needle, allowCompactSpacing = false, suffixPattern = '') {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = allowCompactSpacing ? escaped.replace(/\s+/g, '\\s*') : escaped;
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${pattern}${suffixPattern}(?![\\p{L}\\p{M}\\p{N}])`, 'iu').test(text);
}

// All-uppercase tracker names lose any camel-case word break. Match a
// two-word spelling only when both full words account for the stored name.
function matchesSpacedUppercaseCompany(text, company) {
  if (!/^[A-Z]{4,}$/.test(company)) return false;
  for (const [, first, second] of text.matchAll(/(?<![\p{L}\p{M}\p{N}])([a-z]{2,})(?=\s+([a-z]{2,})(?![\p{L}\p{M}\p{N}]))/giu)) {
    if ((first + second).toUpperCase() === company) return true;
  }
  return false;
}

// Lowercase, then recompose. Case mapping can change how an accented letter
// composes: Greek capital Ϊ has no precomposed form with an acute accent, so
// NFC keeps "Ϊ́" decomposed while its lowercase "ΐ" is one code point. Comparing
// after lowercasing and recomposing puts both sides in the same form again.
function caselessForm(s) {
  return s.toLowerCase().normalize('NFC');
}

export function checkCompanyMatch(text, company, { allowAttachedSuffix = true, allowUppercaseSpacing = true } = {}) {
  if (!company || !text || isPlaceholderCompany(company)) return false;
  // An accented letter can arrive precomposed (NFC) or decomposed (NFD); some
  // mail clients send NFD while the tracker usually holds NFC. Mail programs also
  // put a curly apostrophe for ' and a no-break hyphen for -. Compare one form.
  const written = text.normalize('NFC');
  text = plainTypography(written);
  company = plainTypography(company.trim().normalize('NFC'));

  // Count marks and supplementary-plane characters as word material when
  // deciding whether to allow spacing variants or an attached suffix.
  const wordMaterial = company.replace(/[^\p{L}\p{M}\p{N}]/gu, '');
  const isShortName = Array.from(wordMaterial).length <= SHORT_NAME_MAX;
  const isCjkName = CJK_NAME_RE.test(company);
  if (isCjkName || (!isShortName && JOINED_NAME_RE.test(company))) {
    if (caselessForm(text).includes(caselessForm(company))) return true;
    const compactCompany = normalizeStr(company).normalize('NFC');
    if (compactCompany.length > 2 && normalizeStr(text).normalize('NFC').includes(compactCompany)) return true;

    const cjkStem = isCjkName ? normalizeChinese(company) : '';
    if (cjkStem.length >= 2 && text.includes(cjkStem)) return true;
  } else {
    // Whitespace can vary where the name has a separator or marks a word
    // break with a capital (NorthStar). Keep the email intact so both
    // outer boundaries still distinguish real mentions from substrings.
    if (company.length > MAX_BOUNDARY_NEEDLE) return false;
    const suffixPattern = allowAttachedSuffix
      ? COMPANY_SUFFIXES.find(([script]) => script.test(company))?.[1] ?? ''
      : '';
    const needle = isShortName ? company : company.replace(/(?<=\p{Ll})(?=\p{Lu})/gu, ' ');
    if (matchesOnWordBoundary(text, needle, !isShortName, suffixPattern)) return true;
    // Full lowercasing also covers mappings such as İ to i + combining dot, and
    // recomposing afterwards keeps the case-insensitive match NFC-safe.
    if (matchesOnWordBoundary(caselessForm(text), caselessForm(needle), !isShortName, suffixPattern)) return true;
    if (isShortName) return false;
    if (allowUppercaseSpacing && matchesSpacedUppercaseCompany(text, company)) return true;
  }

  // Corporate form: the tracker says "Acme Inc." and the mail says "Acme".
  // normalizeTextKey() reads every one of these marks as a separator, so this
  // takes the text as written: a plain apostrophe would end a web address early.
  return corporateFormStems(company).some(stem => textHasTokenRun(written, stem));
}

// Legal suffixes only. The shared rule's default set also treats generic
// descriptors ("Solutions", "Holdings") as optional, which is fine for comparing
// two company cells but not for searching free text: "Data Solutions Inc." would
// shrink to "data" and match any mail that mentions data.
const LEGAL_FORM_WORDS = new Set(LEGAL_SUFFIXES);

// The leading token runs of `company` that companiesMatchIgnoringCorporateForm()
// accepts as the same employer: "Acme Holdings Inc." → ["acme holdings"]. The
// shared rule supplies the suffix vocabulary, the dotted-initialism handling
// ("Acme L.L.C.") and the MIN_STEM_CHARS floor, so "HP Inc." yields nothing and
// never searches for a bare "hp". Names written without spaces are one token
// and have no shorter run, so Chinese and Japanese cells are unaffected.
function corporateFormStems(company) {
  const tokens = normalizeTextKey(company, ' ').split(' ').filter(Boolean);
  const stems = [];
  for (let k = tokens.length - 1; k >= 1; k--) {
    const stem = tokens.slice(0, k).join(' ');
    if (companiesMatchIgnoringCorporateForm(stem, company, LEGAL_FORM_WORDS)) stems.push(stem);
  }
  return stems;
}

// A URL with a scheme, removed whole up to the next space or bracket whatever
// its host ("https://192.0.2.1/acme", "https://jobs.example:8443/acme"); an
// email address ("no-reply@acme-partners.com"); or a bare hostname with its
// port and path ("careers.acme.io", "jobs.example:8443/acme").
//
// The sender writes this text, so the search runs in linear time. A string of
// thousands of characters without a space (a tracking code, encoded text, a
// Chinese paragraph) must not be read again from each of its characters. So an
// email address is tried only where its run of characters starts, and a host
// only at its first label: when that start fails, every later one in the same
// run fails too. A host can also follow the port of the host before it, with or
// without a dot (":8443.acme.example"), so it may start there. A scheme name
// can start anywhere, so its length has a limit. Of a longer one, only the last
// 128 characters go with the URL, and what stands before them stays as words.
const ADDRESS_OR_HOST_RE = /[a-z][a-z\d+.-]{0,127}:\/\/[^\s<>()"']*|(?<![^\s<>()"',;])[^\s<>()"',;]+@[^\s<>()"',;]+|(?:(?<![\p{L}\p{M}\p{N}-]\.?)|(?<=:\d+\.)|(?!\d)(?<=:\d+))(?:[\p{L}\p{M}\p{N}-]+\.)+\p{L}{2,}(?::\d+)?(?:[/?#][^\s<>()"']*)?/giu;

// Whole-token match in the same key space as the stem, so "acme" is found in
// "Thanks for applying to Acme!" but not inside "Acmecorp". A stem is shorter
// and more generic than the cell it came from, so it gets no substring path,
// and addresses and hostnames are removed first: normalizing
// "no-reply@acme-partners.com" yields the token "acme", and a domain that only
// shares a tracked company's first word is not evidence for that company.
// Domains are the sender-domain signal's job.
function textHasTokenRun(text, stem) {
  return wordsOutsideAddresses(text).includes(` ${stem} `);
}

// Every tracker row looks at the same few texts of one mail (sender, subject,
// body, and subject with body), so each is prepared once and not once per row.
const PREPARED_TEXTS_MAX = 4;
const preparedTexts = new Map();

function wordsOutsideAddresses(text) {
  let words = preparedTexts.get(text);
  if (words === undefined) {
    const tokens = normalizeTextKey(text.replace(ADDRESS_OR_HOST_RE, ' '), ' ').split(' ').filter(Boolean).join(' ');
    words = ` ${tokens} `;
    if (preparedTexts.size >= PREPARED_TEXTS_MAX) preparedTexts.clear();
    preparedTexts.set(text, words);
  }
  return words;
}

// Generic recruiting/HR vocabulary. These words are common enough in unrelated
// senders' signatures, job titles, and boilerplate (e.g. "Talent Acquisition &
// Diversity" in a recruiter's signature for a *different* company/role) that
// they must never, by themselves, count as a "significant word" match against
// a tracker role title — regardless of length (see #2671).
const GENERIC_ROLE_WORDS = new Set([
  'talent', 'acquisition', 'specialist', 'coordinator', 'operations',
  'recruiter', 'recruiting', 'human', 'resources', 'people'
]);

// Matches any CJK ideograph. Chinese role titles are normally written with no
// whitespace/underscore separators at all ("python开发工程师" is one semantic
// phrase, not one "word"), so the single-word rule below must not treat them
// as a bare single word the way it does for Latin-script titles.
const CJK_RE = /[一-鿿㐀-䶿]/;

// A role word the whole-word rule in checkRoleMatch() may safely be applied to:
// Latin letters and digits only. Anything else keeps the substring test it had
// before, because "does a word boundary exist here" has no script-independent
// answer — see the comment at the call site.
// \p{M} is load-bearing, not defensive. toLowerCase() can introduce a combining
// mark that is NOT Script=Latin: "İ" (U+0130) becomes "i" + U+0307, and U+0307
// is \p{M} with Script=Inherited. Without \p{M} here, "İstatistik" fails this
// gate, falls to the substring path, and matches inside "İstatistikler" — the
// bug this rule exists to remove, still live for Turkish. The same applies to
// any NFD-decomposed accented text, so it reaches French, Spanish, Portuguese
// and Vietnamese too, not just Turkish (CodeRabbit, #3535).
//
// It does not widen the gate to other scripts: a Devanagari or Thai word still
// fails on its base letters, which are not Script=Latin.
const LATIN_WORD_RE = /^[\p{Script=Latin}\p{M}\p{N}]+$/u;

// Ceiling on the role or company needle handed to matchesOnWordBoundary().
//
// That helper builds `new RegExp(..., 'iu')`, and V8's compiler stack-overflows
// on a case-insensitive Unicode pattern once the literal needle is long enough
// — it THROWS at construction rather than failing to match, and the throw
// propagates uncaught out through matchCandidates() and into reply-watch. The
// exact limit is build- and content-dependent (a repeating "WordWord…" run
// blows up well before a single repeated character does), so this is set far
// below any observed threshold rather than tuned to one.
//
// A role-title part above this ceiling falls through to its existing substring
// test. Longer company names and bounded titles do not supply boundary-based evidence.
const MAX_BOUNDARY_NEEDLE = 128;

// A role title that reduces to a single word — whether that word is generic
// recruiting vocabulary ("Recruiter") or a specific one ("Engineer") — is not
// specific enough to stand alone as an "exact" match: checking it as a whole-
// role substring degenerates into exactly the same bare-word check the
// corroboration requirement exists to gate. Such roles fall through to the
// partial-match path in checkRoleMatch(), which requires company/domain
// corroboration in matchCandidates(). Chinese compound titles are exempted:
// they carry no separators to split on, so "single part" doesn't mean
// "single word" for them.
function isSingleWordRole(role) {
  const parts = role.split(/[\s_\\/()-]+/).filter(Boolean);
  return parts.length === 1 && !CJK_RE.test(parts[0]);
}

// True only when the *entire* role title (or its Chinese, symbol-stripped form)
// appears in the text as one contiguous substring. This is specific enough to
// stand on its own, with no need for a corroborating company/domain signal —
// unless the role is nothing but a single word (see isSingleWordRole).
export function checkRoleMatchExact(text, role, { bounded = false } = {}) {
  if (!role || !text) return false;
  if (isSingleWordRole(role)) return false;

  const tNorm = normalizeStr(text);
  const rNorm = normalizeStr(role);
  // A whitespace-only role normalizes to '' (normalizeStr strips whitespace),
  // and String.prototype.includes('') is always true — without this guard a
  // blank role would "exactly" match any text at all, bypassing corroboration
  // entirely. isSingleWordRole doesn't catch this: splitting a whitespace-only
  // string on separators yields zero parts, not one.
  if (!rNorm) return false;
  if (bounded) {
    const needle = role.trim().replace(/\s+/g, ' ');
    return needle.length <= MAX_BOUNDARY_NEEDLE && matchesOnWordBoundary(text.replace(/\s+/g, ' '), needle);
  }
  if (tNorm.includes(rNorm)) return true;

  // Handle Chinese role titles ignoring symbols
  const cleanRole = role.replace(/[\s_\\/()-]+/g, '');
  if (cleanRole.length > 2 && tNorm.includes(cleanRole.toLowerCase())) return true;

  return false;
}

export function checkRoleMatch(text, role) {
  return checkRoleMatchExact(text, role) || partialRoleMatch(text, role) !== null;
}

const ROLE_SEPARATORS = /[\s_\\/()-]+/;

// What part of a role title the text holds, when not the whole of it:
// 'word' for one word, 'title' for a part in a script that writes no spaces
// between words, which can be the whole title behind a code
// ("PY01_python开发工程师"), null for neither.
function partialRoleMatch(text, role) {
  if (!role || !text) return null;

  const tNorm = normalizeStr(text);
  let found = null;

  // Sometimes role has extra descriptors, we check if a significant part matches
  // Like "PY01_python开发工程师" vs "python开发工程师". Generic recruiting words
  // (see GENERIC_ROLE_WORDS) are excluded no matter how long they are — a bare
  // "Talent" or "Specialist" match is exactly the false-positive pattern from
  // #2671, not evidence of a real match.
  // Note tNorm is used only by the substring branch below. The whole-word branch
  // tests the RAW text, because normalizeStr strips all whitespace and a
  // boundary rule needs the delimiters intact — there is nothing left to anchor
  // to once every character is adjacent to another.
  for (const part of role.split(ROLE_SEPARATORS)) {
    if (part.length <= 3) continue;

    // Splitting on [\s_\\/()-]+ leaves attached punctuation behind ("Director,"
    // keeps its comma), which both defeats a boundary anchor and, before this,
    // defeated the substring test outright — "director," is not in the text.
    // Two forms, deliberately. `stripped` keeps its case and is what reaches the
    // matcher; `bare` is lowercased and is only ever read by the gates below.
    //
    // Lowercasing the needle would be worse than redundant. matchesOnWordBoundary
    // is already case-insensitive ('iu'), and the two mechanisms disagree:
    // toLowerCase() applies FULL case mapping, which turns "İ" into "i" + U+0307,
    // while the regex 'i' flag uses SIMPLE case folding, under which "İ" does not
    // fold to that pair. Hand it the lowercased form and the needle is decomposed
    // while the text is composed, so a genuine mention can never match.
    // \p{M} belongs in this class for the same reason it belongs in the gate and
    // in both lookarounds: a combining mark is word material, not punctuation to
    // peel off. Without it, an NFD word ENDING in a mark loses it — "Chargé" as
    // e+U+0301 strips to "Charge" — and the boundary test then correctly refuses
    // the result, because the mark still sitting in the text makes that position
    // mid-grapheme. The word stops matching itself.
    //
    // FOUR predicates define "word material" in this file (this strip,
    // LATIN_WORD_RE, matchesOnWordBoundary's lookarounds, and the length gate in
    // checkCompanyMatch) and they have to move as a unit. Updating two of them is
    // what produced that bug (CodeRabbit, #3535); the length gate was the one
    // left behind, and it is counted with \p{M} now.
    const stripped = part.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
    const bare = stripped.toLowerCase();

    // The whole-word requirement applies to Latin-script parts ONLY, and every
    // other script keeps the substring test it had before — including the gates
    // above it, which is why the routing happens HERE and not before `bare` is
    // consulted. Stripping punctuation can push a part under the length gate:
    // "工程师。" is four characters and three without the ideographic period, so
    // gating on the stripped form would silently drop three-character Chinese
    // titles that main matches. Non-Latin parts are therefore judged on `part`,
    // exactly as before; only the Latin branch looks at `bare`.
    //
    // #3455 is a bug about English boilerplate — "Analytic" matching inside
    // "Analytics" — and "which scripts have word boundaries" turns out to be
    // the wrong question to answer in order to fix it. It has no clean answer:
    // Japanese runs without separators in all three of its scripts, while
    // Korean DOES separate words with spaces but glues grammatical particles
    // straight onto the noun ("개발자" + "를" -> "개발자를"), so a boundary rule
    // silently stops matching a genuinely mentioned Korean title. Both of those
    // were real false negatives in earlier drafts of this fix, found one script
    // at a time — which is the argument for not enumerating scripts for a
    // boundary rule at all.
    //
    // Restricting the stricter rule to Latin fixes the reported bug and leaves
    // how a part of every other script is found byte-identical to its previous
    // behaviour. What such a find counts as is decided where it is made.
    if (!LATIN_WORD_RE.test(bare) || stripped.length > MAX_BOUNDARY_NEEDLE) {
      // Deliberately the raw `part`, mirroring the pre-existing condition
      // exactly. Every word in GENERIC_ROLE_WORDS is pure Latin and would have
      // routed to the branch below, so this can never fire here — it is kept so
      // the two paths can be read as "unchanged" and "new" rather than
      // diffed for silent omissions.
      if (!GENERIC_ROLE_WORDS.has(part.toLowerCase()) && tNorm.includes(normalizeStr(part))) {
        // Where words have spaces between them, one part is one word of the
        // title ("данных", "Node.js"), however it was found.
        if (CJK_NAME_RE.test(part) || JOINED_NAME_RE.test(part)) return 'title';
        found = 'word';
      }
      continue;
    }

    // Latin branch only: re-apply the length and generic-word gates to the
    // stripped form, so "AI!!" is not four characters of significance and
    // "Recruiter," cannot slip past the #2671 blocklist on its comma.
    if (bare.length <= 3 || GENERIC_ROLE_WORDS.has(bare)) continue;

    // Reuse the company-name boundary helper rather than a second copy of the
    // same rule: it already escapes the needle and anchors on \p{L}/\p{N}
    // lookarounds instead of \b, which is what this needs. \b would be wrong in
    // both directions — a CJK ideograph is not \w, so \b reports a boundary and
    // matches "data" inside "data工程师"; while "_" IS \w, so \b reports none
    // and misses "data_engineer", though "_" is one of the separators the role
    // title itself is split on.
    if (matchesOnWordBoundary(text, stripped)) {
      found = 'word'; // partial match on a significant word
    }
  }

  return found;
}

// Small words that join a title. They are no partner for the word beside them:
// "Head of" in anyone's signature is not "Head of Growth, EMEA".
const TITLE_CONNECTORS = new Set(['of', 'and', 'for', 'the', 'in', 'at', 'to', 'de', 'du', 'des', 'la', 'et', 'und', 'für', 'y', 'e']);

// True when a mail that holds a word of a title holds no more of it than that.
// "data" and "support" are in job titles and in the footer of any mail, so one
// word alone does not say which application a reply is about. A title that is
// one word is not lone, and neither is a word beside its neighbor from the title
// ("Backend Engineer" for "PY01_Senior Backend Engineer"), unless both are
// generic recruiting words.
// `messageKey` is the subject and body as space-separated words, with a space
// at both ends. The sender is left out: "Acme Customer Support" is a department
// at any company, not a reply about "Customer Support Engineer".
function isLoneTitleWord(messageKey, role) {
  if (isSingleWordRole(role)) return false;
  // Punctuation parts two words ("Senior–Data Analyst", "Sr.Data Analyst"), but
  // not inside "Women's", "FP&A" or "U.S.": their single letters would pair with
  // "Acme's support" and "a manager".
  const words = role.split(/[^\p{L}\p{M}\p{N}'’&.]+|[&.](?=\p{L}{3})/u).map(part => normalizeTextKey(part, ' ')).filter(Boolean);
  const isSignificant = word => word.length > 3 && !GENERIC_ROLE_WORDS.has(word);
  for (let i = 0; i < words.length; i++) {
    if (TITLE_CONNECTORS.has(words[i])) continue;
    let next = i + 1;
    while (TITLE_CONNECTORS.has(words[next])) next++;
    if (next < words.length && (isSignificant(words[i]) || isSignificant(words[next]))
      && messageKey.includes(` ${words.slice(i, next + 1).join(' ')} `)) return false;
  }
  return true;
}

// A subject says what the mail is about, so one title word there does count
// ("Acme Backend application"), unless it is part of the company's own name
// ("Your application to Acme Data").
function subjectHoldsTitleWord(subject, app) {
  const companyWords = new Set(normalizeTextKey(app.company, ' ').split(' '));
  const ownWords = app.role.split(ROLE_SEPARATORS).filter(part => !companyWords.has(normalizeTextKey(part)));
  return partialRoleMatch(subject, ownWords.join(' ')) !== null;
}

// Shared ATS, job board, and webmail hosts. Mail from one of these identifies a
// vendor, never an employer, so it must never become a candidate domain: every
// message from the host would then score a sender-domain match against whichever
// application happened to mention it.
const SHARED_DOMAINS = [
  'linkedin.com',
  'applytojob.com',
  'greenhouse.io',
  'lever.co',
  'icims.com',
  'myworkday.com',
  'ashbyhq.com',
  'smartrecruiters.com',
  'taleo.net',
  'successfactors.com',
  'gmail.com',
  'outlook.com',
  'yahoo.com',
  'hotmail.com'
];

// Dot-separated labels ending in a letters-only TLD. Rejects the shapes tracker
// prose produces: sentence-final words ("gaps."), bare numerics ("3.34.5."), and
// paths or filenames ("output/cv-2026-06-23.pdf").
const DOMAIN_SHAPE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,63}$/;

// Extensions of the artifacts career-ops writes into tracker notes. Several parse
// as a valid TLD, so shape alone cannot tell a filename from a hostname: "cv.md"
// would otherwise read as a Moldovan domain. Deliberately excludes extensions that
// are common employer TLDs (io, co, ai, sh, me, dev, app).
const FILE_EXTENSIONS = [
  'pdf', 'md', 'doc', 'docx', 'txt', 'html', 'htm',
  'png', 'jpg', 'jpeg', 'csv', 'tsv', 'json', 'yaml', 'yml', 'mjs'
];

function isUsableDomain(domain) {
  if (!DOMAIN_SHAPE.test(domain)) return false;
  if (FILE_EXTENSIONS.includes(domain.slice(domain.lastIndexOf('.') + 1))) return false;
  return !SHARED_DOMAINS.some(shared => domain === shared || domain.endsWith(`.${shared}`));
}

function addDomain(domains, value) {
  const domain = (value || '').toLowerCase();
  if (isUsableDomain(domain)) domains.add(domain);
}

export function getAppDomains(app, followups) {
  const domains = new Set();
  
  // Extract from notes
  if (app.notes) {
    const emails = app.notes.match(/[\w.-]+@[\w.-]+\.\w+/g) || [];
    for (const email of emails) {
      addDomain(domains, extractDomain(email));
    }
    // Also look for explicit domains in notes (e.g. "ATS: lever.co")
    const words = app.notes.split(/\s+/);
    for (const w of words) {
      if (w.includes('.') && !w.includes('@')) {
        // Notes are prose, so trim the punctuation wrapping the token rather than
        // deleting every disallowed character: dropping "/" would splice a path
        // like "output/cv-2026-06-23.pdf" into one plausible-looking hostname.
        addDomain(domains, w.replace(/^[^A-Za-z0-9]+/, '').replace(/[^A-Za-z0-9]+$/, ''));
      }
    }
  }

  // Followups
  const appFollowups = followups.filter(f => f.appNum === app.num);
  for (const fu of appFollowups) {
    if (fu.contact) {
      addDomain(domains, extractDomain(fu.contact));
    }
    if (fu.notes) {
       const emails = fu.notes.match(/[\w.-]+@[\w.-]+\.\w+/g) || [];
       for (const email of emails) {
         addDomain(domains, extractDomain(email));
       }
    }
  }

  // Add common company domain guess (companyname.com). "?" is the structural
  // marker for a confidential employer, not a name, so there is nothing to guess.
  const cNorm = normalizeStr(app.company);
  if (cNorm && cNorm !== '?') {
    addDomain(domains, `${cNorm}.com`);
    addDomain(domains, `${cNorm}.co`);
    addDomain(domains, `${cNorm}.io`);
  }

  return Array.from(domains);
}

// A company-wide rejection is only safe when the application definitely
// existed by the time the email arrived. Exact dates collapse to one instant;
// the tracker's `~YYYY-MM` backfill form is a range, and is eligible only when
// the WHOLE month is on/before the email date. Unknown shapes fail closed.
function comparableDateRange(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const approximate = value.match(/^~(\d{4})-(\d{2})$/);
  if (approximate) {
    const year = Number(approximate[1]);
    const month = Number(approximate[2]);
    if (month < 1 || month > 12) return null;
    return {
      earliest: Date.UTC(year, month - 1, 1),
      latest: Date.UTC(year, month, 1) - 1,
    };
  }
  const calendarDate = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/i);
  let calendarInstant = null;
  if (calendarDate) {
    const year = Number(calendarDate[1]);
    const month = Number(calendarDate[2]);
    const day = Number(calendarDate[3]);
    calendarInstant = Date.UTC(year, month - 1, day);
    const date = new Date(calendarInstant);
    if (
      date.getUTCFullYear() !== year
      || date.getUTCMonth() !== month - 1
      || date.getUTCDate() !== day
    ) return null;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return { earliest: calendarInstant, latest: calendarInstant };
  }
  // ISO date-times without an explicit zone parse in the host's local time,
  // which would make eligibility vary across machines. Fail closed instead.
  if (
    /^\d{4}-\d{2}-\d{2}T/i.test(value)
    && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
  ) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return { earliest: parsed, latest: parsed };
}

function candidateReceivedAt(cand) {
  const value = cand?.received_at ?? cand?.receivedAt ?? cand?.email_date ?? cand?.date;
  const range = comparableDateRange(value);
  // A date-only receipt has no known time of day. Its latest possible instant
  // is needed when excluding applications definitely newer than the message.
  if (range && /^\d{4}-\d{2}-\d{2}$/.test(String(value).trim())) {
    return { ...range, latest: range.earliest + 86400000 - 1 };
  }
  return range;
}

const CALENDAR_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}(?:T.*)?$/i;

function canonicalStatus(raw) {
  return String(raw ?? '').replace(/\*\*/g, '').trim().toLowerCase();
}

function companyKey(raw) {
  // Same Unicode form as checkCompanyMatch(): NFC precomposes what NFD splits,
  // so two tracker rows for one employer in different forms share one key.
  return normalizeStr(normalizeChinese(String(raw ?? ''))).normalize('NFC').replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
}

function sameCompany(a, b) {
  const ka = companyKey(a);
  return Boolean(ka) && (ka === companyKey(b) || companiesMatchIgnoringCorporateForm(a, b));
}

// Tied rows count as one employer only when every pair is the same company
// cell, either by key or by companiesMatchIgnoringCorporateForm() ("Acme" and
// "Acme Inc."). Pairwise rather than against the first row: "Acme Solutions"
// and "Acme Technologies" each match "Acme" but not each other, and must stay
// two employers. Returns 1 for one employer, 0 when none has a key, and 2 for
// "more than one".
function countDistinctCompanies(companies) {
  const named = companies.filter(c => companyKey(c));
  if (named.length === 0) return 0;
  for (let i = 0; i < named.length; i++) {
    for (let j = i + 1; j < named.length; j++) {
      if (!sameCompany(named[i], named[j])) return 2;
    }
  }
  return 1;
}

function companyWideEligible(app, emailRange) {
  if (!emailRange || !['applied', 'evaluated'].includes(canonicalStatus(app?.status))) return false;
  const appliedRange = comparableDateRange(app?.date);
  if (!appliedRange) return false;
  return appliedRange.latest <= emailRange.earliest;
}

export function matchCandidates(candidates, apps, followups = [], { includeContactConfirmation = false } = {}) {
  const results = [];
  
  for (const cand of candidates) {
    const messageFields = [cand.subject || '', cand.body_snippet || ''];
    const messageText = messageFields.join(' ');
    const textFields = [cand.from || '', ...messageFields];
    const textContext = textFields.join(' ');
    const messageKey = ` ${normalizeTextKey(messageText, ' ')} `;
    const { email } = parseFromHeader(cand.from);
    const fromDomain = email?.split('@')[1];
    const hasValidSenderDomain = fromDomain && DOMAIN_SHAPE.test(fromDomain);
    const receivedAt = cand.received_at ?? cand.receivedAt ?? cand.email_date ?? cand.date;
    const emailRange = CALENDAR_DATE_SHAPE.test(String(receivedAt ?? '').trim()) ? candidateReceivedAt(cand) : null;
    const latestReceipt = emailRange && emailRange.latest
      + (/^\d{4}-\d{2}-\d{2}$/.test(String(receivedAt).trim()) ? 12 * 3600000 : 0);
    
    let bestMatches = [];
    let highestScore = -1;
    let anyRoleMatch = false;
    const excludedRoles = [];
    const possibleMatches = [];
    const loneWordMatches = [];
    
    for (const app of apps) {
      const isCompanyMatch = textFields.some(text => checkCompanyMatch(text, app.company));
      const hasDomainMatch = hasValidSenderDomain
        && getAppDomains(app, followups).some(d => fromDomain === d || fromDomain.endsWith(`.${d}`));
      const usesAttachedSuffix = isCompanyMatch
        && !textFields.some(text => checkCompanyMatch(text, app.company, { allowAttachedSuffix: false }));
      const usesInferredName = isCompanyMatch && (usesAttachedSuffix || !textFields.some(text =>
        checkCompanyMatch(text, app.company, { allowAttachedSuffix: false, allowUppercaseSpacing: false })));
      // Partial role matches need company or domain evidence (#2671).
      // An inferred company alone needs a bounded title in the message itself.
      const isRoleExactMatch = checkRoleMatchExact(textContext, app.role);
      const partialRole = isRoleExactMatch ? null : partialRoleMatch(textContext, app.role);
      const isRolePartialMatch = partialRole !== null;
      const namesRole = isRoleExactMatch || (isRolePartialMatch && (isCompanyMatch || hasDomainMatch));
      const needsBoundedRole = usesInferredName && !hasDomainMatch;
      const hasBoundedRole = needsBoundedRole
        && messageFields.some(text => checkRoleMatchExact(text, app.role, { bounded: true }));
      const isLoneWord = !needsBoundedRole && namesRole && partialRole === 'word' && isLoneTitleWord(messageKey, app.role);
      const isLoneSubjectWord = isLoneWord && subjectHoldsTitleWord(cand.subject, app);
      const isRoleMatch = needsBoundedRole ? hasBoundedRole : namesRole && (!isLoneWord || isLoneSubjectWord);
      if (isRoleExactMatch || isRolePartialMatch || hasBoundedRole) anyRoleMatch = true;

      // The tracker Date is an evaluation date. Only an explicit own submission
      // note can establish when this application actually went out.
      const appliedDate = emailRange && parseAppliedDate(app.notes, { requireValidCalendarDate: true, requireExactDate: true, requireUnambiguousDate: true });
      const appRange = appliedDate && comparableDateRange(appliedDate);
      // Calendar notes have no timezone: allow UTC+14 at submission and UTC-12
      // on a date-only receipt rather than turn an adjacent local day into proof.
      if (appRange && appRange.earliest - 14 * 3600000 > latestReceipt) {
        // A named future role can rule out a fallback even when its mention
        // is not strong enough to corroborate an inferred company.
        if (namesRole || hasBoundedRole) {
          excludedRoles.push(app.role);
        }
        continue;
      }
      let score = 0;
      let signals = [];
      let companyHint = '';
      let roleHint = '';
      
      if (isCompanyMatch) {
        // A literal employer mention outranks an otherwise equal suffix match.
        score += usesAttachedSuffix ? 1.75 : 2;
        signals.push('company-name');
        companyHint = app.company;
      }

      if (hasDomainMatch) {
        score += 2;
        signals.push('sender-domain');
        companyHint = companyHint || app.company;
      }

      // A lone word may still be the short name of this role ("the Analyst
      // position"), so against other rows it weighs as much as a title.
      const rivalScore = score + (isRoleMatch || isLoneWord ? 1.5 : 0);
      if (isLoneWord) loneWordMatches.push({ applicationNum: app.num, score: rivalScore });

      if (isRoleMatch) {
        score += isLoneWord ? 1 : 1.5;
        signals.push('role-title');
        roleHint = app.role;
      }

      // Cross-field mentions can make a competing attribution plausible.
      // Keep that evidence out of selection and unattended corroboration.
      if (!isCompanyMatch && checkCompanyMatch(messageText, app.company)) {
        possibleMatches.push({ applicationNum: app.num, score: rivalScore + 2 });
      } else if (usesInferredName && !isRoleMatch
        && checkRoleMatchExact(messageText, app.role, { bounded: true })) {
        possibleMatches.push({ applicationNum: app.num, score: rivalScore + 1.5 });
      }

      const postAppKeywords = ['interview', 'offer', 'rejection', '邀您面试', '简历通过', 'next steps', 'update on your application'];
      const strongSignals = ['interview_invite', 'offer', 'rejection'];
      const hasPostAppKeyword = (cand.signal && strongSignals.includes(cand.signal)) 
        || postAppKeywords.some(k => textContext.toLowerCase().includes(k.toLowerCase()));
      
      if (hasPostAppKeyword && (isCompanyMatch || hasDomainMatch)) {
         signals.push('post-application-keyword');
      }

      if (score > 0) {
        let confidence = 'low';
        if ((isCompanyMatch || hasDomainMatch) && isRoleMatch && !isLoneWord) {
          confidence = 'high';
        } else if ((isCompanyMatch || hasDomainMatch) && hasPostAppKeyword) {
          confidence = 'high';
        } else if (isCompanyMatch || hasDomainMatch) {
          confidence = 'medium';
        } else if (isRoleMatch) {
          confidence = 'low';
        }
        
        const matchInfo = {
          message_id: cand.message_id,
          company_hint: companyHint || app.company,
          role_hint: roleHint || app.role,
          application_num: app.num,
          confidence,
          signals: Array.from(new Set(signals)),
          score
        };
        if (includeContactConfirmation) {
          matchInfo.contact_needs_confirmation = usesInferredName && !hasDomainMatch && !hasBoundedRole;
        }
        
        if (score > highestScore) {
          highestScore = score;
          bestMatches = [matchInfo];
        } else if (score === highestScore) {
          bestMatches.push(matchInfo);
        }
      }
    }
    
    // A lone word gives way to a whole title in the subject only. In the body
    // the whole title can be the other job: "... for the Backend position. Other
    // openings: Product Designer."
    const titleInSubject = bestMatches.some(match => match.signals.includes('role-title')
      && checkRoleMatchExact(cand.subject || '', match.role_hint, { bounded: true }));
    const rivals = titleInSubject ? possibleMatches : [...possibleMatches, ...loneWordMatches];
    const competingApplication = rivals.some(possible => possible.score >= highestScore
      && bestMatches.some(match => possible.applicationNum !== match.application_num));
    const soleRole = bestMatches.length === 1 ? bestMatches[0].role_hint : '';
    // A shorter title embedded in the excluded named role is not independent
    // evidence for the survivor. Equivalent titles still match both ways.
    const nestedExcludedRole = excludedRoles.some(role => checkRoleMatchExact(textContext, role)
      && checkRoleMatchExact(role, soleRole) && !checkRoleMatchExact(soleRole, role));
    if (bestMatches.length === 1 && !competingApplication
      && (!excludedRoles.length || (checkRoleMatchExact(textContext, soleRole) && !nestedExcludedRole))) {
      const match = bestMatches[0];
      delete match.score;
      results.push(match);
    } else if (bestMatches.length > 0) {
      const tiedApps = bestMatches
        .map(match => apps.find(app => app.num === match.application_num))
        .filter(Boolean);
      const tiedCompanyCount = countDistinctCompanies(tiedApps.map(app => app.company));
      const emailRange = candidateReceivedAt(cand);
      const isRejection = classifyReply(cand).type === 'Rejected';
      const eligible = tiedApps.filter(app => companyWideEligible(app, emailRange));

      if (isRejection && !competingApplication && !anyRoleMatch && tiedCompanyCount === 1 && eligible.length > 0) {
        results.push({
          message_id: cand.message_id,
          company_hint: eligible[0].company,
          role_hint: '',
          application_num: null,
          application_nums: eligible.map(app => app.num),
          confidence: 'medium',
          signals: ['company-wide-rejection'],
        });
      } else {
        // Ambiguous matches remain fail-closed when the message is not a
        // rejection, names any tracked role, spans companies, lacks a reliable
        // received date, or leaves no safely eligible application.
        results.push({
          message_id: cand.message_id,
          company_hint: cand.from,
          role_hint: '',
          application_num: null, // ambiguous
          confidence: 'low',
          signals: ['ambiguous-match'],
        });
      }
    } else {
      // No matches
      results.push({
        message_id: cand.message_id,
        company_hint: fromDomain || cand.from,
        role_hint: '',
        application_num: null,
        confidence: 'low',
        signals: ['no-match']
      });
    }
  }
  
  return results;
}

// French replies. The lists above hold English and Chinese only, so a
// French rejection, receipt, invite or offer came out Unknown. These patterns
// run on folded text: lower case, accents stripped, typographic apostrophes
// made ASCII, so "n’a pas été retenue" meets "n'a pas ete retenue".
//
// French receipts routinely describe what MAY happen later: "sans réponse de
// notre part sous 15 jours, considérez que votre candidature n'a pas été
// retenue", "si votre profil correspond, nous vous contacterons pour un
// entretien". FRENCH_CONDITIONAL marks that wording. It covers only the
// sentence it sits in: a rejection or invitation phrase in the same sentence
// does not count, one in another sentence still does.
const FRENCH_CONDITIONAL = /\bsi (?:votre|vous|nous)\b|\bs'il\b|\bsans (?:reponse|retour|nouvelles) de (?:notre|ma) part\b|\bconsider(?:ez|er) que\b|\blorsque\b|\bdes que\b/;
const FRENCH_REJECTION = [
  // A refusal verb, never a promise: "ne donnerons pas suite", "ne donnerons
  // plus suite", "ne pouvons malheureusement pas donner une suite favorable",
  // "ne sommes pas en mesure de donner suite". One word may stand before "pas".
  // "Nous ne manquerons pas de donner suite" promises an answer.
  /\b(?:ne |n')(?:donnerons|donnons|pouvons|pourrons|allons|souhaitons|sommes) (?:\S+ )?(?:pas|plus) (?:en mesure de )?(?:donner )?(?:de |une )?suite\b/,
  /\bde ne pas donner (?:de |une )?suite\b/,
  // "n'a pas été retenu(e)", "n'avons pas retenu votre candidature"
  /\bpas (?:ete )?retenue?s?\b/,
  /\bpoursuivre (?:\S+ ){0,4}avec (?:d'autres|un autre|une autre) (?:candidat|profil)/,
  /\ble poste (?:a ete|est desormais|est deja) pourvu/,
];
const FRENCH_OFFER = [
  /\b(?:promesse|proposition) d'embauche\b/,
  /\blettre d'offre\b/,
  /\bproposition de contrat\b/,
  /\bplaisir de vous proposer (?:le|ce) poste\b/,
];
// An offer phrase after a refusal earlier in its sentence is a refused offer:
// "nous ne sommes pas en mesure de vous adresser une proposition d'embauche".
// The negated verb has to be one that refuses ("pouvons", "sommes", "allons"):
// "n'hésitez pas à consulter" and "n'oubliez pas de signer" carry the offer.
const FRENCH_NEGATION = /\b(?:ne |n')(?:pouvons|pourrons|sommes|serons|allons|souhaitons|envisageons|ferons|adresserons|proposerons|transmettrons|donnerons|donnons) (?:\S+ )?(?:pas|plus)\b|\baucune\b/;
const FRENCH_AUTO = [
  /\bbien recu votre candidature\b/,
  /\baccuse de reception\b/,
  /\breponse automatique\b/,
  /\bvotre candidature a bien ete (?:recue|enregistree|transmise|prise en compte)\b/,
  /\bconfirmation de (?:votre )?candidature\b/,
  // The conditional receipt on its own: no answer within N days means no.
  /\bsans (?:reponse|retour|nouvelles) de (?:notre|ma) part\b[^.!?;]*\bconsider(?:ez|er) que votre candidature\b/,
];
const FRENCH_ACTION = [
  /\btest technique\b/,
  /\bcas pratique\b/,
  /\b(?:evaluation|questionnaire) en ligne\b/,
  /\bmerci de (?:remplir|completer)\b/,
];
// An invitation: these say an interview is offered, set or confirmed, so they
// outrank receipt wording in the same message.
const FRENCH_INVITATION = [
  /\bvous rencontrer\b/,
  /\b(?:convier|inviter|convoquer) a un (?:premier )?entretien\b/,
  /\bvous proposer un (?:premier )?(?:entretien|echange)\b/,
  /\b(?:planifier|organiser|fixer|programmer) un (?:premier )?entretien\b/,
  /\bvotre (?:premier )?entretien (?:\S+ ){0,2}(?:est|a ete) (?:confirme|planifie|fixe|programme)\b/,
  /\b(?:seriez|etes)-vous disponible\b/,
];
// The format of an interview. In a receipt it describes the process ("notre
// processus comprend un entretien téléphonique"), so it is interview evidence
// only once no receipt wording has claimed the message.
const FRENCH_INTERVIEW_FORMAT = [
  /\bentretien (?:telephonique|en visio|video|en presentiel)\b/,
  /\bechange telephonique\b/,
];

function foldFrench(text) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[‘’ʼ`]/g, "'").replace(/\s+/g, ' ');
}

// A sentence ends at ! ? ; or a full stop. A dot after a single letter or a
// title ("M. Dupont", "Mme", "Dr", "S.A.") ends nothing.
const FRENCH_SENTENCE_END_RE = /[!?;]|(?<!(?:^|[\s(])(?:mme|mlle|mm|mr|dr|pr|me|st|ste|cf|ex|\p{L}))\./gu;

// The sentence around text[start, end), the part of it before the match, and
// the part after it up to the next comma: a condition there ("un entretien si
// votre profil correspond") governs the match, one after a comma ("un
// entretien jeudi, et nous vous recontacterons si...") starts its own clause.
// `ends` is the list of sentence-end offsets in `text`; frenchMatches() finds
// them once per text, so a long reply with many matches is not rescanned.
// `window`, when given, caps how far after the match the sentence is read
// (`clauseAfter`); liveFrenchInvite() reads only the end of `prefix`. So one
// very long sentence of refusals costs the same as a short one.
// The first value in a sorted list that is at least `at`, or Infinity.
function firstFrom(sorted, at) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < at) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? sorted[lo] : Infinity;
}

function frenchSentence(text, start, end, ends = [...text.matchAll(FRENCH_SENTENCE_END_RE)].map((m) => m.index), window = Infinity, marks = null) {
  let lo = 0;
  let hi = ends.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ends[mid] < start) lo = mid + 1;
    else hi = mid;
  }
  const from = lo > 0 ? ends[lo - 1] + 1 : 0;
  while (lo < ends.length && ends[lo] < end) lo++;
  const sentenceEnd = lo < ends.length ? ends[lo] : text.length;
  const to = Math.min(sentenceEnd, end + window);
  const rest = text.slice(end, to);
  const comma = rest.indexOf(',');
  const ctx = {
    sentence: text.slice(from, to),
    prefix: text.slice(from, start),
    clauseAfter: comma === -1 ? rest : rest.slice(0, comma),
  };
  // `window` shortens clauseAfter, not the clause: a condition further on in
  // it ("un entretien avec ... si votre profil correspond") still governs the
  // match. `marks` holds the commas and conditions of `text`, found once.
  if (marks) {
    const clauseEnd = Math.min(firstFrom(marks.commas, end), sentenceEnd);
    ctx.conditionAfter = firstFrom(marks.conditions, end) < clauseEnd;
  }
  return ctx;
}

// The first match of each pattern that passes `keep`, as matched text.
function frenchMatches(patterns, folded, keep = () => true, window = Infinity) {
  const hits = [];
  let ends = null;
  let marks = null;
  for (const re of patterns) {
    for (const m of folded.matchAll(new RegExp(re.source, `${re.flags}g`))) {
      ends ??= [...folded.matchAll(FRENCH_SENTENCE_END_RE)].map((e) => e.index);
      if (window !== Infinity) {
        marks ??= {
          commas: [...folded.matchAll(/,/g)].map((e) => e.index),
          conditions: [...folded.matchAll(new RegExp(FRENCH_CONDITIONAL.source, 'g'))].map((e) => e.index),
        };
      }
      if (keep(frenchSentence(folded, m.index, m.index + m[0].length, ends, window, marks))) {
        hits.push(m[0]);
        break;
      }
    }
  }
  return hits;
}

const outsideCondition = ({ prefix, clauseAfter, conditionAfter }) => !FRENCH_CONDITIONAL.test(prefix)
  && !(conditionAfter ?? FRENCH_CONDITIONAL.test(clauseAfter));
const affirmed = ({ prefix }) => !FRENCH_NEGATION.test(prefix);
const negated = ({ prefix }) => FRENCH_NEGATION.test(prefix);

// A French invitation the reply refuses ("nous ne pouvons pas vous proposer un
// entretien") or puts off to a later role ("vous proposer un entretien pour un
// futur poste"), the French side of withoutRefusedInvites() below.
//
// The refusal has to govern the invitation: it ends where the invitation
// starts, with at most an adverb ("ne pouvons malheureusement pas", "ne
// pouvons pas toutefois"), a short aside ("ne pouvons pas, nous le regrettons,
// vous proposer"), "en mesure de", "possible de" or "vous" between them. A
// refusal elsewhere in the sentence ("nous ne pourrons pas vous recevoir lundi
// et vous proposons un entretien mardi") leaves the invitation alone. Each
// match reads at most FRENCH_INVITE_WINDOW characters around it.
const FRENCH_INVITE_WINDOW = 300;
const FRENCH_ADVERB = String.raw`(?:malheureusement|toutefois|cependant|neanmoins|helas|encore|actuellement|aujourd'hui|donc|pour le moment|pour l'instant|a ce stade|a ce jour)`;
const FRENCH_ASIDE = String.raw`(?:, [^,]{1,60},)?`;
// Its own verbs rather than FRENCH_NEGATION's, which serve offers: recruiters
// also write as "je", "on" or in the conditional. A "pouvoir" verb may drop
// "pas" in formal letters ("nous ne pouvons vous proposer").
const FRENCH_REFUSING_VERB = String.raw`(?:decide|decidee?s?|decidons|choisi|choisie?s?|regret|regrette|regrettons|regrettent|desolee?s?|navree?s?|preferons|prefere|preferent|preferions|prefererions)`;
const FRENCH_REFUSED_TAIL = new RegExp(String.raw`(?:` + [
  String.raw`\b(?:ne |n')(?:nous )?(?:pouvons|pourrons|pourrions|peux|peut|pourrai|pourrais|pourra|pourrait|saurions|sommes|serons|serions|suis|serai|serais|est|sera|serait|allons|vais|va|souhaitons|souhaite|envisageons|ferons|adresserons|proposerons|transmettrons|donnerons|donnons)${FRENCH_ASIDE} (?:${FRENCH_ADVERB}${FRENCH_ASIDE} )?(?:pas|plus)`,
  String.raw`\b(?:ne |n')(?:pouvons|pourrons|pourrions|peux|peut|pourrai|pourrais|pourra|pourrait|saurions)(?: ${FRENCH_ADVERB})?`,
  String.raw`\bn'avons (?:pas|plus) pu`,
  // An infinitive refusal: "décidé de ne pas vous convier", "au regret de ne
  // pouvoir vous proposer", "préférons ne pas vous proposer". Only after a
  // decision or regret: "il serait dommage de ne pas vous rencontrer" invites.
  String.raw`\b${FRENCH_REFUSING_VERB}\b${FRENCH_ASIDE} (?:de )?ne (?:(?:pas|plus) )?(?:pouvoir|etre en mesure)`,
  String.raw`\b${FRENCH_REFUSING_VERB}\b${FRENCH_ASIDE} (?:de )?ne (?:pas|plus)`,
  // "..., ni un échange téléphonique" carries the refusal before it.
  String.raw`\bni(?: un| une| d'| de)?`,
].join('|') + String.raw`)(?:,? ${FRENCH_ADVERB})?${FRENCH_ASIDE}(?: pouvoir| etre en mesure)?(?: en mesure| possible)?${FRENCH_ASIDE}(?: de| d')?(?: vous)?`
  // "ne pouvons pas vous proposer un entretien téléphonique": the format
  // phrase sits after the refused verb.
  // "ne pouvons pas vous rencontrer en entretien téléphonique" too.
  + String.raw`(?: (?:proposer|organiser|planifier|fixer|programmer|accorder) (?:un |d'|de )(?:premier )?| (?:rencontrer|recevoir) (?:en|par|pour un|lors d'un))? ?$`);
// A later role, as invite-evidence.mjs reads English: right after the
// invitation ("un entretien pour un futur poste", "... à l'avenir"), or right
// before it under a conditional ("nous pourrions vous recontacter
// ultérieurement pour vous proposer un entretien"). "Fixer une date
// ultérieurement pour vous rencontrer", "votre futur manager" and "un autre
// poste" leave an invitation alone.
const FRENCH_LATER_ROLE = String.raw`(?:pour|lors d'|lors de|dans le cadre d'|dans le cadre de) ?(?:un|une|de|des|nos|notre|d'autres) (?:futur|future|futurs|futures|prochain|prochaine|prochains|prochaines) (?:poste|offre|opportunite|recrutement|besoin)s?\b(?! d(?:e |'))|a l'avenir\b(?! proche)|dans le futur(?= ?(?:[,.;:!?)]|$|pour\b|si\b|lorsqu|quand\b))`;
// A subject the reply kept from the email it answers ("Re:", "TR:", "Fwd:").
const FRENCH_REPLY_SUBJECT = /^\s*(?:re|tr|fw|fwd|ref)\s*:/;
const FRENCH_FUTURE_AFTER = new RegExp(String.raw`^[ ,]*(?:${FRENCH_LATER_ROLE})`);
const FRENCH_FUTURE_BEFORE = new RegExp(String.raw`\b(?:pourrions|pourrons|pourrait|pourraient|pourra|serions|serons susceptibles|sommes susceptibles)\b[^,:;]*\b(?:${FRENCH_LATER_ROLE}|(?:recontacter|revenir vers vous|reprendre contact)\b[^,:;]{0,40}\bulterieurement),? (?:pour|afin de) (?:vous )?$`);
// The refusal and later-role checks read the last FRENCH_INVITE_WINDOW
// characters of the prefix and run first; the sentence-wide condition check
// (#9645) runs only for a match they leave standing.
// "Nous ne pourrons pas vous rencontrer lundi, mais nous vous proposons un
// entretien mardi": a present-tense invitation offering another slot, or a
// question about availability ("pouvez-vous être disponible jeudi ?"). It
// counts only in a body that refuses an invitation; on its own a receipt uses
// the same words to describe the process ("une fois votre dossier étudié,
// nous vous proposons un entretien").
const FRENCH_INVITATION_NEW_SLOT = [
  /\bvous propos(?:ons|e|ent) un (?:premier |autre |nouvel )?(?:entretien|echange|creneau|rendez-vous)\b/,
  /\b(?:pouvez|pourriez|serez|seriez|etes)-vous (?:etre )?disponibles?\b/,
];
const liveFrenchInvite = (ctx) => {
  const near = ctx.prefix.slice(-FRENCH_INVITE_WINDOW);
  return !FRENCH_REFUSED_TAIL.test(near)
    && !FRENCH_FUTURE_BEFORE.test(near)
    && !FRENCH_FUTURE_AFTER.test(ctx.clauseAfter)
    && outsideCondition(ctx);
};

// Spanish rejections and receipts. Both came out Unknown, like the French ones
// above. A wrong Rejected can close a live application and a wrong receipt
// hides a message, so these read only what they know and leave the rest Unknown
// for the user. Left Unknown on purpose: "el puesto ya está cubierto" (it can be
// another opening), "tu perfil no encaja" (often followed by a role that does) and
// "no podemos continuar con tu candidatura" (often a missing document).
const SPANISH_YOURS = String.raw`(?:tu|su|vuestra) (?:candidatura|perfil|solicitud)`;
// No negation stands right before: "nunca has sido descartado", "jamás nos hemos ...".
const SPANISH_AFFIRMED = String.raw`\b(?<!\b(?:no|ni|nunca|jamas|tampoco) (?:nos )?)`;
const SPANISH_ASIDE = String.raw`(?:,? (?:lamentablemente|desafortunadamente|desgraciadamente|por desgracia|finalmente|en esta ocasion|esta vez)\b,?){0,3}`;
// "tu candidatura" up to its verb: nothing, or what it is for ("para el puesto de
// Backend"). A negation, a relative clause or another subject ends the reach:
// "nunca ha sido descartada", "sustituye a la que ha sido descartada". "Tu perfil
// de LinkedIn" and "tu solicitud de cambio de fecha" are not the application.
const SPANISH_YOURS_TO_VERB = String.raw`\b(?:tu|su|vuestra) (?:candidatura|(?:perfil|solicitud)(?! de (?!empleo\b)))(?: (?:para|a|al|en|como|de)\b(?:(?! (?:no|ni|nunca|jamas|tampoco|que|aunque|pero|cuando|y (?:el|la|los|las|tu|su|otr[oa]|un[oa]|es[ae]|est[ae]))\b)[^,:]){0,120}?)?${SPANISH_ASIDE}`;
const SPANISH_GO_ON = String.raw`(?:continuar|seguir|avanzar|proseguir|proceder)(?: adelante)?`;
const SPANISH_CHOSEN = String.raw`(?:pre)?(?:seleccionad|elegid|escogid)[oa]s?\b`;
const SPANISH_OTHERS = String.raw`(?:otr[oa]s?|un[oa]? otr[oa]) (?:candidat[oa]s?|candidaturas?|perfil(?:es)?|aspirantes?|personas?(?! para (?:el|la) \S+ de\b))\b`;
// The company decides; "has decidido no continuar" is the reader withdrawing.
const SPANISH_WE_DECIDED = String.raw`${SPANISH_AFFIRMED}(?:hemos|he|han|se ha|(?:empresa|equipo|cliente|compania) (?:(?!(?:no|ni|nunca|jamas|tampoco) )\S+ ){0,4}?ha) (?:decidido|optado por|acordado)${SPANISH_ASIDE}`;
const SPANISH_REJECTION = [
  // "hemos decidido no continuar con tu candidatura"
  String.raw`${SPANISH_WE_DECIDED} no ${SPANISH_GO_ON} con (?:${SPANISH_YOURS}|(?:tu|su) proceso)\b`,
  // "no seguiremos adelante con tu candidatura"
  String.raw`\bno (?:continuaremos|seguiremos|avanzaremos|vamos a ${SPANISH_GO_ON})(?: adelante)? con (?:${SPANISH_YOURS}|(?:tu|su) proceso)\b`,
  // "hemos decidido seguir adelante con otros candidatos"
  String.raw`${SPANISH_WE_DECIDED} ${SPANISH_GO_ON}(?: (?:en )?(?:el|este) proceso(?: de seleccion)?)? con ${SPANISH_OTHERS}`,
  // "hemos seleccionado a otra persona", "nos hemos decantado por otro perfil"
  String.raw`${SPANISH_AFFIRMED}(?:hemos|he|han) (?:finalmente )?(?:seleccionado a|elegido a|escogido a|optado por|decantado por|decidido por) ${SPANISH_OTHERS}`,
  // "no has sido seleccionado", "no has sido la persona elegida"
  String.raw`\bno (?:has|habeis) sido (?:(?:la persona|el candidato|la candidata) )?${SPANISH_CHOSEN}`,
  // "lamentamos informarle de que no ha sido seleccionado". Without the "le"
  // the subject can be anything ("la fecha no ha sido seleccionada").
  String.raw`\b(?:informarle|comunicarle|notificarle|le (?:informamos|comunicamos|notificamos))(?: de)? que${SPANISH_ASIDE} no ha sido ${SPANISH_CHOSEN}`,
  String.raw`${SPANISH_YOURS_TO_VERB} no (?:ha sido|ha resultado|fue) ${SPANISH_CHOSEN}`,
  String.raw`${SPANISH_YOURS_TO_VERB} no (?:ha pasado|pasa|pasara|avanza|avanzara) a la (?:siguiente|proxima) (?:fase|ronda|etapa)\b`,
  String.raw`\bno has (?:pasado a|superado) la (?:siguiente|proxima) (?:fase|ronda|etapa)\b`,
  // "tu candidatura ha sido descartada", "hemos descartado tu candidatura"
  String.raw`${SPANISH_YOURS_TO_VERB} (?:ha sido|ha quedado|fue) (?:descartad|rechazad|desestimad)[oa]\b`,
  String.raw`${SPANISH_AFFIRMED}has (?:sido|quedado) descartad[oa]\b`,
  String.raw`${SPANISH_AFFIRMED}hemos (?:descartado|desestimado|rechazado) ${SPANISH_YOURS}\b`,
].map((source) => new RegExp(source, 'g'));
// What may follow a rejection phrase: the end of its clause, the opening, the
// reason. Anything else can turn it around: "no has sido seleccionado aún",
// "... como método de acceso", "... y te ofrecemos otro puesto".
const SPANISH_TAIL = new RegExp(String.raw`^(?:/[oa]s?|\([oa]s?\))? ?(?:$|[,)]|(?:${[
  String.raw`(?:para|a|en|de) (?:el|la|este|esta|dicho|dicha|nuestr[oa]) (?:puesto|vacante|posicion|plaza|oferta|rol|proceso|siguiente fase|proxima fase)`,
  'para (?:continuar|seguir|avanzar)', 'de seleccion', 'del proceso', 'al puesto', 'por la empresa', 'en est[aeo]s? (?:ocasion|momentos?)',
  'que', 'cuy[oa]s?', 'con', 'mas', 'mejor', 'ya que', 'dado que', 'porque', 'por lo que', 'gracias', 'te deseamos', 'un saludo', 'saludos',
].join('|')})\b)`);
// "Si no te contactamos en 15 días, no has sido seleccionado", "pasadas dos
// semanas, entiende que ...", "todavía no has sido ...", "creía que has sido
// descartado". "Si bien" concedes a point; foldSpanish() keeps "sí" apart.
// "De momento no has sido seleccionado" is no final answer; "de momento hemos
// decidido no continuar" is one.
const SPANISH_CONDITION = String.raw`\b(?:${[
  String.raw`si(?! bien\b)|salvo|excepto|a menos que|siempre que|siempre y cuando|cuando|mientras|en caso|de lo contrario|de no \w+r|hasta (?:ahora|que|\w+r)`,
  String.raw`sin (?:respuesta|noticias|contacto|recibir|tu|su|el|la|los|las)|(?:pasad|transcurrid)[oa]s`,
  String.raw`entend(?:er|ere|eremos)|entiend[ae]|considera|considere|asume|significa|significara`,
  String.raw`(?:es posible|puede|podria ser) que|quiza|quizas|tal vez|todavia|aun(?! asi\b)|(?:de momento|por ahora|por el momento|actualmente)(?=(?:,? (?!(?:y|he|hemos|ha|han)\b)[^ ,]+){0,12}?,? no\b)`,
  String.raw`por error|sino|como(?= no\b)|(?:en )?ningun momento`,
  String.raw`crei\w*|pens(?:e|aba|abamos)|coment(?!arte\b|arle\b)\w+|dec(?:ia|iamos|ian)|dir[ae]\w*|dic(?:e|en|ho|iendo)|segun`,
].join('|')})\b`;
const SPANISH_CONDITION_RE = new RegExp(SPANISH_CONDITION);
// A condition right after the phrase governs it too ("..., salvo que nos envíes
// el título"). "No has sido seleccionado, pero si surge otra vacante ..." stands.
const SPANISH_CONDITION_NEXT = new RegExp(String.raw`^[^,]*?(?:,(?: (?:pero|solo|unicamente|aunque))*)? ?${SPANISH_CONDITION}(?! (?:surge|surgen|aparece|quieres|deseas|desea|te interesa|hay otra))`);
// What keeps an application open next to a refusal: another role, an interview,
// an offer, a missing document, a correction.
const SPANISH_MEETING = String.raw`(?:entrevista|videoentrevista|reunion|llamada|videollamada|charla|prueba|fase)`;
const SPANISH_MEETING_RE = new RegExp(String.raw`\b${SPANISH_MEETING}\b`);
const SPANISH_REQUEST = String.raw`(?:por favor,? |necesitamos que )(?:nos )?(?:envi|adjunt|complet|rellen|aport|reenvi|sub[ei])\w*(?! (?:\S+ )?encuesta)|envianos|enviame|adjunta|reenvia|reenvianos|vuelve a enviar\w*`;
const SPANISH_REQUEST_RE = new RegExp(String.raw`\b(?:${SPANISH_REQUEST})\b`);
// "tu candidatura para Datos está", "seguimos", "mantendremos tu candidatura" ...
const SPANISH_STILL = String.raw`(?<!\bno )(?:sigue|continua|sigues|continuas|seguimos|continuamos|estamos|permanece|(?:conserv|manten|mantien|mantendr)\w+ ${SPANISH_YOURS}|${SPANISH_YOURS} (?:(?!no )\S+ ){0,8}?esta)`;
const SPANISH_OPEN = new RegExp(String.raw`\b(?:${[
  String.raw`(?:invitar|citar|convocar|proponer)(?:te|le|os) (?:\S+ ){0,4}${SPANISH_MEETING}`,
  String.raw`(?:te|le|os) (?:invitamos|citamos|convocamos|esperamos) (?:\S+ ){0,4}${SPANISH_MEETING}`,
  String.raw`(?:te|le|os) (?:ofrec|propon)\w+|ofrecer(?:te|le)|hacer(?:te|le) una`,
  String.raw`(?:gustaria|encantaria|queremos|querriamos|interesaria) (?:\S+ ){0,3}?(?:ver|conocer|entrevistar|proponer|hablar|contar|valorar|considerar|presentar|retomar)(?:te|le|os)?`,
  String.raw`retom\w+|renunci\w+|anadid[oa]|es tuy[oa]|para ti|contigo y con|(?:y|ademas de|junto) (?:contigo|a ti|ti)|en paralelo`,
  String.raw`(?:tu|su|la) (?:proxima )?entrevista (?:\S+ ){0,8}?(?:sigue|se mantiene|esta confirmada|queda confirmada|sera|es el)`,
  String.raw`${SPANISH_STILL} (?:\S+ )?(?:abiert[oa]|activ[oa]|viv[oa]|adelante|en (?:curso|proceso|marcha|estudio|revision|el proceso|ello)|valorando|revisando|estudiando|considerando|contando)(?! (?:\S+ ){0,3}(?:base de datos|bolsa|portal))`,
  String.raw`(?<!no )has sido (?:pre)?(?:seleccionad|elegid)[oa]`,
  String.raw`(?:tenemos|hay|existe|abrimos) (?:\S+ ){0,3}?otr[oa]s? (?:\S+ )?(?:vacantes?|puestos?|posicion(?:es)?|ofertas?|oportunidad(?:es)?|procesos?)`,
  String.raw`pasas|pasar(?:la|lo|te|emos)|pasamos|trasladar\w*|te (?:llamara|contactara|escribira)n?`,
  String.raw`pero (?:yes|yo|creemos|pensamos|encaja\w*|podrias?)`,
  String.raw`falta|faltan|incomplet[oa]s?|error|erroneo|equivoc\w+|fallo|ignora (?:el|nuestro)`,
  String.raw`sigues siendo|lista de (?:espera|reserva)|te llam(?:o|are|aremos)|llama(?:me|nos)|(?<!no )ha pasado al?|pendiente de (?!nuestr|futur)`,
  SPANISH_REQUEST,
].join('|')})\b`);
const SPANISH_LATER = /\b(?:futur[oa]s? (?:proces|vacant|ofert|oportunidad|ocasi|posicion|puesto|seleccion)\w*|(?:proces|vacant|ofert|oportunidad|ocasi|posicion|puesto)\w* futur[oa]s?|en (?:el|un) futuro|mas adelante)\b/;
// `sentence` without its clauses about a later opening: "te ofrecemos el puesto
// junior y guardaremos tu CV para futuras ofertas" still offers the first.
const withoutLater = (sentence) => sentence.split(/(?<=,) ?| (?=(?:y|e|pero|aunque) )/).filter((clause) => !SPANISH_LATER.test(clause)).join(' ');
// A turn after the refusal ("pero no es así", "en su lugar ...") can take it
// back, unless it only files the CV or wishes well. "Mantendremos tu candidatura
// abierta" and "te animamos a continuar con el proceso" do take it back. A turn
// left at its comma is one whose clause withoutLater() dropped.
const SPANISH_COURTESY = String.raw`(?:${[
  String.raw`(?:guard|conserv|manten|mantien|mantendr)\w+ (?:\S+ ){0,2}?(?:cv|curriculum|datos)`,
  String.raw`(?:guard|conserv|manten|mantien|mantendr)\w+ (?:\S+ ){0,2}?(?:perfil|candidatura|solicitud) (?:\S+ )?en (?:\S+ )?(?:base de datos|bolsa|cartera|archivo|registro)`,
  String.raw`anim\w+ a(?! (?:continuar|seguir|avanzar) (?:con|en) (?:el|este|tu|nuestro) proceso)`,
  String.raw`dese\w+ (?:\S+ ){0,3}?(?:suerte|exitos?|mejor)`,
  String.raw`agradec\w+ (?:\S+ ){0,3}?(?:interes|tiempo|confianza|participacion|esfuerzo|dedicacion|candidatura|hayas|haber)`,
].join('|')})\b`;
const SPANISH_TURN = new RegExp(String.raw`\b(?:pero|sin embargo|no obstante|en su lugar|en cambio|asi que|ahora|y no)\b(?!,$|,? (?:si (?:surge|surgen|aparece|hay)\b|(?:\S+ ){0,3}?${SPANISH_COURTESY}))`);
const SPANISH_RECEIPT = [
  String.raw`${SPANISH_AFFIRMED}(?:hemos|he) recibido (?:(?:correctamente|con exito|ya) )?(?:${SPANISH_YOURS}|(?:tu|su) (?:cv|curriculum|inscripcion))\b`,
  String.raw`${SPANISH_YOURS_TO_VERB} (?:ha sido|fue|se ha) (?:(?:correctamente|ya) )?(?:recibid|registrad|enviad)[oa]\b`,
  String.raw`${SPANISH_AFFIRMED}te has inscrito (?:correctamente )?(?:en|a) `,
].map((source) => new RegExp(source, 'g'));
// A receipt is filed away unread, so it may hold nothing but these words, names
// and the opening. One word of anything else ("te ofrecemos", "el 12 de enero",
// "Marta te escribirá") and the user reads the message.
const SPANISH_ROUTINE_PHRASE = new RegExp(String.raw`\b(?:${[
  String.raw`candidatura recibida|confirmacion de (?:recepcion|(?:tu |su )?(?:candidatura|inscripcion|solicitud))`,
  String.raw`gracias por enviar(?:nos)? (?:tu|su) (?:candidatura|solicitud|perfil|cv|curriculum)`,
  String.raw`no (?:respond|contest)\w+|no pod(?:emos|remos) (?:responder|contestar|contactar|atender) (?:individualmente )?a tod[oa]s`,
  String.raw`est[eo] es un|con nosotros|si tienes (?:alguna duda|dudas|preguntas)|buen[oa]s (?:dias|tardes)|mucha suerte`,
  String.raw`(?:mensaje|correo|email|e-mail) (?:generado )?automatic(?:o|amente)`,
].join('|')})\b`, 'g');
const SPANISH_ROUTINE_WORD = new RegExp(String.raw`^(?:${[
  'a|al|con|de|del|e|el|la|las|lo|los|en|este|esta|estos|estas|ha|han|has|haber|he|hemos|le|mas|nos|nuestr[oa]s?|o|para|por|que|se|sido|su|sus|te|tu|tus|un|una|unos|y',
  'hola|estimad[oa]s?|gracias|muchas|agradecemos|saludos?|cordial|atentamente|cordialmente|equipo|seleccion|talento|recursos|humanos|rrhh|favor',
  'candidat[oa]s?|candidaturas?|solicitud(?:es)?|perfil|cv|curriculum|inscripcion|inscrito|puesto|vacante|posicion|oferta|proceso|empresa|interes|confianza|tiempo',
  'confirmacion|correctamente|exito|inscribirte|postularte|formar|parte|trabajar|mostrado|usar|web|pagina|consulta',
  '(?:revis|valor|analiz|evalu|estudi)(?:aremos|ara|aran|ando)(?:la|lo)?|estamos|detenidamente|atencion|cuidado',
  'pondremos|pondra|pondran|contacto|contigo|contactaremos|contactara|contactaran|avisaremos|informaremos|responderemos|antes|posible|breve|pronto|proximos|proximas|dias?|semanas?|plazo|maximo|novedades|debido|alto|volumen|numero|recibidas|recibimos',
].join('|')})$`);
// Conditions are known as whole phrases: "si no te contactamos en 15 días, entiende
// que no has sido seleccionado", "si tu perfil encaja, te llamaremos para una
// entrevista". Word by word, "si no recibimos tu CV en dos días" would pass.
const SPANISH_DAYS = String.raw`(?:\d{1,2}|un|una|dos|tres|cuatro) (?:dias?|semanas?|mes)(?: habiles| laborables)?`;
const SPANISH_WITHIN = String.raw`(?:(?:en|antes de|dentro de)(?: (?:el|un) plazo(?: maximo)? de)? ${SPANISH_DAYS})`;
const SPANISH_ROUTINE_CONDITION = new RegExp(String.raw`\b(?:${[
  String.raw`si(?: ${SPANISH_WITHIN})? no (?:(?:te|le) (?:contactamos|llamamos|escribimos)|contactamos contigo|(?:recibes|recibe|has recibido|ha recibido|tienes|tiene) (?:respuesta|noticias)(?: nuestras)?)(?: ${SPANISH_WITHIN})?`,
  String.raw`(?:pasad|transcurrid)[oa]s ${SPANISH_DAYS}(?: sin (?:respuesta|noticias)(?: nuestras)?)?`,
  'en caso de no (?:haber sido seleccionad[oa]|recibir (?:respuesta|noticias))',
  '(?:(?:entiende|entienda|considera|considere|entenderemos) que )?(?:no (?:has|ha) sido seleccionad[oa]|tu candidatura (?:ha sido descartada|no ha sido seleccionada))',
  String.raw`si (?:tu|su) (?:perfil|candidatura) (?:encaja|se ajusta|coincide|cumple)(?: (?:con|a))?(?: (?:lo que (?:buscamos|necesitamos)|(?:los|nuestros) requisitos|(?:el|la|nuestra) (?:puesto|vacante|oferta|posicion)))?`,
  '(?:te|le) (?:llamaremos|contactaremos) para una entrevista', 'si hay novedades', '(?:te|le) avisaremos por correo',
].join('|')})\b`, 'g');
// A name or a job title, by its capitals: after "Hola", a preposition or the
// sign-off, and on one line: what follows "Hola Ana," is the message. Runs before
// the text is folded.
const SPANISH_NAME = /(?<=\b(?:[Hh]ola,?|[Ee]stimad[oa]|de|en|a|para|por|con|oferta|[Ss]aludos?,?|[Aa]tentamente,?)\s+)\p{Lu}[\p{L}\p{M}\p{N}&+#/-]*(?:\.[\p{L}\p{M}\p{N}]+)*(?:,?[ \t\u00a0]+(?:de[ \t\u00a0]+)?\p{Lu}[\p{L}\p{M}\p{N}&+#/-]*(?:\.[\p{L}\p{M}\p{N}]+)*){0,6}/gu;
const SPANISH_SMALL_TALK = /^¿? ?(?:(?:tienes|tiene|alguna) (?:(?:alguna|mas) )?(?:dudas?|preguntas?|consultas?)|y ahora que|que pasa ahora|cuales son los siguientes pasos) ?\?$/;
// The message a reply quotes, in ">" lines or below its own text, says nothing new.
// The line goes with its ending, so the text around it stays one sentence.
const SPANISH_QUOTED_LINE = /^[ \t]*>.*(?:\r?\n|$)/gm;
const SPANISH_QUOTED = /\bescribio ?:|-{2,} ?mensaje (?:original|reenviado)|\bde: .{1,200}\b(?:enviado|fecha): /;
const SPANISH_REPLY_SUBJECT = /^\s*(?:re|rv|fw|fwd)\s*:/;
// The dot of "Sr.", "S.L." or "Node.js" ends no sentence. "?" stays with its
// sentence, so a question can be told from a statement.
const SPANISH_SENTENCE_END = /[!;]|(?<=\?)|(?<!(?:^|[^\p{L}])(?:\p{L}|sr|sra|srta|dr|dra|dna|dpto|depto|ref|num|ej))\.(?=\s|$)/u;

// As foldFrench(), with "sí" (yes) kept apart from "si" (if).
const foldSpanish = (text) => foldFrench(text.normalize('NFC').replace(/(?<!\p{L})sí(?!\p{L})/giu, 'yes'));

// Text in quotation marks is an example, a title or someone else's words. Its
// spaces become SPANISH_IN_QUOTES, which no pattern matches, before the text is
// cut into sentences: a quotation can hold several.
const SPANISH_IN_QUOTES = '\u0001';
const SPANISH_QUOTATION = /«[^»]*(?:»|$)|“[^”]*(?:”|$)|(?<![\p{L}\p{M}\p{N}])(?:"[^"]*"|['‘][^'’]*['’](?![\p{L}\p{M}\p{N}]))/gu;
const withoutQuotations = (text) => text.replace(SPANISH_QUOTATION, (quotation) => quotation.replaceAll(' ', SPANISH_IN_QUOTES));

// The sentences of `text`, each with the place of its first condition and, in
// `stated`, the same sentence with its quotations blocked. A blank line ends a
// sentence too.
const spanishSentences = (text) => withoutQuotations(foldSpanish(text.replace(SPANISH_QUOTED_LINE, '').replace(/\r?\n\s*\n/g, ' ; ')).split(SPANISH_QUOTED, 1)[0])
  .split(SPANISH_SENTENCE_END)
  .map((sentence) => sentence.trim())
  .map((stated) => ({ stated, sentence: stated.replaceAll(SPANISH_IN_QUOTES, ' ') }))
  .map(({ stated, sentence }) => ({ stated, sentence, condition: sentence.search(SPANISH_CONDITION_RE), question: sentence.endsWith('?') }));

// The phrases of `patterns` that `sentences` state: in no question, in no
// quotation marks, under no condition, and with a tail `follows` accepts. A
// sentence that runs on for longer than a real one is left alone: what turns the
// phrase around could stand anywhere in it.
const SPANISH_TAIL_LIMIT = 400;
function spanishStated(patterns, sentences, follows = () => true) {
  return patterns.flatMap((pattern) => {
    for (const [at, { stated, sentence, condition, question }] of sentences.entries()) {
      if (question) continue;
      for (const m of stated.matchAll(pattern)) {
        const end = m.index + m[0].length;
        if (condition !== -1 && condition < end) break;
        if (sentence[m.index - 1] === '"') continue;
        if (sentence.length - end > SPANISH_TAIL_LIMIT) continue;
        const after = sentence.slice(end);
        if (!SPANISH_CONDITION_NEXT.test(after) && follows(after, at)) return [sentence.slice(m.index, end)];
      }
    }
    return [];
  });
}

// A question that waits for an answer: "tenemos otra vacante, ¿te interesa?".
const spanishAsks = ({ sentence, question }) => question && !SPANISH_SMALL_TALK.test(sentence);

// A subject the reply kept ("Re: ...") says nothing new either.
const spanishSubject = (subject) => (SPANISH_REPLY_SUBJECT.test(foldSpanish(subject)) ? [] : spanishSentences(subject));

function spanishRejections(subject, body) {
  const sentences = [...spanishSubject(subject), ...spanishSentences(body)];
  const open = sentences.some((s) => spanishAsks(s) || SPANISH_OPEN.test(withoutLater(s.sentence)));
  if (open) return [];
  const turns = (text) => SPANISH_TURN.test(withoutLater(text));
  const lastTurn = sentences.reduce((last, s, at) => (turns(s.sentence) ? at : last), -1);
  return spanishStated(SPANISH_REJECTION, sentences, (after, at) => SPANISH_TAIL.test(after) && !turns(after) && lastTurn <= at);
}

function spanishReceipts(subject, body) {
  if (SPANISH_MEETING_RE.test(foldSpanish(subject))) return [];
  const found = spanishStated(SPANISH_RECEIPT, [...spanishSubject(subject), ...spanishSentences(body)]);
  if (found.length === 0 || spanishSentences(body).some((s) => SPANISH_REQUEST_RE.test(s.sentence))) return [];
  const routine = (s) => {
    if (s.question) return !spanishAsks(s);
    const phrases = [...(s.condition === -1 ? [] : [SPANISH_ROUTINE_CONDITION]), ...SPANISH_RECEIPT, SPANISH_ROUTINE_PHRASE];
    return phrases.reduce((rest, phrase) => rest.replace(phrase, ' '), s.sentence)
      .split(/[^\p{L}\p{M}\p{N}@-]+/u).every((word) => !word || SPANISH_ROUTINE_WORD.test(word));
  };
  const unnamed = (text) => text.replace(SPANISH_NAME, '');
  return [...spanishSubject(unnamed(subject)), ...spanishSentences(unnamed(body))].every(routine) ? found : [];
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Where each keyword stands in `text`, matched case-insensitively.
const keywordHits = (text, keywords) => keywords.flatMap((kw) => [...text.matchAll(new RegExp(escapeRegExp(kw), 'gi'))]
  .map((m) => ({ start: m.index, end: m.index + m[0].length })));

// `text` with the spans blanked to spaces, offsets kept.
function blankSpans(text, spans) {
  let out = '';
  let at = 0;
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    if (end <= at) continue;
    const from = Math.max(start, at);
    out += text.slice(at, from) + ' '.repeat(end - from);
    at = end;
  }
  return out + text.slice(at);
}

/**
 * `text` with every refused invitation blanked to spaces, offsets kept.
 *
 * A reply that refuses the interview ("we have decided not to invite you to
 * interview", "we may invite you to interview in the future") contains the
 * invite wording too. lib/invite-evidence.mjs finds the refusals from the
 * generic anchors ("invite you", "invitation") and from the places `keywords`
 * occur in `text` (matched case-insensitively), and each refusal covers the rest of its
 * clause, so "not able to invite you to a phone screen" refuses "phone screen"
 * as well. When a refused invitation sits outside `subject` ({start, end} in
 * `text`), the subject is blanked too: a reply keeps the "Interview invitation"
 * subject of the email it refuses, as invite-match.mjs reads it. Only an
 * invitation counts for that, an anchor or a `subjectKeywords` hit: "there is
 * no deadline" refuses an action word, and the subject "Please complete the
 * assessment" still asks for something. The callers below
 * match with substring checks (a bare "schedule" among them), so the refusals
 * are blanked out of the text rather than filtered from a list of hits.
 *
 * @param {string} text
 * @param {string[]} keywords
 * @param {{start: number, end: number}} subject
 * @param {string[]} [subjectKeywords] the keywords whose refusal drops the subject
 * @returns {string}
 */
function withoutRefusedInvites(text, keywords, subject, subjectKeywords = keywords, options = {}) {
  const find = (kws) => keywordHits(text, kws);
  const refused = refusedInviteSpans(text, find(keywords), options);
  if (!refused.length) return text;
  const inSubject = (r) => r.start >= subject.start && r.end <= subject.end;
  const refusedInvitation = refused.some((r) => !inSubject(r))
    && refusedInviteSpans(text, find(subjectKeywords), options).some((r) => !inSubject(r));
  return blankSpans(text, refusedInvitation ? [...refused, subject] : refused);
}

export function classifyReply(cand) {
  const subject = cand.subject || '';
  const body = cand.body_snippet || '';
  const text = `${cand.from || ''} ${subject} ${body}`;
  const subjectAt = String(cand.from || '').length + 1;
  const textLower = text.toLowerCase();
  const signal = cand.signal || '';

  const evidence = [];

  // Define keyword match helper (case-insensitive)
  const check = (keywords, haystack = textLower) => {
    let found = false;
    for (const kw of keywords) {
      if (haystack.includes(kw.toLowerCase())) {
        evidence.push(kw);
        found = true;
      }
    }
    return found;
  };
  const folded = foldFrench(text);
  // Records what matched, so the evidence lists the French phrase too.
  const checkFrench = (patterns, keep, haystack = folded, window = Infinity) => {
    const hits = frenchMatches(patterns, haystack, keep, window);
    evidence.push(...hits);
    return hits.length > 0;
  };
  const checkSpanish = (find) => {
    const hits = find(subject, body);
    evidence.push(...hits);
    return hits.length > 0;
  };
  // As withoutRefusedInvites() does for English: when the body refuses an
  // invitation, an interview phrase that appears only in the subject ("Re:
  // Entretien téléphonique") does not count.
  const frenchInvitePatterns = [...FRENCH_INVITATION, ...FRENCH_INTERVIEW_FORMAT];
  // The tail tests come first: they read at most FRENCH_INVITE_WINDOW
  // characters, and a body of live invitations never passes them, so
  // outsideCondition() (which reads the whole sentence) runs only on a refusal.
  const frenchBodyRefuses = frenchMatches(frenchInvitePatterns, foldFrench(body), (ctx) => {
    const near = ctx.prefix.slice(-FRENCH_INVITE_WINDOW);
    return (FRENCH_REFUSED_TAIL.test(near) || FRENCH_FUTURE_BEFORE.test(near)
      || FRENCH_FUTURE_AFTER.test(ctx.clauseAfter)) && outsideCondition(ctx);
  }, FRENCH_INVITE_WINDOW).length > 0;
  // Only a subject the reply kept ("Re: Entretien téléphonique") is dropped; a
  // new one ("Entretien reporté - seriez-vous disponible jeudi ?") still counts.
  const keptSubject = FRENCH_REPLY_SUBJECT.test(foldFrench(subject));
  const foldedInvite = frenchBodyRefuses && keptSubject ? foldFrench(`${cand.from || ''} ${body}`) : folded;
  // The new-slot invitation counts before the receipt and action checks, as
  // FRENCH_INVITATION does.
  const frenchNewSlot = frenchBodyRefuses
    && frenchMatches(FRENCH_INVITATION_NEW_SLOT, foldedInvite, liveFrenchInvite, FRENCH_INVITE_WINDOW).length > 0;
  const frenchInvitation = frenchNewSlot
    || frenchMatches(FRENCH_INVITATION, foldedInvite, liveFrenchInvite, FRENCH_INVITE_WINDOW).length > 0;

  // 1. Noise keywords (checked first to separate alerts/leads from actual interviews)
  const noiseKeywords = [
    '邀请投递', '抢面试先机', '近期热招', '立即投递', '热招职位', '订阅职位', '职位推荐', '推荐职位',
    'job alert', 'invitation to apply', 'recommended jobs', 'newsletter', 'marketing digest', 'job recommendation', 'suggested jobs'
  ];

  // 2. Offer keywords — specific phrases only. A bare 'offer' substring is deliberately
  //    excluded: it collides with rejection wording such as 'unable to offer' (see
  //    rejectionKeywords) and would mis-type rejections as offers.
  const offerKeywords = [
    '录取通知书', '录用信', '录用通知', '录用', '薪资确认', '入职协议', '意向书',
    'offer letter', 'employment agreement', 'job offer', 'congratulations on the offer', 'compensation details', 'pleased to offer'
  ];

  // 3. Rejected keywords
  const rejectionKeywords = [
    '很遗憾', '暂不匹配', '不合适', '未能进入下一轮', '感谢您的时间', '未通过', '不再考虑', '决定不推进',
    'unfortunately', 'not a match', 'not matching', 'decided not to proceed', 'decided not to move forward', 'not to move forward with', 'not to progress', 'will not be moving forward', 'position has been filled', 'role has been closed', 'unable to offer'
  ];

  // 4. Auto-confirmation keywords
  const autoKeywords = [
    '自动回复', '收到您的申请', '申请已收到', '投递成功', '确认收到',
    'thank you for applying', 'application received', 'received your application', 'auto-confirmation', 'confirmation of application', 'automatic reply'
  ];

  // 5. Need Action keywords
  const actionKeywords = [
    '补充信息', '提供信息', '完成测评', '在线测评', '笔试题', '做个测试', '截止日期前', '截止时间',
    'complete a form', 'provide information', 'finish an assessment', 'coding challenge', 'online test', 'respond by a deadline', 'pick a time', 'schedule a time', 'book a time',
    'complete assessment', 'take a test', 'assessment', 'coding test', 'deadline', 'fill out', 'complete the form', 'provide details', 'submit info'
  ];

  // 6. Interview keywords
  const interviewKeywords = [
    '邀您面试', '邀约面试', '微信小程序面试', 'AI微信小程序', '面试形式', '面试时间', '面试时长', '安排面试', '预约面试', '首轮面试', '视频面试', '电话面试', '现场面试', '面试邀请', '面试流程', '简历通过',
    'interview invitation', 'schedule an interview', 'scheduling link', 'ai interview', 'video interview', 'phone screen', 'onsite interview', 'final round', 'invite you to interview', 'interview request', 'interview schedule'
  ];

  // 7. Responded keywords
  const respondedKeywords = [
    '联系您', '回复您', '想沟通', '想聊聊', '进一步沟通',
    'would like to chat', 'reach out', 'connect with you', 'hiring manager responded'
  ];

  const isNoise = check(noiseKeywords);
  if (isNoise) {
    return {
      type: 'Noise',
      evidence: Array.from(new Set(evidence)),
      suggestedTrackerUpdate: 'none'
    };
  }

  // Rejection is decided before Offer: an explicit rejection signal or rejection
  // wording (e.g. 'unable to offer', or 'we will not be sending an offer letter'
  // which still contains the 'offer letter' phrase) must win even when offer-ish
  // phrasing is present. Deciding Offer first would type such replies as Offer and
  // push a spurious Offer tracker update.
  // "No has sido seleccionado para el puesto senior. We invite you to interview for
  // the junior role": the invitation or offer in another language is live.
  const invitesElsewhere = () => {
    const own = body.replace(SPANISH_QUOTED_LINE, '');
    const live = withoutRefusedInvites(own, interviewKeywords, { start: 0, end: 0 }).toLowerCase();
    return frenchInvitation || [...interviewKeywords, ...offerKeywords].some((kw) => live.includes(kw.toLowerCase()))
      || inviteEvidence({ text: own, from: cand.from || '' }).direct;
  };
  const hasRejectionKeywords = check(rejectionKeywords)
    || checkFrench(FRENCH_REJECTION, outsideCondition)
    || checkFrench(FRENCH_OFFER, negated)
    || checkSpanish((...parts) => {
      const hits = spanishRejections(...parts);
      return hits.length > 0 && invitesElsewhere() ? [] : hits;
    });
  const isRejected = signal === 'rejection' || hasRejectionKeywords;
  if (isRejected) {
    if (signal === 'rejection' && !evidence.includes('rejection')) evidence.push('rejection');
    return {
      type: 'Rejected',
      evidence: Array.from(new Set(evidence)),
      suggestedTrackerUpdate: 'Rejected'
    };
  }

  const hasOfferKeywords = check(offerKeywords) || checkFrench(FRENCH_OFFER, affirmed);
  const isOffer = signal === 'offer' || hasOfferKeywords;
  if (isOffer) {
    if (signal === 'offer' && !evidence.includes('offer')) evidence.push('offer');
    return {
      type: 'Offer',
      evidence: Array.from(new Set(evidence)),
      suggestedTrackerUpdate: 'Offer'
    };
  }

  // The interview, action and scheduling wording below is read only outside a
  // refused invitation, so a rejection that says "we have decided not to invite
  // you to interview" is not an Interview. Everything else still reads the
  // whole text. The parts are joined with newlines here, so a refusal in the
  // subject ends with it instead of running on into the body; offsets match
  // `text`, whose separators are one character too.
  // A French refusal drops a kept "Re:" subject from the English reading too;
  // spaces keep the body's offsets. A caller's interview signal keeps it: the
  // signal outranks the refusal, and the receipt check below reads the subject.
  const frenchDropsSubject = frenchBodyRefuses && keptSubject && signal !== 'interview_invite';
  const liveSubject = frenchDropsSubject ? ' '.repeat(subject.length) : subject;
  const replyText = `${cand.from || ''}\n${liveSubject}\n${body}`;
  const subjectSpan = { start: subjectAt, end: subjectAt + subject.length };
  const live = withoutRefusedInvites(replyText, [...interviewKeywords, ...actionKeywords], subjectSpan, interviewKeywords);
  const liveLower = live.toLowerCase();
  // Requests are read with each refusal cut at "until": a prerequisite about an
  // interview is not an invitation, but "until you complete the assessment for
  // the phone screen" still asks for the assessment. Without an "until" the two
  // readings are the same.
  const requestLower = /\buntil\b/i.test(replyText)
    ? withoutRefusedInvites(replyText, [...interviewKeywords, ...actionKeywords], subjectSpan,
      interviewKeywords, { prerequisite: false }).toLowerCase()
    : liveLower;

  // Evidence pass (#6167): a real invite often opens with "thank you for your
  // application". A calendar invite, booking link or proposed time outranks
  // everything below; a direct invitation without one (a named sender, "we
  // would like to invite you to an interview") skips the receipt check and is
  // an Interview unless it asks for an action first. Receipt wording alone
  // still reads as one. Dates are read relative to when the email arrived.
  const received = new Date(cand?.received_at ?? cand?.receivedAt ?? cand?.email_date ?? cand?.date ?? NaN);
  const invite = inviteEvidence({ subject: frenchDropsSubject ? '' : subject, text: body, from: cand.from || '', ...(Number.isNaN(received.getTime()) ? {} : { date: received }) });
  // A cancelled interview, with nothing offered instead, is for the user to read:
  // the interview words below would suggest Interview.
  if (invite.calledOff) {
    return {
      type: 'Unknown',
      evidence: ['interview called off, nothing else invites'],
      suggestedTrackerUpdate: 'Needs Review'
    };
  }
  // An interview that still has to be booked ("pick a time", a Calendly link) is
  // a Need Action below, as before; the evidence only keeps it from reading as a receipt.
  // An assessment the reply only mentions as a later step ("si votre profil
  // correspond, nous vous inviterons à un test technique") asks for nothing yet.
  const isAction = check(actionKeywords, requestLower) || checkFrench(FRENCH_ACTION, outsideCondition);
  if (invite.invite && invite.strong > 0 && !isAction) {
    return {
      type: 'Interview',
      evidence: Array.from(new Set([...evidence, ...invite.reasons])),
      suggestedTrackerUpdate: 'Interview'
    };
  }

  // A French receipt that goes on to invite ("bien reçu votre candidature et
  // aimerions vous proposer un entretien") is the invite, and one that asks for
  // something ("merci de compléter le questionnaire") is a Need Action.
  // A caller's interview signal outranks receipt wording in either language,
  // as a French invitation does.
  const isAuto = (signal !== 'interview_invite' && check(autoKeywords))
    || (!frenchInvitation && signal !== 'interview_invite' && !isAction && (checkFrench(FRENCH_AUTO) || checkSpanish(spanishReceipts)));
  if (isAuto && !invite.invite) {
    return {
      type: 'Auto-confirmation',
      evidence: Array.from(new Set(evidence)),
      suggestedTrackerUpdate: 'none'
    };
  }

  if (isAction) {
    const hasSchedulingWording = liveLower.includes('schedule') || liveLower.includes('pick a time') || liveLower.includes('book a time') || liveLower.includes('book a slot') ||
                                 liveLower.includes('choose a time') || liveLower.includes('select a time') || liveLower.includes('appointment') ||
                                 live.includes('预约') || live.includes('选择时间') || live.includes('选择面试') || live.includes('安排时间');
    return {
      type: 'Need Action',
      evidence: Array.from(new Set(evidence)),
      // A confirmed invite that also asks for something ("please provide ...") stays an Interview.
      suggestedTrackerUpdate: (invite.invite || hasSchedulingWording || frenchInvitation) ? 'Interview' : 'Responded'
    };
  }

  // "If selected, a recruiter will contact you to schedule an interview" says
  // what may happen later, as FRENCH_CONDITIONAL does for French. A promise to
  // "reach out" under the same condition is no answer yet either.
  const decided = (reading, keywords) => blankSpans(reading, undecidedInvites(reading, keywordHits(reading, keywords))).toLowerCase();
  const hasInterviewKeywords = check(interviewKeywords, decided(live, interviewKeywords))
    || checkFrench(frenchInvitePatterns, liveFrenchInvite, foldedInvite, FRENCH_INVITE_WINDOW)
    || (frenchBodyRefuses && checkFrench(FRENCH_INVITATION_NEW_SLOT, liveFrenchInvite, foldedInvite, FRENCH_INVITE_WINDOW));
  const isInterview = signal === 'interview_invite' || hasInterviewKeywords || invite.invite;
  if (isInterview) {
    if (signal === 'interview_invite' && !evidence.includes('interview_invite')) evidence.push('interview_invite');
    return {
      type: 'Interview',
      evidence: Array.from(new Set(invite.invite ? [...evidence, ...invite.reasons] : evidence)),
      suggestedTrackerUpdate: 'Interview'
    };
  }

  const hasRespondedKeywords = check(respondedKeywords, decided(replyText, respondedKeywords));
  const isResponded = signal === 'update' || hasRespondedKeywords;
  if (isResponded) {
    if (signal === 'update' && !evidence.includes('update')) evidence.push('update');
    return {
      type: 'Responded',
      evidence: Array.from(new Set(evidence)),
      suggestedTrackerUpdate: 'Responded'
    };
  }

  const recruitingTerms = [
    'application', 'career', 'job', 'recruiter', 'hiring', 'interview', 'resume',
    '简历', '职位', '招聘', '应聘'
  ];
  const isRecruiting = recruitingTerms.some(term => textLower.includes(term.toLowerCase()));
  if (isRecruiting) {
    return {
      type: 'Unknown',
      evidence: [],
      suggestedTrackerUpdate: 'Needs Review'
    };
  }

  return {
    type: 'Unknown',
    evidence: [],
    suggestedTrackerUpdate: 'Needs Review'
  };
}

