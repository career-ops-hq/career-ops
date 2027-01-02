/**
 * utils/privacy-filter.mjs — opt-in contact-detail redaction for career-ops
 *
 * Keeps the candidate's name and contact details (email, phone, LinkedIn,
 * GitHub, portfolio, socials) out of the prompts that gemini-eval,
 * openai-tailor and openrouter-runner send to a hosted model.
 *
 * Opt-in: nothing is redacted unless config/profile.yml sets
 *
 *   privacy:
 *     redact_contact_info: true
 *
 * The values to redact come from the `candidate:` block of the same profile.
 * Redaction is reversible (`restoreCandidatePII`) so output that is shipped to
 * a recruiter, such as a tailored CV, carries the real details, never a
 * placeholder.
 */

import { loadYaml } from '../lib/yaml-document.mjs';

export const PLACEHOLDERS = Object.freeze({
  name: 'Candidate Name',
  email: 'candidate@example.com',
  phone: '+00-0000000000',
  linkedin: 'linkedin.com/in/candidate',
  github: 'github.com/candidate',
  portfolio_url: 'candidate.example',
  portfolio: 'candidate-portfolio.example',
  twitter: 'x.com/candidate',
});

const URL_KINDS = Object.freeze(['linkedin', 'github', 'portfolio_url', 'portfolio', 'twitter']);

const MIN_TEXT_LEN = 3;
const MIN_PHONE_DIGITS = 7;
const URL_PREFIX = '(?:https?:\\/\\/)?(?:www\\.)?';

// What may stand between the digits of a phone number. An edited document can hold U+2011 or an
// en dash for the hyphen, and pasted text can bring characters that show nothing: a soft hyphen,
// a zero-width space, a direction mark (Unicode's "default ignorable" set).
const PHONE_GAP = String.raw`[\s().\-/\u00b7\u2010-\u2015\u2212\p{DI}]*`;

// Stands for any character that shows nothing. It stays in the folded text: in "Jane Doe\u200bCTO"
// it is all that separates the name from the next word.
const HIDDEN = '\u200b';

// Chinese, Japanese, Thai, Lao, Khmer and Burmese put no space between words, and Korean adds its
// particles to the end of a name. Next to such a letter a name starts and ends anywhere, as in
// "我是王小明" and "김민준은", and the space inside it is optional: "山田 太郎" and "山田太郎" are one.
const UNSPACED = String.raw`[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}\p{scx=Thai}\p{scx=Laoo}\p{scx=Khmr}\p{scx=Mymr}]`;
const UNSPACED_RE = new RegExp(UNSPACED, 'u');
const TWO_LETTER_NAME_RE = new RegExp(`^${UNSPACED}{2}$`, 'u'); // 王芳
const WORD_LETTER = String.raw`(?!${UNSPACED})[\p{L}\p{N}]`;
// An accent, a vowel sign, or the final consonant of a Korean syllable in its decomposed form.
const SAME_LETTER = String.raw`[\p{M}\u11a8-\u11ff]`;

/**
 * One name has several spellings in Unicode: "é" is one character or "e" plus an accent (text
 * copied out of a PDF often has the second), and an editor turns ' into ’. Fold both the name and
 * the text to plain letters, ' and -, and keep where each folded character came from.
 *
 * @param {string} text
 * @returns {{text: string, at: number[]}} `at[i]` is the index in `text` of folded character i
 */
function foldForMatch(text) {
  let folded = '';
  const at = [];
  let index = 0;
  for (const char of text) {
    const plain = char.normalize('NFD')
      .replace(/\p{DI}/gu, HIDDEN) // first: U+034F is in the range of the accents too
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[\u0141\u0142]/g, 'l') // "ł" has no decomposed form
      .replace(/[\u2018\u2019\u02bc\u00b4`]/g, "'")
      .replace(/[\u2010-\u2015\u2212]/g, '-');
    for (let i = 0; i < plain.length; i++) at.push(index);
    folded += plain;
    index += char.length;
  }
  at.push(text.length);
  return { text: folded, at };
}

/** Replace what `find` matches in the folded text, at the same place in the original. */
function replaceFolded(text, find, placeholder) {
  const folded = foldForMatch(text);
  let out = '';
  let last = 0;
  for (const match of folded.text.matchAll(find)) {
    out += text.slice(last, folded.at[match.index]) + placeholder;
    last = folded.at[match.index + match[0].length];
  }
  return out + text.slice(last);
}

function escapeRegex(s) {
  // No "-": outside a character class it is literal, and "\-" is a syntax error under the "u" flag.
  return String(s).replace(/[\\^$*+?.()|[\]{}/]/g, (m) => '\\' + m);
}

function parseProfile(profileYmlText) {
  if (!profileYmlText || typeof profileYmlText !== 'string') return null;
  try {
    const parsed = loadYaml(profileYmlText.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * True only when the profile explicitly sets `privacy.redact_contact_info: true`.
 * Absent, malformed or non-boolean values mean "off".
 *
 * @param {string} profileYmlText - raw content of config/profile.yml
 * @returns {boolean}
 */
export function isRedactionEnabled(profileYmlText) {
  return parseProfile(profileYmlText)?.privacy?.redact_contact_info === true;
}

function cleanString(v) {
  return typeof v === 'string' && v.trim().length >= MIN_TEXT_LEN ? v.trim() : null;
}

function cleanName(v) {
  return typeof v === 'string' && TWO_LETTER_NAME_RE.test(v.trim()) ? v.trim() : cleanString(v);
}

/** The pattern for a name in folded text, or '' when it has no letter to look for. */
function namePattern(name) {
  // A hidden character may stand inside a word of the name, or between two words in place of the
  // space. Where the profile's own name has one ("Jane\ufeffDoe", "Ja\ufeffne"), it can be either.
  const letters = [];
  let gap = '';
  for (const char of foldForMatch(name).text) {
    if (/\s/.test(char)) gap = `[\\s${HIDDEN}]+`;
    else if (char === HIDDEN) gap ||= `[\\s${HIDDEN}]*`;
    else {
      const unspaced = UNSPACED_RE.test(char);
      const between = unspaced && letters.at(-1)?.unspaced ? `[\\s${HIDDEN}]*` : gap || `${HIDDEN}*`;
      letters.push({ unspaced, source: (letters.length ? between : '') + escapeRegex(char) });
      gap = '';
    }
  }
  if (!letters.length) return '';
  const start = letters[0].unspaced ? '' : `(?<!${WORD_LETTER})`;
  const end = `(?!${SAME_LETTER}${letters.at(-1).unspaced ? '' : `|${WORD_LETTER}`})`;
  return start + letters.map(({ source }) => source).join('') + end;
}

function normalizeUrl(v) {
  return v.replace(/[?#].*$/, '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
}

// X and Twitter serve the same profile under two hosts: a profile configured as
// x.com/<handle> must also match twitter.com/<handle>, and the other way round.
// The lookbehind keeps a short host like "x.com" from matching inside "box.com".
const X_HOST = /^(?:x|twitter)\.com(?=\/|$)/i;
const X_HOST_START = '(?<=(?:^|[^\\w.-])(?:www\\.)?)';

/**
 * The URLs one configured link stands for, the configured one first. An X profile has two, each
 * with its own placeholder, so the host written in the CV comes back: "x.com/candidate" and
 * "twitter.com/candidate", or "candidate-alt" where the placeholder names no X host.
 */
function urlForms(kind, url) {
  const placeholder = PLACEHOLDERS[kind] || 'candidate.example';
  const host = X_HOST.exec(normalizeUrl(url))?.[0].toLowerCase();
  if (!host) return [{ placeholder, original: url }];
  return [host, host === 'x.com' ? 'twitter.com' : 'x.com'].map((form, i) => ({
    placeholder: X_HOST.test(placeholder) ? placeholder.replace(X_HOST, form)
      : placeholder.replace('candidate', i ? 'candidate-alt' : 'candidate'),
    original: url.replace(/(?:x|twitter)\.com/i, form),
  }));
}

// The configured URL without its scheme, and without "www.": the part that names the person, and
// all that is replaced. What stands around it in the text ("https://www.", "/billing-engine")
// stays, so the link still works when the part is put back.
function urlPattern(value) {
  return `${X_HOST.test(value) ? X_HOST_START : ''}${escapeRegex(value)}(?![\\w-])`;
}

/** Put a configured URL back where its placeholder stands. */
function restoreUrl(text, { placeholder, original }) {
  const bare = normalizeUrl(original);
  // With the slash in front of it: "/jane/?view=full" is not "/jane?view=full".
  let cut = original.search(/[?#]/);
  while (cut > 0 && original[cut - 1] === '/') cut -= 1;
  const query = cut < 0 ? '' : original.slice(cut);
  const find = new RegExp(`(${URL_PREFIX})${urlPattern(placeholder)}(?=(\\/)?)`, 'gi');
  return text.replace(find, (match, prefix, slash, offset) => {
    // A placeholder with no scheme gets the configured one, unless it is part of a longer address
    // ("blog.candidate.example", "me@candidate.example").
    const whole = /^https?:/i.test(original) && !/^https?:/i.test(prefix) && !/[\w.@/-]/.test(text[offset - 1] ?? '');
    if (slash) return whole ? original.replace(/[?#].*$/, '').replace(/\/+$/, '') : prefix + bare;
    return whole ? original : prefix + bare + query;
  });
}

/**
 * Build the replacement rules for a profile: one entry per detail that is
 * present, each with a regex that finds it in free text and the original
 * value used to restore it.
 */
function buildRules(profileYmlText) {
  const candidate = parseProfile(profileYmlText)?.candidate;
  if (!candidate || typeof candidate !== 'object') return [];
  const rules = [];

  // The name rule is pushed LAST (see below): a one-word name such as "Jane"
  // would otherwise rewrite the start of "jane.doe@example.org" before the
  // email rule could match it.
  const name = cleanName(candidate.full_name);

  // Primary first, then alternates. Each distinct email address gets its own
  // unique placeholder (e.g. candidate@example.com, candidate-alt1@example.com)
  // so restoreCandidatePII preserves every address across the round trip.
  const alternates = candidate.alternate_emails;
  const altList = Array.isArray(alternates) ? alternates
    : (alternates && typeof alternates === 'object' ? Object.values(alternates) : []);
  const emails = [candidate.email, ...altList].map(cleanString).filter(Boolean);
  const uniqueEmails = [...new Set(emails)];
  uniqueEmails.forEach((email, idx) => {
    const placeholder = idx === 0 ? PLACEHOLDERS.email : `candidate-alt${idx}@example.com`;
    rules.push({
      kind: 'email',
      placeholder,
      original: email,
      find: new RegExp(`(?<![\\w.+-])${escapeRegex(email)}(?![\\w-])`, 'gi'),
    });
  });

  const phone = cleanString(candidate.phone);
  // Match the number itself: an extension ("ext 123", "x123", "#123") is not part
  // of what appears in a CV's number, so keep its digits out of the matcher.
  const phoneBase = phone ? phone.replace(/[\s,;]*(?:ext(?:ension)?\.?|x|#)\s*\d+\s*$/i, '') : '';
  const digits = phoneBase.replace(/\D/g, '');
  if (digits.length >= MIN_PHONE_DIGITS) {
    // Match the number however it is spaced or punctuated, and also without
    // its country code (e.g. "+91 98765 43210" -> "98765 43210") or with a
    // national trunk prefix (e.g. "09876543210" for India +91 / UK +44 / France +33).
    const variants = new Set([digits]);
    if (digits.length > 10) {
      const national = digits.slice(-10);
      variants.add(national);
      variants.add('0' + national);
    } else if (digits.length === 10) {
      variants.add('0' + digits);
    } else if (digits.startsWith('0') && digits.length >= 8) {
      variants.add(digits.slice(1));
    }
    for (const v of variants) {
      const body = v.split('').join(PHONE_GAP);
      rules.push({
        kind: 'phone',
        placeholder: PLACEHOLDERS.phone,
        original: phone,
        find: new RegExp(`(?<![\\d])(?:\\+\\s*)?${body}(?!\\d)`, 'gu'),
      });
    }
  }

  for (const kind of URL_KINDS) {
    const url = cleanString(candidate[kind]);
    if (!url || !normalizeUrl(url)) continue; // e.g. "https://": an empty pattern would match everywhere
    for (const form of urlForms(kind, url)) {
      rules.push({
        kind,
        ...form,
        // Canonical profile path, plus any ?query / #fragment that follows it in the text.
        // Uses disjoint character classes for query chars vs trailing sentence punctuation
        // to avoid catastrophic / polynomial ReDoS (CodeQL js/polynomial-redos).
        find: new RegExp(
          `${urlPattern(normalizeUrl(form.original))}(?:\\/?[?#][^\\s)\\]>"'.,;:!?]+(?:[.,;:!?]+[^\\s)\\]>"'.,;:!?]+)*)?`,
          'gi'
        ),
      });
    }
  }

  // An empty pattern would match everywhere.
  const pattern = namePattern(name ?? '');
  if (pattern) {
    rules.push({
      kind: 'name',
      placeholder: PLACEHOLDERS.name,
      original: name,
      folded: true,
      find: new RegExp(pattern, 'giu'),
    });
  }

  return rules;
}

/**
 * Replace the candidate's name, email, phone, LinkedIn, GitHub, portfolio and
 * socials in `text` with neutral placeholders. Unconditional: callers that
 * honour the profile toggle should use `redactIfEnabled` / `anonymizeContext`.
 *
 * @param {string} text
 * @param {string} profileYmlText - raw content of config/profile.yml
 * @returns {string}
 */
export function redactCandidatePII(text, profileYmlText) {
  if (!text || typeof text !== 'string') return text;
  let out = text;
  for (const rule of buildRules(profileYmlText)) {
    const placeholder = rule.placeholder || PLACEHOLDERS[rule.kind];
    out = rule.folded ? replaceFolded(out, rule.find, placeholder) : out.replace(rule.find, placeholder);
  }
  return out;
}

/**
 * Reverse `redactCandidatePII`: put the candidate's real details back in place
 * of the placeholders. Use on model output that is delivered to the candidate
 * or a recruiter (e.g. the tailored CV).
 *
 * @param {string} text
 * @param {string} profileYmlText - raw content of config/profile.yml
 * @returns {string}
 */
export function restoreCandidatePII(text, profileYmlText) {
  if (!text || typeof text !== 'string') return text;
  const seen = new Set();
  let out = text;
  for (const rule of buildRules(profileYmlText)) {
    const placeholder = rule.placeholder || PLACEHOLDERS[rule.kind];
    if (seen.has(placeholder)) continue; // phone variants share one placeholder
    seen.add(placeholder);
    out = URL_KINDS.includes(rule.kind)
      ? restoreUrl(out, rule)
      : out.replace(new RegExp(escapeRegex(placeholder), 'gi'), () => rule.original);
  }
  return out;
}

/**
 * Redact only when the profile opts in via `privacy.redact_contact_info`.
 *
 * @param {string} text
 * @param {string} profileYmlText
 * @returns {string}
 */
export function redactIfEnabled(text, profileYmlText) {
  return isRedactionEnabled(profileYmlText) ? redactCandidatePII(text, profileYmlText) : text;
}

/**
 * Restore real details only when the profile opted in to redaction.
 *
 * @param {string} text
 * @param {string} profileYmlText
 * @returns {string}
 */
export function restoreIfEnabled(text, profileYmlText) {
  return isRedactionEnabled(profileYmlText) ? restoreCandidatePII(text, profileYmlText) : text;
}

/**
 * Redact the `cv`, `profile`, `profileMode` and `custom` strings of a context object,
 * when the profile opts in. Returns a new object; the input is not mutated.
 *
 * @param {{cv?: string, profile?: string, profileMode?: string, custom?: string}} ctx
 * @returns {object}
 */
export function anonymizeContext(ctx) {
  if (!ctx || typeof ctx !== 'object') return ctx;
  const profileYml = ctx.profile || '';
  if (!isRedactionEnabled(profileYml)) return ctx;

  const out = { ...ctx };
  for (const key of ['cv', 'profile', 'profileMode', 'custom']) {
    if (out[key]) out[key] = redactCandidatePII(out[key], profileYml);
  }
  return out;
}
