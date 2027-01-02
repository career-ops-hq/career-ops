#!/usr/bin/env node

/**
 * prescore.mjs — zero-token heuristic pre-score for one job description.
 *
 * The gate RFC #494 asked for, spun out as #3680: a cheap fit score computed
 * from data already present at intake, so the A-G evaluation is never spent on
 * a posting a human would reject on sight. No network call, no model call: four
 * regex and set-comparison signals over the JD text, config/profile.yml and
 * cv.md.
 *
 * OFF BY DEFAULT, IN CODE. `pipeline.prescore.enabled: true` in config/profile.yml
 * turns it on; with the key absent or false every verdict is `proceed`
 * (`override: 'disabled'`) while the score and signals are still printed, so
 * the gate can be inspected before it is trusted. `modes/pipeline.md` says
 * where it sits in the loop.
 *
 * WHAT IT IS NOT. It does not touch the 1-5 evaluation score, which is a frozen
 * contract (the web viewer, the calibration tools and every tracker row read it
 * with one meaning). The number this script prints is a separate pre-filter
 * figure that never reaches a report, a tracker row or `modes/_shared.md`.
 *
 * THE UNKNOWN RULE. Every signal scores 0-5, and a signal with NO EVIDENCE
 * scores 4, never a neutral 3. The gate exists to drop obvious nos, so a skip has
 * to rest on evidence rather than on the absence of it: a posting that states no
 * salary, or whose requirements section the extractor does not recognize, must
 * survive to full evaluation. Read every `unknown: true` below as "no evidence
 * against".
 *
 * THREE RULES THAT HOLD AT ANY THRESHOLD. The unknown rule alone is arithmetic
 * on the default threshold, and arithmetic stops protecting anyone the moment a
 * user raises `gate_threshold`. So the two invariants that matter are rules on
 * the verdict, not consequences of the weights:
 *
 *   1. A SKIP REQUIRES EVIDENCE. `dominantNegative` must be non-null: at least
 *      one signal with evidence scoring below 4. If every signal is unknown the
 *      verdict is `proceed` however low the score sits (`override: 'no-evidence'`).
 *   2. COMP CANNOT VETO. If compensation is the ONLY signal with evidence below
 *      4, the verdict is `proceed` regardless of threshold (`override:
 *      'comp-only'`). Posted comp is the least reliable field in job data
 *      (absent in a large share of listings, lowballed bands, base-vs-total
 *      ambiguity), so a hard comp filter would enforce the posting's disclosure
 *      habits rather than the user's floor.
 *   3. The weight inequality (1 - w_comp) * 5 >= DEFAULT_THRESHOLD holds and is
 *      asserted, as an independent check on the defaults.
 *
 * FAIL-OPEN IS OPERATIONAL, NOT JUST STATISTICAL. An exception inside any single
 * signal leaves that signal unknown, prints one warning line on stderr, and
 * exits 0 having proceeded. A missing or malformed config/profile.yml, a
 * missing cv.md, or no usable YAML target_roles makes the verdict `proceed`
 * outright (`override: 'not-configured'`). Those inputs define "fit", so their
 * absence cannot authorize a filter run on the half the gate can still
 * see. Only an unreadable JD input is exit 2, and only a failed append to the
 * discard log is exit 3.
 *
 * A KNOWN FAIL-OPEN: requirement coverage is computed over MUST-haves only
 * (`extractJdSkillsByClass` in jd-skill-gap.mjs), and that extractor only sees
 * capitalized tokens under a recognized header. A posting whose bullets read
 * "- python and kubernetes experience" yields nothing, so the requirements
 * signal comes back unknown and the posting proceeds. That is the correct side
 * to fail on.
 *
 * Usage:
 *   node prescore.mjs jds/acme.md
 *   node prescore.mjs jds/acme.md --summary
 *   node prescore.mjs jds/acme.md --url https://acme.example/jobs/1 --company Acme --summary --log
 *   node prescore.mjs - --title "Staff ML Engineer" --company "Acme Corp" < posting.txt
 *   node prescore.mjs /tmp/jd.md --summary --log     # Title:, Company: and URL: lines inside the file
 *   CAREER_OPS_ROOT=/path/to/data node prescore.mjs jds/acme.md --threshold 3.5
 *
 * Exit codes:
 *   0  both verdicts (a skip is a result, not an error) and every fail-open path
 *   1  usage error
 *   2  the JD input could not be read
 *   3  the verdict was `skip` but the discard row could not be appended
 * A NON-ZERO EXIT MEANS PROCEED. A posting is never marked skipped without its
 * audit line, so a caller that cannot read a verdict must send the URL on to
 * full evaluation rather than dropping it.
 */

import { readFileSync, existsSync, appendFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { loadYaml } from './lib/yaml-document.mjs';
import { getCareerOpsRoot, getProfilePath } from './path-resolver.mjs';
import { extractJdSkillsByClass, classifySkillGaps } from './jd-skill-gap.mjs';
import { parseAmount, compensationCurrency, compensationPeriod, pcmAfterMoneyIndex, pcmMoneyStart, unifyRangeDashes } from './providers/_salary-text.mjs';
import { ROLE_STOPWORDS, BASELINE_TOKENS, normalizeTitle } from './role-matcher.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { LEGAL_SUFFIXES } from './tracker-utils.mjs';

const LEGAL_FORM_WORDS = new Set(LEGAL_SUFFIXES);

// ── Weights and threshold ────────────────────────────────────────────
//
// The four weights sum to 1.0, so a perfect posting scores 5.0 and the
// all-unknown posting scores 4.0. They are literal constants and are NOT
// renormalized at runtime: renormalizing would quietly absorb an edit to comp's
// weight, which is the one number the weight inequality depends on.
// tests/prescore.test.mjs pins both the sum and that inequality.
export const WEIGHTS = Object.freeze({
  title: 0.35,
  requirements: 0.35,
  domain: 0.10,
  comp: 0.20,
});

/**
 * Default gate threshold, borrowed from the band this repo already uses.
 *
 * `modes/_brief.template.md`'s Quick Scoring Guide and the two-pass triage gate
 * in `config/profile.example.yml` agree on one boundary: a score below 3.0 is
 * the FAIL band, "does not clear the bar — filtered", and it is the only band
 * filtered silently (3.0 up to the triage threshold is MARGINAL and is shown to
 * the user). The pre-score uses the same numeric boundary without assuming
 * agreement with triage's
 * separate evaluation. Scores are rounded to 0.1 before comparison.
 *
 * RFC #494 proposed 4.0. That was written for a scale where a missing signal is
 * neutral. Here four unknown signals total 4.0 and proceed at a 4.0 gate;
 * a missing salary alone is not negative evidence.
 */
export const DEFAULT_THRESHOLD = 3.0;

/** The score every signal takes when it has no evidence to work with. */
export const UNKNOWN_SCORE = 4;

/**
 * Tie-break order for `dominantNegative` when two signals lose the same
 * weighted score. Fixed and explicit so the reason a posting was skipped is
 * reproducible: title and requirements share a weight, so `title: 1` and
 * `requirements: 1` both lose exactly 1.4 and the winner cannot be left to
 * object key order.
 */
export const SIGNAL_PRIORITY = Object.freeze(['title', 'requirements', 'domain', 'comp']);

/** Score rounding: one decimal, half away from zero, same as triage. */
const roundScore = (n) => Math.round(n * 10) / 10;

/**
 * Dash-like Unicode characters (figure dash, en dash, em dash, horizontal bar)
 * normalized to a plain hyphen. Every evidence string interpolates untrusted JD
 * or profile text (a title, a comp range, a target-role name), and real job
 * titles routinely carry one ("Software Engineer — Backend"), so the "no
 * em-dashes anywhere" promise `summaryLine` makes has to be enforced here.
 */
const DASH_RE = /[\u2012-\u2015]/g;

/** Collapse text to one field-safe line (the discard log is TSV; JDs are untrusted). */
export function sanitizeField(text) {
  return String(text ?? '').replace(DASH_RE, '-').replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

// ── Role-title normalization ─────────────────────────────────────────

/**
 * Alias table, applied as ordered phrase rewrites so both spellings of one
 * concept land on the same tokens.
 *
 * Deliberately NOT `canonicalize()` from skill-extract.mjs: that maps SKILL
 * tokens ("k8s" -> "Kubernetes") and knows nothing about title vocabulary, and
 * running a title through it would silently rewrite words that mean something
 * else in a job title.
 *
 * Direction matters and is chosen per concept. "swe" expands to "software
 * engineer" because both halves are `GENERIC_TITLE_NOUNS` (defined below, near
 * `scoreTitle`) and must stay generic: the shared-token tier would otherwise
 * treat "swe" as a discriminating overlap. "machine learning" contracts to
 * "ml" for the mirror reason: it IS discriminating, and one token is easier to
 * match than two.
 *
 * Longest phrases first; each rewrite runs once over the space-joined tokens.
 */
const TITLE_ALIASES = Object.freeze([
  ['site reliability', 'sre'],
  ['artificial intelligence', 'ai'],
  ['machine learning', 'ml'],
  // After the two above, so "machine learning ops" has already become "ml ops".
  ['ml ops', 'mlops'],
  ['back end', 'backend'],
  ['front end', 'frontend'],
  ['full stack', 'fullstack'],
  ['dev ops', 'devops'],
  ['swe', 'software engineer'],
  // Abbreviated level and role words. Without these "Sr. Software Engineer"
  // does not match a target of "Senior Software Engineer", and "sr", "jr" and
  // "mgr" count as shared content tokens between unrelated titles.
  ['sr', 'senior'],
  ['snr', 'senior'],
  ['jr', 'junior'],
  ['jnr', 'junior'],
  ['mgr', 'manager'],
  ['eng', 'engineer'],
  ['full time', 'fulltime'],
  ['part time', 'parttime'],
  // Contract multi-word GTM phrase before golang->go so "Go-to-Market" is never
  // read as the Go language.
  ['go to market', 'gtm'],
  ['golang', 'go'],
  ['reactjs', 'react'],
]);

// Dotted/spaced JS framework names contract by default so cross-framework
// titles ("Node.js" vs "Vue.js") do not match on "js". Callers skip these when
// a target explicitly names standalone "js".
const TITLE_JS_CONTRACTIONS = Object.freeze([
  ['react js', 'react'],
  ['node js', 'nodejs'],
  ['vue js', 'vuejs'],
  ['next js', 'nextjs'],
]);

// Kept out of TITLE_ALIASES because folding also loses matches: "Experience
// Designer" is a phrase inside "User Experience Designer" but not inside "UX
// Designer". Callers compare titles both ways and keep the better result.
const TITLE_ACRONYMS = Object.freeze([
  ['quality assurance', 'qa'],
  ['user experience', 'ux'],
  ['user interface', 'ui'],
]);

// Level markers ("Engineer II", "Analyst III") say how senior a role is, not
// what it is. Two unrelated titles that both end in "II" share no occupation.
const LEVEL_NUMERALS = new Set(['ii', 'iii']);

/**
 * Function words that survive `ROLE_STOPWORDS` because they are not job
 * vocabulary at all. "Head of Data" and "Director of Sales" share "of", and
 * without this a shared "of" would read as role overlap.
 */
const FUNCTION_WORDS = new Set(['of', 'in', 'on', 'at', 'to', 'for', 'and', 'the', 'a', 'an', 'or', 'with', 'per', 'via']);

/**
 * Fold a value for comparison against ANOTHER arbitrary display string: a JD
 * title against a target role, a scraped company heading against `--company`.
 *
 * Neither side is known to be ASCII the way a hostname or an ATS slug is, so
 * this is not `asciiFold` (lib/ascii-fold.mjs), which deletes every letter
 * outside Latin script: under it a Cyrillic title folds to `''`, and a title
 * that mixes a non-Latin occupation with one Latin token ("Врач AI", "Инженер
 * AI") folds to just that token, so two different occupations compare as
 * identical. `normalizeTitle` from role-matcher.mjs is the fold this repo
 * already uses for title-against-title comparison: lowercase, Latin accents
 * stripped, every other script kept whole (including the combining marks that
 * carry meaning in Devanagari or kana). This adds only the separator collapse,
 * so `/`, `&`, `,` and `-` all become one space; marks are not separators.
 *
 * @param {string} value
 * @returns {string} Non-empty only when `value` has letter or digit content.
 */
export function foldForCompare(value) {
  return normalizeTitle(value).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

/**
 * Normalize a role title into a comparable phrase and its content tokens.
 *
 * Fold, expand the alias table, then drop seniority / mode / location noise.
 * `text` is space-padded so `includes` is a word-boundary test: " ml engineer "
 * never matches inside "engineering".
 *
 * Reuses `ROLE_STOPWORDS` from role-matcher.mjs, the vocabulary this repo
 * already curates for seniority/mode/location noise, but NOT `roleTokens()`
 * itself, whose `length > 3` filter is calibrated for tracker dedup, where a
 * short token like "ai" or "ml" caused false merges. Here those two are the
 * most discriminating tokens a target role can carry. Nor `BASELINE_TOKENS`
 * as-is: see `GENERIC_TITLE_NOUNS`, near `scoreTitle`.
 *
 * @param {string} title
 * @param {{foldAcronyms?: boolean}} [options] `foldAcronyms` also contracts the
 *   phrases in `TITLE_ACRONYMS`.
 * @returns {{text: string, tokens: string[]}} `text` is padded with single
 *   spaces; `tokens` excludes stopwords and function words.
 */
export function normalizeRoleTitle(title, { foldAcronyms = false, preserveJsToken = false } = {}) {
  let text = foldForCompare(title);
  if (!text) return { text: '', tokens: [] };
  // A plural occupation noun compares as its singular ("Platform Engineers" is
  // the "Platform Engineer" target; "SWEs"/"SREs" match "SWE"/"SRE"). Display text is never rewritten.
  text = text.replace(/\b(engineer|developer|programmer|architect|scientist|analyst|designer|manager|director|specialist|consultant|coordinator|administrator|technician|researcher|recruiter|sre|swe)s\b/g, '$1');

  const aliases = [
    ...TITLE_ALIASES,
    ...(preserveJsToken ? [] : TITLE_JS_CONTRACTIONS),
    ...(foldAcronyms ? TITLE_ACRONYMS : []),
  ];
  for (const [from, to] of aliases) {
    text = ` ${text} `.split(` ${from} `).join(` ${to} `).trim();
  }

  const tokens = text
    .split(' ')
    .filter((w) => w.length >= 2 && !ROLE_STOPWORDS.has(w) && !FUNCTION_WORDS.has(w) && !LEVEL_NUMERALS.has(w));
  // A trailing "iv" is a level numeral ("Engineer IV", like II and III), not
  // content; a leading one is the word itself ("IV Nurse").
  if (tokens.length > 1 && tokens[tokens.length - 1] === 'iv') tokens.pop();

  return { text: ` ${text} `, tokens };
}

// ── Title detection ──────────────────────────────────────────────────

// A labelled title line, which is what the scraped-JD captures in `jds/` and
// most ATS text exports carry. Checked before the markdown heading because a
// capture often opens with the COMPANY as its `# ` heading and states the role
// on a labelled line below it.
const TITLE_LABEL_RE = /^\s*(?:job\s+)?(?:title|role|position)\s*[:\-]\s*(.+)$/im;
// The same shape for the company and the posting URL, read when `--company`
// and `--url` are not given. The three labels let `modes/pipeline.md` hand the
// script the pipeline row's Role, Company and URL inside the JD file, so no
// external text is ever placed on a command line.
const COMPANY_LABEL_RE = /^\s*company\s*[:\-]\s*(.+)$/im;
const URL_LABEL_RE = /^\s*url\s*[:\-]\s*(\S+)/im;
const MD_HEADING_RE = /^\s*#{1,6}\s+(.+?)\s*#*\s*$/;

/**
 * Occupation nouns, software and otherwise, that make a line read as a JOB
 * TITLE rather than a company name or a section header.
 *
 * Deliberately occupation-agnostic and independent of the user's profile. The
 * question this answers is "which line is the title", not "is this a good fit":
 * ranking candidate lines by how well they match `target_roles` would turn title
 * detection into a search for the most flattering reading of the posting, which
 * is the one thing a gate must never do.
 */
const ROLE_NOUN_RE = /\b(?:(?:engineer|engineering|developer|programmer|architect|scientist|analyst|designer|manager|director|lead|head|principal|specialist|consultant|coordinator|administrator|technician|researcher|officer|representative|associate|assistant|intern|apprentice|nurse|physician|surgeon|dentist|pharmacist|practitioner|therapist|counselor|teacher|professor|driver|chef|cook|cashier|barista|accountant|bookkeeper|paralegal|attorney|lawyer|receptionist|janitor|electrician|plumber|welder|carpenter|mechanic|machinist|recruiter|writer|editor|marketer|strategist|advisor|auditor|controller|supervisor|operator|clerk|steward|guard|agent|sre|swe|waiter)s?|waitress(?:es)?|notar(?:y|ies))\b/i;

/** Headings that structure a posting rather than name the job. */
const SECTION_HEADING_RE = /^\s*(?:about|overview|summary|benefits?|perks?|compensation|salary|requirements?|qualifications?|responsibilities|what\s+we|what\s+you|who\s+we|who\s+you|why\s+|our\s+|the\s+team|the\s+role|how\s+we|how\s+to\s+apply|to\s+apply|equal\s+opportunity|job\s+description|role\s+description)\b/i;

/**
 * Common ATS metadata headings ("## Location: Berlin", a Greenhouse and Lever
 * staple). Used for metadata labels in the preamble and `detectTitle`'s
 * residual fallback, never by `looksLikeTitle`: "Location" is also a real job
 * title ("Location Manager", film and TV production), and folding it into `SECTION_HEADING_RE` would
 * reject that title outright. The fallback has no such risk, because it never
 * runs while a title-shaped heading exists.
 */
// Salary/compensation/benefits/perks label lines are metadata too: left out,
// one above the Title: label closed the preamble scan and the labelled title
// was never read — the residual first-line fallback then returned the salary
// line itself as the title. Same four words SECTION_HEADING_RE lists.
const POSTING_METADATA_HEADING_RE = /^\s*(?:location|department|employment\s+type|job\s+type|seniority(?:\s+level)?|reports\s+to|start\s+date|contract\s+type|work\s+arrangement|schedule|benefits?|perks?|compensation|salary)\b/i;
// These values describe how the job is worked, not its occupation.
const WORK_ARRANGEMENT_VALUE_RE = /^(?:(?:fully|100%)\s+)?(?:remote|hybrid|on[- ]?site|full[- ]?time|part[- ]?time|contract|permanent|temporary)$/i;
const GLOBAL_LOCATION_VALUE_RE = /^(?:worldwide|anywhere)$/i;
const METADATA_SEPARATOR_RE = /[,;/|&]| [-–—] |\b(?:and|or)\b/i;
const PREAMBLE_WRAPPER_RE = /^(?:(?:job|role) description|overview|summary)$/i;
const MAX_PREAMBLE_LINES = 8;
const MAX_PREAMBLE_FRAGMENT_WORDS = 6;

/** A job title is short. Twelve words is generous for the decorated ones. */
const MAX_TITLE_WORDS = 12;

/**
 * Is this line shaped like a job title rather than a company or a section?
 *
 * @param {string} line
 * @returns {boolean}
 */
const isTitleLength = (line) => line.trim().split(/\s+/).length <= MAX_TITLE_WORDS;

// "Hiring Manager(s)" heads a note about who is hiring, never the role
// itself; a real manager title says what is managed ("Engineering Managers").
const HIRING_MANAGER_HEADING_RE = /^(?:(?:our|the)\s+)?hiring\s+managers?$/i;

function looksLikeTitle(line) {
  return isTitleLength(line)
    && !SECTION_HEADING_RE.test(line)
    && !HIRING_MANAGER_HEADING_RE.test(line.trim())
    && ROLE_NOUN_RE.test(line);
}

/** Normalize balanced brackets in one scan; keep malformed text intact. */
function bracketText(value, { keepContents = false } = {}) {
  const parts = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char === '(' || char === '[') {
      if (keepContents || stack.length === 0) parts.push(value.slice(start, i));
      if (keepContents) start = i + 1;
      stack.push(char);
    } else if (char === ')' || char === ']') {
      if (stack.pop() !== (char === ')' ? '(' : '[')) return value;
      if (keepContents) parts.push(value.slice(start, i));
      if (keepContents || stack.length === 0) start = i + 1;
    }
  }
  if (stack.length > 0) return value;
  parts.push(value.slice(start));
  return parts.join(keepContents ? ',' : ' ');
}

function isWorkArrangementValue(value, allowUnclassifiedSuffix = false) {
  // Normalize only for comparison; genuine titles retain their original text.
  // Collapsing whitespace before splitting also avoids a quadratic separator
  // search on a long space run with no separator after it.
  const normalized = value.replace(/\s+/g, ' ').trim();
  const first = normalized.split(METADATA_SEPARATOR_RE, 1)[0].split(/[([]/, 1)[0].trim();
  if (!WORK_ARRANGEMENT_VALUE_RE.test(first)) return false;
  if (allowUnclassifiedSuffix) return true;
  // Bracket contents may name the occupation ("Remote (QA)"), so explicit
  // labels compare every field rather than discarding that text.
  const fields = bracketText(normalized, { keepContents: true }).split(METADATA_SEPARATOR_RE)
    .map((field) => field.trim()).filter(Boolean);
  return fields.length > 0 && fields.every((field) => WORK_ARRANGEMENT_VALUE_RE.test(field) || GLOBAL_LOCATION_VALUE_RE.test(field));
}

function isPreambleFragment(line) {
  return line.split(/\s+/).length <= MAX_PREAMBLE_FRAGMENT_WORDS
    && !SECTION_HEADING_RE.test(line)
    && !/^(?:[-*+•]|\d+[.)])\s/.test(line)
    && !/[.!?。！？]$/.test(line)
    && !/^(?:we|you|our|your|this role|join us|help us)\b/i.test(line);
}

/** Read labels in the opening metadata block, before any body section or prose. */
function preambleLabels(lines) {
  let title = null;
  let company = null;
  let url = null;
  let sawHeading = false;
  let nonblankLines = 0;
  let ambiguousPosition = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (++nonblankLines > MAX_PREAMBLE_LINES) break;
    const heading = MD_HEADING_RE.exec(line);
    if (heading) {
      // A capture may begin with a company or role heading. A second heading
      // starts the body, including section names outside our English lists.
      const wrapper = /^#\s/.test(line) && PREAMBLE_WRAPPER_RE.test(heading[1]);
      if (sawHeading || (SECTION_HEADING_RE.test(heading[1]) && !wrapper)) break;
      sawHeading = true;
      continue;
    }
    const labelled = TITLE_LABEL_RE.exec(line);
    if (labelled && labelled[1].trim() && isTitleLength(labelled[1])) {
      const value = labelled[1].trim();
      // Position commonly describes a work arrangement with an arbitrary
      // location suffix. Title/Job Title/Role remain authoritative: a title
      // such as "Remote, QA" or "Remote, Ingénieur" must retain its meaning.
      const position = /^(?:job\s+)?position\s*[:\-]/i.test(line);
      if (isWorkArrangementValue(value, position)) {
        if (position) ambiguousPosition = true;
        continue;
      }
      title ??= value;
      continue;
    }
    const companyLabel = COMPANY_LABEL_RE.exec(line);
    if (companyLabel) { company ??= companyLabel[1].trim(); continue; }
    const urlLabel = URL_LABEL_RE.exec(line);
    if (urlLabel) { url ??= urlLabel[1]; continue; }
    const metadata = POSTING_METADATA_HEADING_RE.exec(line);
    if (metadata && /^\s*[:\-]/.test(line.slice(metadata[0].length))) continue;
    // ATS captures may put a bare location, date or Apply now between labels.
    // Permit short fragments inside the line budget; prose and bullets end it.
    if (isPreambleFragment(line)) continue;
    break;
  }
  return { title, company, url, ambiguousPosition: title ? false : ambiguousPosition };
}

/**
 * The role title a JD states, or null when it states none.
 *
 * Order: `--title` (the pipeline row's Role column, or the CLI extractor's
 * title) > a labelled `Title:`/`Role:`/`Position:` line in the opening preamble
 * (which may start with a company heading) > the first heading that
 * reads like a job title > the first heading that is neither the company's own
 * name nor a known section or metadata heading > the first heading other than
 * the company > the first heading > the first line that reads like a job title
 * > the first non-empty line, when it is title-length. A posting collapsed to
 * one line has no title to detect and yields null rather than the posting.
 * Labels consisting only of work-arrangement metadata, such as
 * `Position: Remote, full-time`, do not supply a title.
 * Position also treats unknown suffixes after a work arrangement as ambiguous:
 * `Position: Remote, US` needs a confident role heading, or the title is unknown.
 * This weaker interpretation does not apply to Title/Job Title/Role labels.
 * The preamble spans at most eight nonblank lines; short metadata fragments
 * can precede a label, but a second heading, prose or bullet closes it.
 *
 * The "reads like a job title" step is not cosmetic. Scraped captures very
 * commonly open with the COMPANY as the `# ` heading and put the role in a later
 * heading with no label ("# Northwind Labs" / "## Senior AI Engineer"), and
 * taking the first heading returns the company, which shares no token with any
 * target role, scores the title 1, and can skip a posting the user wants.
 *
 * `ROLE_NOUN_RE` behind that step is an English occupation-noun list, so it
 * cannot recognize a title in any other language, and that is the same capture
 * shape again: a non-English posting whose role heading names no English noun.
 * `company` is the mitigation available without a per-language noun list.
 * `modes/pipeline.md` passes it on every real invocation (it comes from the
 * pipeline row, independent of the posting's language), so when no heading
 * passes the vocabulary test, a heading that IS the known company name is
 * skipped in favour of a different one rather than returned as the title. A
 * heading that reads as a section ("About the Company") or as ATS metadata
 * ("Location") is skipped for the same reason: it is no more likely to be the
 * role than the company heading is. This never inspects `target_roles`; the
 * detector stays occupation-agnostic.
 *
 * @param {string} jdText - Raw JD text.
 * @param {string|null} [explicit] - `--title` override; wins outright.
 * @param {string|null} [company] - The posting's known company name (`--company`),
 *   used only to skip a heading identical to it when nothing looks like a title.
 * @returns {string|null} Trimmed title, or null.
 */
export function detectTitle(jdText, explicit = null, company = null) {
  return detectTitleWithConfidence(jdText, explicit, company).title;
}

// Residual guesses remain useful to display, but cannot supply negative evidence.
function detectTitleWithConfidence(jdText, explicit = null, company = null) {
  if (typeof explicit === 'string' && explicit.trim()) return { title: explicit.trim(), confident: true };
  const text = String(jdText ?? '');

  // A preamble label is trusted only at title length. A capture whose
  // whitespace was collapsed to one line ("Job Title: Senior Engineer Apply
  // now About us ...") would otherwise hand the rest of the posting back as
  // the title, and the title signal would become a body-text search.
  const lines = text.split('\n');
  const { title: labelled, ambiguousPosition } = preambleLabels(lines);
  if (labelled) return { title: labelled, confident: true };

  const companyFolded = foldForCompare(company);
  const isCompanyLine = (line) => Boolean(companyFolded) && foldForCompare(line) === companyFolded;
  const isTitleCandidate = (line) => !isCompanyLine(line) && looksLikeTitle(line);

  const headings = [];
  // Only the opening company/role pair can supply negative evidence. Later
  // title-shaped headings can be related postings, even in a short capture.
  const openingHeadings = new Set();
  const plainLines = [];
  let beforeBody = true;
  let nonblankLines = 0;
  for (const line of lines) {
    if (line.trim() && ++nonblankLines > MAX_PREAMBLE_LINES) beforeBody = false;
    const heading = MD_HEADING_RE.exec(line);
    if (heading && heading[1].trim()) {
      const title = heading[1].trim();
      headings.push(title);
      if ((SECTION_HEADING_RE.test(title) && !PREAMBLE_WRAPPER_RE.test(title))
        || /^(?:related|similar|other|recommended|more)\s+(?:jobs|roles|opportunities|positions)\b/i.test(title)) beforeBody = false;
      if (beforeBody && headings.length <= 2) openingHeadings.add(title);
    } else if (line.trim()) {
      if (!TITLE_LABEL_RE.test(line)) plainLines.push(line.trim());
      if (!TITLE_LABEL_RE.test(line) && !COMPANY_LABEL_RE.test(line) && !URL_LABEL_RE.test(line)
        && !POSTING_METADATA_HEADING_RE.test(line) && !isPreambleFragment(line.trim())) beforeBody = false;
    }
  }

  if (ambiguousPosition) {
    // Do not turn a company or section heading into a role just because a
    // Position line supplied no reliable title. Require an occupation at the
    // end of the base title, allowing one ATS level suffix; otherwise leave it
    // unknown. Plain exports can supply only their first nonempty line. Explicit
    // labels above accept every language without this conservative check.
    const firstLine = lines.find((line) => line.trim())?.trim() ?? '';
    const firstPlain = firstLine && !MD_HEADING_RE.test(firstLine)
      && !firstLine.includes(':') && isPreambleFragment(firstLine);
    const candidates = firstPlain ? [firstLine, ...headings] : headings;
    const title = candidates.find((heading) => {
      if (isCompanyLine(heading)) return false;
      const base = bracketText(heading).split(/,| [-–—] /, 1)[0].trim()
        .replace(/\s+(?:I{1,3}|IV|V|[1-9])$/i, '');
      const lastWord = base.split(/\s+/).at(-1) ?? '';
      return looksLikeTitle(base) && ROLE_NOUN_RE.test(lastWord);
    }) ?? null;
    return { title, confident: title !== null && (openingHeadings.has(title) || (firstPlain && title === firstLine)) };
  }

  const titledHeading = headings.find(isTitleCandidate);
  if (titledHeading) return { title: titledHeading, confident: openingHeadings.has(titledHeading) };

  if (headings.length > 0) {
    // No heading reads like a job title by the English vocabulary above. Still
    // English-only: a non-English section heading is not recognized here and
    // is the same residual gap as an unrecognized non-English title noun.
    const isKnownNonTitle = (h) => SECTION_HEADING_RE.test(h) || POSTING_METADATA_HEADING_RE.test(h);
    const best = headings.find((h) => !isCompanyLine(h) && !isKnownNonTitle(h));
    if (best) return { title: best, confident: false };
    const other = headings.find((h) => !isCompanyLine(h));
    if (other) return { title: other, confident: false };
    return { title: headings[0], confident: false };
  }

  // No headings at all: a plain-text export. Same preference, bounded to the top
  // of the document so a role noun buried in the body is never mistaken for the
  // title.
  const head = plainLines.slice(0, 5);
  const first = head.find(isTitleCandidate) ?? head[0] ?? null;
  const title = first !== null && isTitleLength(first) ? first : null;
  const firstContent = plainLines.find((line) => !isCompanyLine(line)
    && !COMPANY_LABEL_RE.test(line) && !URL_LABEL_RE.test(line) && !POSTING_METADATA_HEADING_RE.test(line));
  return { title, confident: title !== null && title === firstContent && isTitleCandidate(title) && isPreambleFragment(title) };
}

/**
 * Does either title contain the other as a whole phrase?
 *
 * Reverse containment (the target role contains the JD title) is only accepted
 * when the JD title carries at least two content tokens. Without that guard a
 * posting titled "Engineer" would match "Senior AI Engineer" outright, which is
 * the degenerate case the token tier exists to score as a 3.
 *
 * @param {{text: string, tokens: string[]}} jd
 * @param {{text: string, tokens: string[]}} target
 * @returns {boolean}
 */
function titlesOverlapAsPhrase(jd, target) {
  if (!jd.text || !target.text) return false;
  // "SRE" abbreviates the discipline, not only the engineer role: a trailing
  // "sre engineer" and a bare "sre" are the same title ending, while "SRE
  // Manager" and "Director of SRE" keep their own words. Folding at compare
  // time, not in normalizeRoleTitle, keeps the "sre" + "engineer" token
  // contract of the spelled-out title.
  // Level numerals are seniority, not the role ("Site Reliability Engineer
  // II" is the same title as "Site Reliability Engineer"): tokens already
  // drop them, and the phrase must too, or the ending fold cannot see the
  // real title ending.
  const canon = (t) => ` ${t.trim().replace(/ (?:i|ii|iii|iv|v)$/, '')} `.replace(/ sre engineer /g, ' sre ');
  const jdText = canon(jd.text);
  const targetText = canon(target.text);
  if (jdText === targetText) return true;
  // A folded bare "sre" is the discipline/engineer role: it matches another
  // title containing "sre" (with optional trailing tags like "(Remote)" or
  // team modifiers) when it is not a leadership or distinct occupation title.
  const SRE_LEADERSHIP_RE = /\b(?:director|manager|head|vp|vice president|chief)\b/;
  const SRE_OTHER_ROLE_RE = /\b(?:architect|analyst|consultant|designer|recruiter|specialist|coordinator|administrator|technician|researcher|officer|representative|associate|assistant|intern|apprentice|advisor|auditor|controller|supervisor|operator)\b/;
  const isBareSre = (text) => text === ' sre ';
  const allowsBareSre = (outer) =>
    outer.includes(' sre ') && !SRE_LEADERSHIP_RE.test(outer) && !SRE_OTHER_ROLE_RE.test(outer);
  const contained = (outer, inner) => {
    if (isBareSre(inner)) return allowsBareSre(outer);
    const hasSre = outer.includes(' sre ') || inner.includes(' sre ');
    return outer.includes(inner)
      && (SRE_LEADERSHIP_RE.test(inner) || !SRE_LEADERSHIP_RE.test(outer))
      && (!hasSre || SRE_OTHER_ROLE_RE.test(inner) || !SRE_OTHER_ROLE_RE.test(outer));
  };
  if (contained(jdText, targetText)) return true;
  // A canonical bare "sre" (either spelling) is specific enough on its own:
  // the two-token guard exists for generic one-word titles, not for it.
  if (contained(targetText, jdText) && (jd.tokens.length >= 2 || isBareSre(jdText) || (allowsBareSre(jdText) && !SRE_LEADERSHIP_RE.test(targetText) && !SRE_OTHER_ROLE_RE.test(targetText)))) {
    return true;
  }
  // Symmetric SRE variants such as "Site Reliability Engineer (Remote)" vs
  // "Senior Site Reliability Engineer" both collapse to bare SRE once stopwords
  // and location tags are excluded.
  return allowsBareSre(jdText) && allowsBareSre(targetText)
    && jd.tokens.every(w => w === 'sre' || w === 'engineer')
    && target.tokens.every(w => w === 'sre' || w === 'engineer');
}

/**
 * Occupation nouns so generic that sharing ONLY one of them does not count as
 * title overlap (#3680: "drop generic engineer/developer/manager when they are
 * the only overlap").
 *
 * role-matcher.mjs's `BASELINE_TOKENS` is the vocabulary this repo already
 * calibrated for "two titles whose only overlap is in this set are not the same
 * opening": "Financial Analyst" and "Data Analyst", "Sales Architect" and
 * "Solutions Architect" share a job-family suffix and nothing else. Four of its
 * entries are dropped here because for a FIT gate they are real signal, not
 * noise: a posting titled "Backend Developer" against a target of "Senior
 * Backend Engineer" shares exactly the word this gate exists to reward.
 * "software" stays generic, which is what lets `TITLE_ALIASES` expand "swe" to
 * "software engineer" without creating overlap.
 */
export const GENERIC_TITLE_NOUNS = new Set(
  [...BASELINE_TOKENS].filter((t) => !['backend', 'frontend', 'platform', 'product', 'full', 'stack', 'fullstack'].includes(t)),
);

/**
 * Score the JD title against the user's target roles.
 *
 * 5 = a `target_roles.primary` entry, exactly or as a phrase inside the title.
 * 4 = a `target_roles.archetypes[].name`, same test.
 * 3 = at least one shared CONTENT token, with `GENERIC_TITLE_NOUNS` subtracted
 *     so a shared "engineer" or "manager" alone is not treated as overlap.
 * 1 = no overlap at all.
 * 4 = unknown, when the JD states no title or the profile names no roles.
 *
 * @param {string|null} title - JD title.
 * @param {{primary: string[], archetypes: string[]}} targets
 * @returns {{score: number, evidence: string, unknown: boolean}}
 */
export function scoreTitle(title, targets) {
  const primary = (targets?.primary ?? []).filter((t) => typeof t === 'string' && t.trim());
  const archetypes = (targets?.archetypes ?? []).filter((t) => typeof t === 'string' && t.trim());
  const named = [...primary, ...archetypes];

  if (!title) {
    return { score: UNKNOWN_SCORE, evidence: 'the posting states no title', unknown: true };
  }
  if (named.length === 0) {
    return {
      score: UNKNOWN_SCORE,
      evidence: 'config/profile.yml names no target_roles to compare against',
      unknown: true,
    };
  }

  // As written first, then with QA/UX/UI folded.
  const forms = [false, true].map((foldAcronyms) => {
    const jd = normalizeRoleTitle(title, { foldAcronyms });
    const jdWithJs = normalizeRoleTitle(title, { foldAcronyms, preserveJsToken: true });
    return {
      jd,
      jdWithJs,
      jdTokens: new Set(jd.tokens),
      jdWithJsTokens: new Set(jdWithJs.tokens),
      normalize: (role) => normalizeRoleTitle(role, { foldAcronyms }),
    };
  });
  const matchesAsPhrase = (role) => forms.some((form) => {
    const normRole = form.normalize(role);
    const jd = normRole.tokens.includes('js') ? form.jdWithJs : form.jd;
    return titlesOverlapAsPhrase(jd, normRole);
  });

  for (const role of primary) {
    if (matchesAsPhrase(role)) {
      return { score: 5, evidence: `matches target role "${role}"`, unknown: false };
    }
  }
  for (const role of archetypes) {
    if (matchesAsPhrase(role)) {
      return { score: 4, evidence: `matches archetype "${role}"`, unknown: false };
    }
  }

  for (const form of forms) {
    const shared = new Set();
    for (const role of named) {
      const normRole = form.normalize(role);
      const jdTokens = normRole.tokens.includes('js') ? form.jdWithJsTokens : form.jdTokens;
      for (const token of normRole.tokens) {
        if (jdTokens.has(token) && !GENERIC_TITLE_NOUNS.has(token)) shared.add(token);
      }
    }
    if (shared.size === 0) continue;
    return {
      score: 3,
      evidence: `partial overlap with target roles on ${[...shared].map((t) => `"${t}"`).join(', ')}`,
      unknown: false,
    };
  }

  return {
    score: 1,
    evidence: `no overlap between "${title}" and target roles (${named.join(', ')})`,
    unknown: false,
  };
}

// ── Requirements coverage ────────────────────────────────────────────

// The shared extractor also reads bare lines. A standalone allowance amount
// is metadata, not a must-have skill named "EUR" or "Stipend". Keep its line
// nonempty (and keep any bullet marker) so paragraph boundaries do not change.
// Independently delimited allowance clauses can also share a requirement line.
// Preserve both the skill clause and the original line/semicolon boundaries.
function requirementsWithoutAllowances(jdText) {
  return String(jdText ?? '').split('\n').map((line) => line.split(';').map((line) => {
    if (!/bonus|budget|stipend|allowance/i.test(line)) return line;
    const figures = extractJdComp(line).annual;
    if (!figures.length || figures.some((figure) => !figure.nonSalary)) return line;
    let label = line;
    for (const figure of figures) label = label.replace(figure.raw, '');
    if (!/^\s*(?:[-*•]\s*)?(?:(?:relocation|signing|sign[- ]on)\s+bonus|training\s+budget|stipend|(?:housing\s+)?allowance)\s*:?\s*[.;]?\s*$/i.test(label)) return line;
    return line.match(/^\s*(?:[-*•]\s*)?/)[0] + '[non-salary]';
  }).join(';')).join('\n');
}

/**
 * Score how much of the JD's MUST-have list cv.md already supports.
 *
 * Required only, via `extractJdSkillsByClass`. A ratio over the flat list would
 * punish a posting for being generous with its nice-to-haves: two must-haves and
 * eight nice-to-haves would score 20% coverage on a perfect must-have match.
 *
 * No must-have block found, including a posting that states only nice-to-haves,
 * is unknown, not zero coverage.
 *
 * @param {string} jdText
 * @param {string} cvText - cv.md contents; empty when the user has no CV yet.
 * @returns {{score: number, evidence: string, unknown: boolean}}
 */
export function scoreRequirements(jdText, cvText) {
  if (!String(cvText ?? '').trim()) {
    return { score: UNKNOWN_SCORE, evidence: 'no cv.md to compare against', unknown: true };
  }

  const { required, preferred, hasAlternativeRequirements } = extractJdSkillsByClass(requirementsWithoutAllowances(jdText));
  if (hasAlternativeRequirements) {
    return { score: UNKNOWN_SCORE, evidence: 'requirements include alternatives, not independent must-haves', unknown: true };
  }
  if (required.length === 0) {
    return {
      score: UNKNOWN_SCORE,
      evidence: preferred.length > 0
        ? `the posting names ${preferred.length} nice-to-have(s) and no must-haves`
        : 'no must-have requirements could be extracted from the posting',
      unknown: true,
    };
  }

  const { existing, supportedByResume } = classifySkillGaps(required, cvText);
  const covered = existing.length + supportedByResume.length;
  const coverage = covered / required.length;

  const score = coverage >= 0.75 ? 5
    : coverage >= 0.5 ? 4
      : coverage >= 0.3 ? 3
        : coverage >= 0.15 ? 2
          : 1;

  return {
    score,
    evidence: `cv.md covers ${covered} of ${required.length} must-have requirements (${Math.round(coverage * 100)}%)`,
    unknown: false,
  };
}

// ── Domain ───────────────────────────────────────────────────────────

/**
 * Occupations that are clearly not the software/AI work career-ops targets.
 *
 * Deliberately short, and matched against the TITLE ONLY. Body text is never
 * used: a posting that mentions "accounting software" is a software job, and a
 * denylist run over prose would drop it. Multi-word entries are used wherever
 * the single word is ambiguous in tech ("warehouse associate", not "warehouse",
 * because a Data Warehouse Engineer is squarely on target; "truck driver", not
 * "driver", because device-driver roles exist).
 */
export const NON_SOFTWARE_TITLE_TERMS = Object.freeze([
  // healthcare
  'nurse', 'nursing', 'physician', 'surgeon', 'dentist', 'pharmacist',
  'veterinarian', 'paramedic', 'caregiver', 'phlebotomist', 'radiographer',
  // transport / logistics / facilities
  'truck driver', 'delivery driver', 'bus driver', 'courier',
  'warehouse associate', 'warehouse worker', 'forklift operator', 'janitor',
  'custodian', 'housekeeper', 'groundskeeper',
  // food and retail service
  'cashier', 'barista', 'waiter', 'waitress', 'bartender', 'line cook',
  'sous chef', 'head chef', 'retail associate', 'store associate',
  'sales representative', 'sales associate',
  // trades
  'plumber', 'electrician', 'welder', 'carpenter', 'roofer', 'machinist',
  'auto mechanic', 'hvac technician',
  // office / professional services outside software
  'accountant', 'bookkeeper', 'paralegal', 'attorney', 'notary',
  'receptionist', 'security guard', 'flight attendant', 'firefighter',
  'police officer', 'social worker', 'teacher', 'preschool',
]);

/**
 * Occupation nouns that make a posting a software/data role whatever else the
 * title says. When one of these appears the denylist is not consulted at all:
 * "Nurse Scheduling Platform Engineer" is an engineering job, and "Chef" is a
 * kitchen title and also a configuration-management tool.
 *
 * Nouns only, not qualifiers: "software", "data", "cloud" or "security" in a
 * title do not make it a software job ("Software Sales Representative", "Data
 * Entry Clerk", "Security Guard"), and letting them bypass the denylist would
 * hand the sales and guard postings a free pass past it.
 */
const TECH_ROLE_RE = /\b(?:(?:engineer|developer|programmer|architect|scientist)s?|engineering|(?:devops|sre|swe|sdet|mlops)s?)\b/i;

/**
 * Classify the posting as software-adjacent or clearly not, from the title.
 *
 * 5 = the title names a software/data occupation.
 * 1 = the title names a non-software occupation.
 * 4 = neither: no evidence either way, and unknown when there is no title.
 *
 * @param {string|null} title
 * @returns {{score: number, evidence: string, unknown: boolean}}
 */
export function scoreDomain(title) {
  if (!title) {
    return { score: UNKNOWN_SCORE, evidence: 'no title to classify', unknown: true };
  }
  const findTerm = (padded) => {
    for (const term of NON_SOFTWARE_TITLE_TERMS) {
      const forms = [` ${term} `, ` ${term}s `, ` ${term}es `];
      if (term.endsWith('y')) forms.push(` ${term.slice(0, -1)}ies `);
      if (forms.some((f) => padded.includes(f))) return term;
    }
    return null;
  };
  const { text } = normalizeRoleTitle(title);
  const nonSoftwareTerm = findTerm(text);
  if (TECH_ROLE_RE.test(title)) {
    // A denylisted occupation enumerated alongside the generic "engineer(s)",
    // in either order and with qualifiers, is a trade posting, not a software
    // one ("HVAC Technician and Engineers", "Engineers and HVAC Technician",
    // "HVAC Technician and Electrical Engineers"). A modifier stays software
    // ("Nurse Scheduling Platform Engineer"), and so does a title with no
    // denylisted occupation at all ("Platform Engineers").
    // Only a top-level conjunction enumerates occupations: inside a bracketed
    // modifier ("Software Engineer (Nurse and Engineer Scheduling)") it does
    // not, so both the occupation and the conjunction are read with bracketed
    // text removed, and stripping a modifier never creates a pairing.
    // Remove bracketed modifiers and trailing location/shift tags (" - Remote").
    // A leading tag ("Remote - Nurses and Engineers") is metadata too: skip
    // it and read the segment that carries the title.
    // Runs of whitespace collapse first: a pasted board's title carries double
    // spaces or a tab, and the term and list matching below only knows single
    // spaces ("Nurses  and   Engineers" reads as "Nurses and Engineers").
    const dashParts = bracketText(title).replace(/\s+/g, ' ').trim().split(/\s+[-–—]\s+/).map((p) => p.trim());
    const META_TAG_RE = /^(?:remote|hybrid|on-?site|full[- ]time|part[- ]time|contract|temporary|urgent|hiring)$/i;
    const bare = (dashParts.length > 1 && META_TAG_RE.test(dashParts[0]) ? dashParts[1] : dashParts[0]) || '';
    // An enumeration pairs a generic "engineer(s)" role with a denylisted
    // occupation as separate list items, in either order, of any length, with
    // commas, "&", "/" or "and" between them ("Nurses, Plumbers and
    // Engineers", "Notaries and Engineers", "Engineers and HVAC Technician").
    // When the opening segment already names a tech role ("Software Engineer
    // for Hospitals and Nurses"), stop before the domain preposition so its
    // "and" never splits the role; otherwise ("Director of Nurses and
    // Engineers") evaluate the post-preposition occupation list as well.
    const prepMatch = /\s+\b(for|of|in|to|at|on|with)\b\s+/i.exec(bare);
    const headPhrase = prepMatch ? bare.slice(0, prepMatch.index) : bare;
    // A domain phrase after a tech role in the tail ("Director of Software
    // Engineers for Hospitals and Nurses") belongs to that role: cut it before
    // splitting on the conjunction. A location tail ("... in London") is not
    // cut here; the occupation match drops it per item.
    let tailPhrase = prepMatch ? bare.slice(prepMatch.index + prepMatch[0].length) : '';
    const domainPrep = /\s+\b(?:for|of|to|with|at|on)\b\s+/i.exec(tailPhrase);
    if (domainPrep) {
      const beforeDomain = tailPhrase.slice(0, domainPrep.index);
      const lastItem = beforeDomain.split(/\s*(?:\band\b|[,&/])\s*/i).pop() ?? '';
      if (TECH_ROLE_RE.test(lastItem)) tailPhrase = beforeDomain;
    }
    const splitItems = (text) => text
      .split(/\s*(?:\band\b|[,&/])\s*/i)
      .map((item) => item.trim())
      .filter((item) => item !== '');
    let items;
    let rebuiltCore = null;
    if (tailPhrase && !TECH_ROLE_RE.test(headPhrase)) {
      // The preposition belongs to the last head item ("Nurses and Director
      // of Engineers"): keep the items before it and rejoin that one.
      const headItems = splitItems(headPhrase);
      const tailItems = splitItems(tailPhrase);
      const lastHead = headItems.pop();
      const first = tailItems.shift();
      items = [...headItems];
      items.push(lastHead && first ? `${lastHead} ${prepMatch[1].toLowerCase()} ${first}` : (first ?? lastHead));
      items.push(...tailItems);
      items = items.filter(Boolean);
      // The rebuilt item ("Director of Senior Electrical Engineers") is a
      // leadership prefix plus an occupation: match the occupation apart from
      // the prefix so the prefix never counts against the word limit.
      if (lastHead && first) rebuiltCore = first;
    } else {
      items = splitItems(headPhrase);
    }
    // Fold each item the way occupations fold ("HVAC-Technician", double
    // spaces): the padded forms only match one consistent spelling.
    // A trailing location or domain phrase ("Engineers in London") is not part
    // of the occupation, so it is cut before the word-limit match.
    const occupationCore = (item) => {
      const core = rebuiltCore !== null && item.endsWith(` ${rebuiltCore}`) ? rebuiltCore : item;
      return foldForCompare(core.replace(/\s+(?:for|of|in|to|at|on|with)\s+.*$/i, ''));
    };
    const engineerItem = (item) => /^(?:[\w-]+\s+){0,3}engineers?$/.test(occupationCore(item));
    const tradeItem = (item) => {
      const padded = ` ${foldForCompare(item)} `;
      return NON_SOFTWARE_TITLE_TERMS.some((term) => {
        const forms = [` ${term} `, ` ${term}s `, ` ${term}es `];
        if (term.endsWith('y')) forms.push(` ${term.slice(0, -1)}ies `);
        return forms.some((f) => padded.includes(f));
      });
    };
    const tradeAlongside = items.some((item) => engineerItem(item) && !tradeItem(item))
      && items.some((item) => tradeItem(item) && !engineerItem(item));
    if (!tradeAlongside) {
      return { score: 5, evidence: 'title names a software/data occupation', unknown: false };
    }
  }
  if (nonSoftwareTerm !== null) {
    return {
      score: 1,
      evidence: `title names a non-software occupation ("${nonSoftwareTerm}")`,
      unknown: false,
    };
  }
  return { score: UNKNOWN_SCORE, evidence: 'title names no non-software occupation', unknown: false };
}

// ── Compensation ─────────────────────────────────────────────────────

const SYMBOL_CURRENCY = Object.freeze({ '$': 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₹': 'INR', 'Rs.': 'INR', 'Rs': 'INR', euro: 'EUR', euros: 'EUR', 'zł': 'PLN' });

// A currency named as a word after the figure: "80k - 100k euros" carried no
// marker the patterns recognized, so the band was dropped entirely (#8817).
// Only words that name exactly one currency, so nothing here has to guess.
// "pound" is left out on purpose: "must lift 50 pounds" is a weight, and a
// GBP figure invented from it turns a real comparison into "unknown" (#8922).
const CURRENCY_WORDS = Object.freeze({
  euro: 'EUR', euros: 'EUR', dollar: 'USD', dollars: 'USD',
  rupee: 'INR', rupees: 'INR', yen: 'JPY',
});

// "A$140,000", "C$150,000", "NZ$": a dollar sign with the country letters glued
// to it names that country's dollar, not the US one. "US$" stays USD.
const DOLLAR_PREFIX_CURRENCY = Object.freeze({
  A: 'AUD', AU: 'AUD', C: 'CAD', CA: 'CAD', NZ: 'NZD', S: 'SGD', SG: 'SGD',
  HK: 'HKD', MX: 'MXN', R: 'BRL', NT: 'TWD', US: 'USD',
});
const DOLLAR_PREFIX_RE = /(?<![A-Za-z])(A|AU|C|CA|NZ|S|SG|HK|MX|R|NT|US)$/i;

const ISO_CODES = [
  'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD', 'SEK', 'NOK',
  'DKK', 'PLN', 'CZK', 'INR', 'SGD', 'BRL', 'MXN', 'ZAR', 'TWD',
  'CNY', 'HKD', 'KRW', 'AED', 'THB', 'MYR', 'IDR', 'HUF',
];

// "Rs. 18 lakh" and "Salary: rs. 1800000" are how Indian postings write the
// rupee; without it the figure had no currency marker at all and was not read
// (#8817). Case-insensitive through the flag on every pattern that uses CUR.
const CUR = `[$€£¥₹]|(?<![A-Za-z])Rs\\.?(?![A-Za-z])|(?:${ISO_CODES.join('|')})`;
// A number with optional grouping/decimal separators and an optional k suffix.
// `parseAmount` from providers/_salary-text.mjs owns what the separators MEAN (a period is
// thousands grouping in half of Europe); this pattern only has to find the run.
//
// The leading run is unbounded (a plain "150000" must be captured whole), and a
// grouping separator (space, comma or period) counts as part of the SAME number
// only when it is immediately followed by exactly three more digits, the actual
// shape of thousands grouping and the same rule `parseAmount`'s
// `canonicalizeSeparators` applies. Space is a grouping separator in French,
// German and Nordic listings ("75 000 EUR").
// Cap grouped runs: without this bound the trailing-currency scan retries
// every suffix of a long grouped number with no currency, taking quadratic time.
// Five groups already exceed any plausible salary in supported currencies.
const NUM_DIGITS = String.raw`(?:\d{1,2}(?:,\d{2})+,\d{3}|\d+(?:[ ,.'’]\d{3}){0,5})(?:[.,]\d+)?`;
const NUM = String.raw`${NUM_DIGITS}\s*(?:[kK]|[万萬])?`;
// The same number taking blanks only before its k. A pattern with more optional
// parts after the number gives each part the blanks in front of it: with a free
// blank run at the end of the number and before every optional part, a figure
// followed by a long run of blanks and no currency was retried at every split of
// the run (a "1" and 4,000 spaces took about 24 seconds).
const NUM_TIGHT = String.raw`${NUM_DIGITS}(?:\s*(?:[kK]|[万萬]))?`;

// Range connectors between the two bounds: "-"/"to" in English, "et"/"à" in
// French ("entre 75 000 EUR et 90 000 EUR", "de 50 000 EUR à 70 000 EUR"),
// "bis" in German ("80.000 bis 100.000 EUR"). Each alternative is bounded by
// the mandatory `\s*` on both sides, and if no number follows, the optional
// group backtracks away cleanly ("50,000 et al." never partially matches).
const RANGE_CONNECTOR = '(?:[-–—~〜～]|à|至|到|\\b(?:to|et|bis|a|tot|till|do)\\b)';

// "between $90,000 and $120,000", "zwischen 60.000 und 75.000 EUR", "entre
// 40.000 y 50.000 €", "tussen €3.500 en €4.500": "and" joins the bounds of one
// band when "between" opens it.
const BETWEEN_AND_RE = new RegExp(
  `\\b(?:between|zwischen|entre|tussen|tra|mellan|między)\\s+(?:(?:${CUR})\\s*)?${NUM_TIGHT}(?:\\s*(?:${CUR}|euros?|zł))?\\s*(and|und|y|e|en|och)(?=\\s)`,
  'gi',
);
/**
 * The text with each such connector overwritten by a hyphen of the same
 * length, so every offset stays valid and the range patterns below read it as
 * "-".
 * @param {string} text
 */
function joinBetweenBounds(text) {
  // One hyphen and spaces to the word's own length, so the range patterns read a
  // single connector and every offset stays valid.
  return text.replace(BETWEEN_AND_RE, (whole, word) => whole.slice(0, whole.length - word.length) + '-' + ' '.repeat(word.length - 1));
}

// Leading currency: "$120,000 - $150,000", "EUR 80k-100k", "£95,000".
const COMP_LEAD_RE = new RegExp(
  `(${CUR})\\s*(${NUM})(?:\\s*${RANGE_CONNECTOR}\\s*(?:${CUR})?\\s*(${NUM}))?`,
  'gi',
);
// Trailing currency: "80.000 - 100.000 EUR", "1,200,000 JPY". Symbols are not
// accepted trailing: "100 $" is rare, and "$" after a number is more often a
// shell prompt or a code sample than a salary. The ISO code is optional after
// the FIRST bound as well, because French postings repeat it on each ("75 000
// EUR et 90 000 EUR"). Capture groups: 1 = lo, 2 = the code repeated after lo
// (ignored), 3 = hi, 4 = the code that closes the match.
const COMP_TRAIL_RE = new RegExp(
  `\\b(${NUM_TIGHT})(?:\\s*(${ISO_CODES.join('|')}|euros?|dollars?|rupees?|[€£]|zł))?(?:\\s*${RANGE_CONNECTOR}\\s*(${NUM_TIGHT}))?\\s*((?:${ISO_CODES.join('|')}|euros?|dollars?|rupees?)\\b|[€£]|zł)`,
  'gi',
);

// Any cadence that is not "per year". A comp figure sitting next to one of
// these is not an annual band and is treated as no evidence, never compared
// against an annual floor.
const NON_ANNUAL_BASE_RE = /(?:(?:\b(?:per\s+hour|an\s+hour|a\s+(?:month|week|day)|per\s+(?:hr|mo|wk)|hourly|per\s+day|daily|per\s+diem|per\s+week|weekly|per\s+month|monthly|(?:al|por)\s+(?:hora|día|dia|semana|mes)|mensual(?:es)?|semanal(?:es)?|diari[oa]|par\s+(?:heure|jour|semaine|mois)|mensuel(?:le)?|hebdomadaire|journalier|(?:pro|je)\s+(?:Stunde|Tag|Woche|Monat)|stündlich|täglich|wöchentlich|monatlich)|\/\s*(?:hr|hour|d|day|wk|week|mo|month|hora|día|dia|semana|mes|heure|jour|semaine|mois|Stunde|Tag|Woche|Monat))\b|月薪)/i;
// The same cadences in Portuguese, Italian, Dutch, Swedish and Polish, and the
// German, Spanish and French forms the list above lacks. Mirrors the period
// vocabulary of compensationPeriod() in providers/_salary-text.mjs, so a
// figure the provider reader calls monthly is not called annual here. A word
// ends at a letter or digit, not at \b: "mês" and "månad" end in a non-ASCII
// letter.
const END = String.raw`(?![\p{L}\p{N}])`;
// "pcm" and "per calendar month" are a cadence only right after a money figure,
// as in compensationPeriod(): "PCM Audio Engineer £45,000" and "Band 3 PCM
// Engineer" name no period, and in "£45,000 p.a., paid per calendar month" the
// words describe the payroll. Only the words are matched here. Each one found
// goes to pcmMoneyStart(), the provider's own test of the figure in front, so
// both readers accept the same currency codes in the same case ("£2,500 GIP
// pcm", "2,500 GBP pcm", not "2,500 gbp pcm").
const PCM_WORD_RE = /^(?:pcm|p\.\s*c\.\s*m\.?|per\s+calendar\s+month)$/i;
const PCM_MARKER = String.raw`(?:pcm|p\.\s*c\.\s*m\.?|per\s+calendar\s+month)${END}`;
const NON_ANNUAL_EU = String.raw`(?:(?<![\p{L}\p{N}])(?:por\s+(?:m[êe]s|hora|dia|semana)|ao\s+(?:m[êe]s|dia)|mensais|mensal(?:mente)?|sal[áa]rio\s+mensal|semanal|di[áa]rio|al\s+(?:mese|giorno)|alla\s+settimana|all['’]ora|mensile|mensilmente|settimanale|giornalier[oa]|per\s+(?:maand|uur|week|dag|m[åa]nad|timme|vecka)|maandelijks|wekelijks|dagelijks|maandsalaris|uurtarief|i\s+m[åa]naden|m[åa]nadsl[öo]n|m[åa]natligen|miesi[ęe]cznie|(?:na|za)\s+(?:miesi[ąa]c|godzin[ęe])|tygodniowo|dziennie|im\s+Monat|in\s+der\s+Stunde|pro\s+Std\.?|par\s+mois|au\s+mois|sueldo\s+mensual|salario\s+mensual|por\s+d[íi]a)${END}|\/\s*(?:m[êe]s|mese|maand|mnd|m[åa]nad|miesi[ąa]c|mies\.?|Std\.?|uur|timme|godz\.?|settimana|vecka)${END})`;
const NON_ANNUAL_RE = new RegExp(`${NON_ANNUAL_BASE_RE.source}|${NON_ANNUAL_EU}`, 'iu');

const CONTEXT_CHARS = 40;

// Bound both sides before splitting: a long line with many amounts must not
// rescan every remaining suffix once per amount. Never borrow a marker from
// another line (e.g. a following CAD requirement or a '+' bullet).
function figureContext(text, index, length) {
  return {
    before: text.slice(Math.max(0, index - CONTEXT_CHARS), index).split(/\r?\n/).at(-1),
    after: text.slice(index + length, index + length + CONTEXT_CHARS).split(/\r?\n/, 1)[0],
  };
}

// Collect cadence on each parenthesis level once, then associate markers with
// adjacent physical figures. Overlapping leading/trailing-currency matches
// describe the SAME figure and must not steal one another's postfix cadence.
// Parenthetical amounts belong to their own level: an allowance inside a
// salary explanation cannot intercept the salary's following "per month".
const ANNUAL_BASE_RE = /\b(?:annual(?:ly)?|yearly|per\s+(?:year|annum)|a\s+year|al\s+año|por\s+año|par\s+an|pro\s+Jahr|jährlich)\b|\/\s*(?:yr|year)\b/i;
const ANNUAL_EU = String.raw`(?<![\p{L}\p{N}])(?:im\s+Jahr|jahresgehalt|jahreslohn|ao\s+ano|por\s+ano|anual(?:mente)?|anuais|all['’]anno|per\s+anno|annuo|annuale|annualmente|per\s+jaar|jaarlijks|jaarsalaris|per\s+[åa]r|[åa]rligen|[åa]rsl[öo]n|rocznie|annuel(?:le|lement)?|salario\s+anual)${END}`;
const ANNUAL_RE = new RegExp(`${ANNUAL_BASE_RE.source}|${ANNUAL_EU}`, 'iu');
const CADENCE_RE = new RegExp('(?:' + NON_ANNUAL_RE.source + ')|(?:' + PCM_MARKER + ')|(?:' + ANNUAL_RE.source + ')', 'giu');
const EXPLICIT_RATE_RE = /^(?:\/|(?:per|al|por|par|pro|je|ao|im|na|za|au|alla|all['’])\b|an\s+hour\b|a\s+(?:year|month|week|day)\b)/i;
// Words that only qualify the pay: "$5,000, monthly, before tax" is still a rate.
const PAY_QUALIFIER_ONLY_RE = /^(?:[,;\s]*(?:(?:before|after)\s+(?:tax(?:es)?|deductions)|(?:pre|post)-?tax|gross|net|taxable|in\s+total|in\s+(?:arrears|advance|full)|on\s+average|paid|approx\.?|approximately)\b)+[\s.,;!?]*$/i;
// Payment complements describe the salary; paid benefit nouns do not.
const PAYMENT_STATE = String.raw`in\s+(?:arrears|advance|full|${ISO_CODES.join('|')})`;
const PAYMENT_METHOD = String.raw`(?:by|via)\s+(?:direct\s+deposit|(?:bank|wire)\s+transfer)`;
const PAYMENT_ACCOUNT = String.raw`to\s+(?:your|the|a)\s+bank\s+account`;
const PAYMENT_QUALIFIER = String.raw`(?:out|gross|net|pro\s+rata|${PAYMENT_STATE}|${PAYMENT_METHOD}|${PAYMENT_ACCOUNT})`;
const SALARY_PAYMENT_RE = new RegExp(String.raw`^\s*(?:is\s+)?paid(?:\s+${PAYMENT_QUALIFIER})*\s*$`, 'i');
// Prefix labels may include modifiers ("monthly home office stipend").
// Stop at conjunctions so a postfix label cannot consume another pay clause.
const CADENCE_PREFIX_TAIL_RE = /^[\s:=-]*(?:(?:(?!(?:and|or|plus|with)\b)[\p{L}\p{M}-]+\s+)*(?:salary|pay|wages?|stipend|allowance|budget|bonus|compensation|rate|ctc|ote)(?:\s+of)?[\s:=-]*)?$/iu;

// A condition of the pay itself ("depending on experience", "commensurate
// with seniority"), not a separate clause.
const SALARY_CONDITION_RE = /^(?:(?:depending|based)\s+on\b|commensurate\s+with\b)/i;
// What may follow a cadence marker and still leave it owning the figure it
// sits next to. The tail is tokenized once, left to right: delimiters (",",
// ";"), conjunctions, pay qualifiers ("a month before tax"), salary
// conditions ("per month depending on experience") and benefit additions
// ("per month plus benefits"). An addition keeps its own cadence: in "plus
// a monthly bonus" the "monthly" is a modifier of the bonus, not a rate.
// Anything else is prose the cadence belongs to ("a month of paid leave",
// "a month, paid leave").
const TAIL_TOKEN_RE = new RegExp([
  String.raw`\s*(?<delim>[,;])\s*`,
  String.raw`\s*(?<add>plus|with)\s+`,
  String.raw`\s*(?<conj>and|or)\s+`,
  String.raw`(?<qual>(?:before|after)\s+(?:tax(?:es)?|deductions)|(?:pre|post)-?tax|gross|net|taxable|in\s+total|in\s+(?:arrears|advance|full)|on\s+average|paid|approx\.?|approximately)\b\s*`,
  String.raw`(?<cond>(?:depending|based)\s+on\b|commensurate\s+with\b)\s*`,
  String.raw`(?<noun>benefits?|perks?|insurance|bonus|allowances?)\b\s*`,
  String.raw`(?<word>[^\s,;]+)\s*`,
].join('|'), 'giu');

function payOnlyCadenceTail(rest) {
  const tail = rest.trim().replace(/[.!?]+$/, '').trim();
  if (tail === '' || PAY_QUALIFIER_ONLY_RE.test(tail)) return true;
  // START: a qualifier, a condition or a conjunction-led addition;
  // AFTER_DELIM: the same behind a delimiter; AFTER_CONJ: a benefit noun
  // within two modifier words; IN_CONDITION / IN_ADDITION: the rest of that
  // item, separators excepted. Anything unparsed is prose.
  let state = 'START';
  let modifiers = 0;
  let pos = 0;
  for (const m of tail.matchAll(TAIL_TOKEN_RE)) {
    if (m.index !== pos) return false;
    pos = m.index + m[0].length;
    const kind = m.groups.delim ? 'delim' : m.groups.add ? 'add' : m.groups.conj ? 'conj'
      : m.groups.qual ? 'qual' : m.groups.cond ? 'cond' : m.groups.noun ? 'noun' : 'word';
    if (state === 'IN_CONDITION') {
      if (kind === 'delim') state = 'AFTER_DELIM';
    } else if (state === 'IN_ADDITION') {
      if (kind === 'delim') state = 'AFTER_DELIM';
      else if (kind === 'add' || kind === 'conj') { state = 'AFTER_CONJ'; modifiers = 0; }
    } else if (state === 'AFTER_CONJ') {
      if (kind === 'noun') state = 'IN_ADDITION';
      else if (kind === 'word' && (modifiers += 1) <= 2) continue;
      else return false;
    } else if (kind === 'qual') state = 'START';
    else if (kind === 'cond') state = 'IN_CONDITION';
    else if (kind === 'delim') state = 'AFTER_DELIM';
    else if (kind === 'add' || kind === 'conj') { state = 'AFTER_CONJ'; modifiers = 0; }
    else return false;
  }
  return pos === tail.length && (state === 'START' || state === 'IN_CONDITION' || state === 'IN_ADDITION');
}

function prepareCadence(text) {
  const events = [];
  // Validate on the original lines and join only breaks owned by a PCM figure.
  // Replacing each character with one space preserves offsets into the JD.
  const joinedBreaks = new Set();
  for (const marker of text.matchAll(CADENCE_RE)) {
    const pcm = PCM_WORD_RE.test(marker[0]);
    if (pcm) {
      const start = pcmMoneyStart(text, marker.index);
      if (start < 0) continue;
      for (let i = start; i < marker.index + marker[0].length; i++) {
        if (text[i] === '\r' || text[i] === '\n') joinedBreaks.add(i);
      }
    } else if (/[\r\n]/.test(marker[0])) continue;
    const nonAnnual = pcm || NON_ANNUAL_RE.test(marker[0]);
    events.push({ index: marker.index, end: marker.index + marker[0].length, nonAnnual, explicitRate: EXPLICIT_RATE_RE.test(marker[0]), postfix: pcm, type: 'cadence' });
  }
  return {
    text: joinedBreaks.size ? text.replace(/[\r\n]/g, (char, offset) => joinedBreaks.has(offset) ? ' ' : char) : text,
    events,
  };
}

function nonAnnualFigureLookup(text, matches, cadenceEvents) {
  const groups = [];
  for (const match of matches.filter((match) => !/[\r\n]/.test(match[0].trim())).sort((a, b) => a.index - b.index)) {
    const end = match.index + match[0].trimEnd().length;
    const previous = groups.at(-1);
    if (previous && match.index < previous.end) {
      previous.end = Math.max(previous.end, end);
      previous.members.push(match);
    } else {
      groups.push({ index: match.index, end, members: [match], type: 'figure' });
    }
  }
  const events = [...groups, ...cadenceEvents];
  events.sort((a, b) => a.index - b.index);
  const contexts = [];
  const makeContext = () => {
    const context = { chars: [], events: [] };
    contexts.push(context);
    return context;
  };
  let current = makeContext();
  const stack = [];
  let eventIndex = 0;
  // Each character appears in one context only. Nested details disappear from
  // the outer gap, avoiding full suffix rescans for every salary on a long line.
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '\r' || char === '\n') {
      stack.length = 0;
      current = makeContext();
    } else if (char === '(') {
      current.chars.push(' ');
      const parent = current;
      stack.push(parent);
      current = makeContext();
      current.parent = parent;
      current.parentOffset = parent.chars.length - 1;
      current.parentPrefixStart = Math.max(parent.lastEventEnd ?? 0, parent.lastChildEnd ?? 0);
      current.parentHadFigure = Boolean(parent.hasFigure);
    } else if (char === ')') {
      if (stack.length) current.closed = true;
      const childHasFigure = current.hasFigure;
      current = stack.pop() ?? current;
      current.hasFigure ||= childHasFigure;
      current.chars.push(' ');
      current.lastChildEnd = current.chars.length;
    } else if (char === ';' && stack.length === 0) {
      current = makeContext();
    } else {
      while (eventIndex < events.length && events[eventIndex].index === i) {
        const event = events[eventIndex++];
        event.offset = current.chars.length;
        event.offsetEnd = event.offset + event.end - event.index;
        current.events.push(event);
        current.lastEventEnd = event.offsetEnd;
        if (event.type === 'figure') current.hasFigure = true;
      }
      current.chars.push(char);
    }
  }
  // Bare figure/cadence wrappers are transparent: "Monthly salary ($40k)"
  // and "$40k (per month)" associate exactly as their unwrapped forms. Work
  // inside out so doubled wrappers remain transparent too. A figure with its
  // own cadence, or prose such as "including a $200 allowance", stays isolated.
  for (const context of contexts) context.surface = context.chars.join('');
  const proxies = [];
  for (let i = contexts.length - 1; i >= 0; i--) {
    const context = contexts[i];
    // Inner-wrapper promotions append out of order; sort so the first event
    // is the surface's first, not the last one pushed.
    context.events.sort((a, b) => a.offset - b.offset);
    const event = context.events[0];
    const parentGap = context.parent ? context.parent.surface.slice(context.parentPrefixStart, context.parentOffset) : '';
    const prefix = parentGap.split(/\b(?:and|or|plus|with)\b|,/i).at(-1).trim();
    const newPayHead = prefix && CADENCE_PREFIX_TAIL_RE.test(prefix);
    if (context.parent && context.closed && context.events.length === 1
      // A glued dollar prefix ("(NT$80,000) monthly") is part of the figure.
      && !context.surface.slice(0, event.offset).replace(DOLLAR_PREFIX_RE, '').trim()
      && ((event.type === 'figure'
          // "($60,000 gross)": a pay-only qualifier still leaves the figure transparent.
          ? /^[\s+]*$/.test(context.surface.slice(event.offsetEnd))
            || /^\s*(?:gross|net|taxable|(?:before|after)\s+tax(?:es)?)\s*[.,;!?]*$/i.test(context.surface.slice(event.offsetEnd))
          : /^\s*$/.test(context.surface.slice(event.offsetEnd)))
        // An explicit rate stays transparent with nothing after it, a pay-only
        // qualifier or a comma-led note ("(per month, depending on locale)").
        // Prose that continues the cadence ("a month of paid leave") does not.
        || (event.type === 'cadence' && event.explicitRate && !newPayHead
          && payOnlyCadenceTail(context.surface.slice(event.offsetEnd))))) {
      context.events.pop();
      event.offset = context.parentOffset;
      event.offsetEnd = context.parentOffset + 1;
      context.parent.events.push(event);
    } else if (context.parent && context.closed && context.events.length > 1
      && context.events.every((item) => item.type === 'cadence')
      && event.explicitRate && !newPayHead
      && !context.surface.slice(0, event.offset).trim()
      && payOnlyCadenceTail(context.surface.slice(event.offsetEnd))) {
      // A wrapper of cadence-only events whose tail tokenizes away belongs
      // to the parent figure: "(per month, plus a monthly bonus)" keeps the
      // salary monthly; the addition's own cadence is part of its tail.
      context.events.length = 0;
      event.offset = context.parentOffset;
      event.offsetEnd = context.parentOffset + 1;
      context.parent.events.push(event);
    } else if (context.parent && context.closed) {
      context.events.sort((a, b) => a.offset - b.offset);
      const target = context.events.find((item) => item.type === 'figure');
      const first = context.events[0];
      // An isolated standalone amount still occupies a physical owner slot in
      // its parent. A pay head also opens a slot: "monthly stipend ($200 for
      // equipment)". Explanations after an existing amount ("$40k (including
      // a $200 allowance) per month") do not open a competing slot.
      const standalone = first && !context.surface.slice(0, first.offset).trim()
        && (!context.parentHadFigure || /[,]|\b(?:and|or|plus|with)\b/i.test(parentGap));
      if (target && (standalone || newPayHead)) {
        const proxy = { type: 'figure', target, offset: context.parentOffset, offsetEnd: context.parentOffset + 1 };
        context.parent.events.push(proxy);
        proxies.push(proxy);
      }
    }
  }
  const excluded = new Set();
  for (const context of contexts) {
    const surface = context.surface;
    context.events.sort((a, b) => a.offset - b.offset);
    let previous = null;
    let markers = [];
    const attach = (next) => {
      const last = markers.at(-1);
      // "monthly stipend $200" prefixes the next figure; "per year, plus
      // $200" remains a postfix of the previous one. Only the final marker in
      // a gap can prefix its next figure, so every gap is examined once.
      const tail = next && last ? surface.slice(last.offsetEnd, next.offset).replace(new RegExp('(?:' + CUR + ')\\s*$', 'i'), '').replace(DOLLAR_PREFIX_RE, '') : '';
      // "pcm" is accepted only behind its figure: "£10,000 pcm - £12,000 pcm".
      const prefixesNext = next && last && !last.postfix && CADENCE_PREFIX_TAIL_RE.test(tail);
      let bridgeEnd = previous?.offsetEnd ?? 0;
      let conjunction = false;
      let comma = false;
      let independentPayClause = false;
      // null is outside an exclusion; a boolean records whether it names a pay item.
      let excludedPayClause = null;
      for (let i = 0; i < markers.length; i++) {
        const marker = markers[i];
        const bridge = surface.slice(bridgeEnd, marker.offset);
        bridgeEnd = marker.offsetEnd;
        conjunction ||= /\b(?:and|or|plus|with|excluding)\b/i.test(bridge);
        comma ||= bridge.includes(',');
        // Keep excluded items separate from paid additions. A comma or
        // "and paid" returns the rate to salary; "or per month" does not.
        const clauses = bridge.split(/(\b(?:and|or|plus|with|excluding|except|without)\b|,)/i);
        for (let j = 0; j < clauses.length; j += 2) {
          const separator = clauses[j - 1]?.toLowerCase();
          const clause = clauses[j];
          // Accept payment qualifiers, not benefits such as paid leave or training.
          const salaryPayment = SALARY_PAYMENT_RE.test(clause);
          if (/^(?:excluding|except|without)$/.test(separator ?? '')) {
            excludedPayClause = false;
          } else if (separator === ',' || /^(?:plus|with)$/.test(separator ?? '')
            || (/^(?:and|or)$/.test(separator ?? '') && salaryPayment)) {
            excludedPayClause = null;
          }
          const payItem = /\b(?:stipend|allowance|budget|bonus|sign[- ]on)\b/i.test(clause);
          if (excludedPayClause !== null) excludedPayClause ||= payItem;
          else if (separator && payItem) independentPayClause = true;
        }
        const owner = !previous || (marker === last && prefixesNext) ? next : previous;
        if (!owner) continue;
        // A separately named pay item owns its following rate even without
        // an amount: "plus a stipend paid weekly or per month". Retain that
        // owner through every cadence marker until the next physical figure.
        if (owner === previous && (independentPayClause || excludedPayClause)) continue;
        const continuation = surface.slice(marker.offsetEnd, markers[i + 1]?.offset ?? next?.offset ?? surface.length)
          .trim().replace(/[.!?]+$/, '').trim();
        // An adjectival cadence in a separate clause describes that clause,
        // even when it has no amount ("plus a monthly stipend"). Commas also
        // separate unrelated prose, while "$40k, monthly salary" remains a
        // pay label and "$40k, per month" remains an explicit rate.
        // A benefit duration joined to the figure ("plus a month of paid
        // leave") is prose, not the figure's rate, however it is spelled.
        // Pay qualifiers, salary conditions and comma-led notes still belong
        // to the rate (payOnlyCadenceTail owns that vocabulary).
        // The tokenizer also reads the complete tail, so an internal cadence
        // marker cannot split a benefit addition: "per month plus a monthly
        // bonus" keeps "per month" as the salary cadence; the bonus cadence
        // stays separate.
        const wholeTail = surface.slice(marker.offsetEnd, next?.offset ?? surface.length);
        if (owner === previous && /[\p{L}\p{M}]/u.test(continuation) && !payOnlyCadenceTail(continuation)
          && !payOnlyCadenceTail(wholeTail)
          && (conjunction || (comma && !CADENCE_PREFIX_TAIL_RE.test(continuation)))) continue;
        const distance = marker.offset < owner.offset ? owner.offset - marker.offsetEnd : marker.offset - owner.offsetEnd;
        if (owner.cadenceDistance === undefined || distance < owner.cadenceDistance) {
          owner.cadenceDistance = distance;
          owner.nonAnnual = marker.nonAnnual;
        }
      }
      markers = [];
    };
    for (const event of context.events) {
      if (event.type === 'cadence') markers.push(event);
      else {
        attach(event);
        previous = event;
      }
    }
    attach(null);
  }
  // Local explicit cadence wins. Only otherwise may an enclosing owner slot
  // supply it; process outer proxies first to support nested wrappers.
  for (let i = proxies.length - 1; i >= 0; i--) {
    const proxy = proxies[i];
    if (proxy.cadenceDistance !== undefined && proxy.target.cadenceDistance === undefined) {
      proxy.target.cadenceDistance = proxy.cadenceDistance;
      proxy.target.nonAnnual = proxy.nonAnnual;
    }
  }
  for (const group of groups) {
    if (group.nonAnnual) for (const member of group.members) excluded.add(member);
  }
  return (match) => excluded.has(match);
}

// "$100k+" leaves the top open; "$80k + equity" adds a component to a figure
// that is still the whole stated salary. A "+" read as open turned a band below
// the floor into one with "no top to compare". Only an add-on noun right after
// the "+" closes it, so "$100k+ DOE" stays open.
function opensUpperBound(after) {
  const plus = /^\s*\+\s*(?:an?\s+)?(?:annual\s+)?([\p{L}]+)/u.exec(after);
  if (plus && ADD_ON_NOUNS.has(plus[1].toLowerCase())) return false;
  return /^\s*\+/.test(after);
}

function isOpenLowerBound(before, after, hi) {
  return opensUpperBound(after)
    || (!hi && /\b(?:from|starting\s+at|starts?\s+at|at\s+least)\s*$/i.test(before.trimEnd()));
}

// An explicit bonus, stipend, budget or company funding/revenue figure is not an annual pay band, even when
// it exceeds the magnitude heuristic below. Choose the nearest label within
// the same short clause so "Base $150k, bonus $50k" keeps its actual salary.
// Unlabelled bands and localized salary wording remain accepted: requiring an
// English salary keyword would turn ordinary non-English disclosures unknown.
const COMP_KIND_RE = /\b(?:(bonus|stipend|allowance|budget|sign[- ]on|raised|funding|funded|valuation|investment|series\s+[a-f]|revenue|arr)|salary|compensation|base(?:\s+pay)?|wages?|annual\s+pay|ctc|ote)\b/gi;
// A scale word can count people or things instead of money: "we serve 50 lakh
// users" is a headcount, and reading it as pay invents a salary (#8922). A
// closed list, and only consulted for a figure with no currency marker.
const COUNTED_NOUN_RE = /^\s*(?:of\s+)?(?:users?|customers?|people|employees|members|subscribers?|downloads?|installs?|transactions?|orders?|merchants?|sellers?|buyers?|drivers?|riders?|households?|students?|learners?|businesses|companies|visits?|visitors?|calls?|records?|articles?|listings?|partners?|clients?|followers?|views?)\b/i;

/**
 * The currency a lakh/crore figure states for itself, if it states one.
 *
 * "USD 2 lakh" and "2 lakh USD" are dollars: the scale word's INR default
 * applies only when the figure names no currency at all, and overriding a
 * stated one flipped a currency mismatch into a below-floor verdict (#8922).
 *
 * @param {string} before
 * @param {string} after
 * @returns {string|null}
 */
function statedIndianCurrency(before, after) {
  const prefix = new RegExp('\\b(' + ISO_CODES.join('|') + ')[^\\S\\r\\n]*$', 'i').exec(before)?.[1];
  if (prefix) return toCurrencyCode(prefix);
  // "yen" is spelled out like the other currency words but was left out of this
  // list, so "2 lakh yen" fell back to the scale word's rupee default (CodeRabbit
  // on #8992).
  const suffix = new RegExp('^[^\\S\\r\\n]*(euros?|dollars?|rupees?|yen|' + ISO_CODES.join('|') + ')\\b', 'i').exec(after)?.[1];
  return suffix ? toCurrencyCode(suffix) : null;
}

// A dollar sign can carry the country letters glued to it ("US$90,000"), the
// same spellings DOLLAR_PREFIX_RE reads elsewhere, so a revision written that
// way is a revision and not a funding round.
const REVISION_DOLLAR = String.raw`(?:(?:A|AU|C|CA|NZ|S|SG|HK|MX|R|NT|US)\$|[$₹€£¥])`;
// The country letters may also sit right before the figure the revision test
// stops at, because the "$" itself belongs to the figure being classified:
// "raised to US$90,000" leaves " to US" between "raised" and the "$".
const REVISION_CURRENCY_TAIL = String.raw`(?:(?:A|AU|C|CA|NZ|S|SG|HK|MX|R|NT|US)\$?|[$₹€£¥])?`;
const REVISION_AMOUNT = String.raw`(?:(?:inr|rs\.?|usd|eur|gbp|cad|aud|sgd|aed|rupees?)\s*)?${REVISION_DOLLAR}?\s*\d[\d.,]*(?:\s*(?:-|–|to)\s*\d[\d.,]*)?\s*(?:lpa|lakhs?|crores?|cr|k|m|l)?`;
const REVISION_TO_RE = new RegExp(String.raw`^\s+(?:from\s+${REVISION_AMOUNT}\s+)?to\s*(?:(?:inr|rs\.?|usd|eur|gbp|cad|aud|sgd|aed|rupees?)\s*)?${REVISION_CURRENCY_TAIL}\s*$`, 'iu');
const REVISION_FROM_RE = new RegExp(String.raw`^\s+from\s*(?:(?:inr|rs\.?|usd|eur|gbp|cad|aud|sgd|aed|rupees?)\s*)?${REVISION_CURRENCY_TAIL}\s*$`, 'i');
const REVISION_AMOUNT_RE = new RegExp(REVISION_AMOUNT, 'giu');
// A clause that raises pay has no subject of its own. Aspect and voice words
// ("was", "has been") and adverbs ("sharply", "hereby", "now") may stand
// between the pay and "raised"; any other word before the verb is a subject.
// Pay modifiers count as auxiliaries: "after tax raised to ..." is a revision.
const REVISION_AUX = new Set(['after', 'tax', 'taxes', 'gross', 'net', 'pre', 'post', 'base', 'was', 'is', 'were', 'are', 'be', 'been', 'being', 'has', 'have', 'had', 'will', 'shall', 'would', 'got', 'gets', 'get', 'to', 'not', 'then', 'now', 'also', 'just', 'again', 'further', 'later', 'soon', 'still', 'already', 'hereby', 'thus', 'therefore', 'hence', 'once', 'twice', 'recently', 'currently', 'effectively']);
const REVISION_PRONOUN = new Set(['we', 'they', 'i', 'he', 'she', 'it', 'you', 'who', 'which']);
// A subordinator opens a new clause that must bring its own subject.
const CLAUSE_OPENER = /^(?:when|whenever|while|since|because|that|as|if|where|until|though|although|once)$/i;
// "after" and "before" are salary modifiers only before a pay noun ("after
// tax", "before deductions"). Anything else after them is a clause of its own
// ("after Acme raised", "after the round raised", "after we raised").
const PREPOSITION_OPENER = /^(?:after|before)$/i;
const PAY_MODIFIERS = new Set(['annual', 'yearly', 'quarterly', 'monthly', 'performance', 'midyear', 'mid-year', 'year-end', 'first', 'second', 'final', 'formal', 'salary', 'compensation', 'pay', 'probation', 'six-month', 'three-month']);
const PAY_NOUNS = new Set(['tax', 'taxes', 'deduction', 'deductions', 'bonus', 'bonuses', 'commission', 'commissions', 'relocation', 'probation', 'review', 'reviews', 'appraisal', 'appraisals', 'incentive', 'incentives', 'benefits', 'allowances', 'allowance', 'pf', 'epf', 'esop', 'esops', 'equity', 'stock', 'rsu', 'rsus', 'overtime', 'onboarding', 'joining', 'training', 'confirmation']);
// Pay components a posting adds after a "+" (see opensUpperBound).
const ADD_ON_NOUNS = new Set([...PAY_NOUNS, 'super', 'superannuation', 'pension', 'options', 'shares', 'perks']);
const PAY_DETERMINERS = new Set(['the', 'a', 'an', 'our', 'your', 'their', 'its', 'his', 'her', 'this', 'each', 'every']);
// A pay noun phrase: optional qualifiers, then a pay noun ("annual review",
// "tax", "performance appraisal"). Anything else is the start of a clause.
function followsPayNounPhrase(tokens, from) {
  for (let i = from; i < tokens.length; i += 1) {
    const t = tokens[i].toLowerCase();
    if (PAY_NOUNS.has(t)) return true;
    if (!PAY_MODIFIERS.has(t) && !PAY_DETERMINERS.has(t)) return false;
  }
  return false;
}
/**
 * The text between a pay label and "raised". Inside the label's own noun
 * phrase ("Salary for our team raised to") the label governs. After a comma, a
 * previous amount or a subordinator, "raised" is a revision only when that
 * clause is subjectless: tokens are dropped when they are adverbs or aspect
 * words, and any word left over is a subject ("we", "our team", "investors").
 * Without a boundary, a subject pronoun still rejects.
 */
function isPayRevisionLead(gap) {
  const amounts = gap.match(REVISION_AMOUNT_RE) || [];
  if (amounts.filter((x) => /\d/.test(x)).length > 1) return false;
  const marked = gap.replace(REVISION_AMOUNT_RE, ' , ');
  // A colon is the label's own punctuation ("Salary: raised to ...") and
  // reads as the same clause boundary as the comma.
  if (!/^[\p{L}\s,:,'’-]*$/u.test(marked.replace(/:/g, ' , '))) return false;
  const tokens = marked.replace(/[:,]/g, ' , ').split(/\s+/).filter(Boolean);
  let start = 0;
  let boundary = false;
  tokens.forEach((tok, i) => {
    const opens = CLAUSE_OPENER.test(tok)
      || (PREPOSITION_OPENER.test(tok) && !followsPayNounPhrase(tokens, i + 1));
    if (tok === ',' || opens) { start = i + 1; boundary = true; }
  });
  const clause = tokens.slice(start).map((t) => t.toLowerCase().replace(/['’]s$/, ''));
  if (boundary) {
    return clause.every((t) => REVISION_AUX.has(t) || /^[a-z]+ly$/.test(t));
  }
  return !clause.some((t) => REVISION_PRONOUN.has(t));
}
// A pay label can sit a determiner and a pay noun phrase before "raised"
// ("Salary before the annual review raised to"), past CONTEXT_CHARS.
const REVISION_REACH = 24;
function isNonSalaryFigure(text, index, length) {
  const before = text.slice(Math.max(0, index - CONTEXT_CHARS - REVISION_REACH), index).split(/\n|[;!?]|\.\s/).at(-1);
  const after = text.slice(index + length, index + length + CONTEXT_CHARS).split(/\n|[;!?]|\.\s/, 1)[0];
  const context = before + ' '.repeat(length) + after;
  let closest = Infinity;
  let nonSalary = false;
  // End of the pay label that directly governs the next match, or -1.
  let payLabelEnd = -1;
  for (const match of context.matchAll(COMP_KIND_RE)) {
    if (match.index >= before.length + length
      && /\b(?:plus|and|with)\b/i.test(context.slice(before.length + length, match.index))) continue;
    // "Salary raised to ₹8 LPA" is a pay revision, not company capital. A
    // "raised" is a revision when a pay label governs it: the text between them
    // is words, plus at most the previous amount ("Salary ₹8 LPA was raised to
    // ₹18 LPA", "Base ₹8 LPA, raised to ₹10 LPA"), with no company subject
    // ("Base ₹8 LPA, we raised to INR 10 crore" is funding). Its "to" must lead
    // straight into the figure, optionally after "from <amount>". "We raised
    // to date $10M" and "We raised to $10M" keep the funding label.
    const raisedGoverned = match[1] && /^raised$/i.test(match[1]) && payLabelEnd >= 0
      && isPayRevisionLead(context.slice(payLabelEnd, match.index));
    if (!match[1]) payLabelEnd = match.index + match[0].length;
    else if (!raisedGoverned) payLabelEnd = -1;
    if (match[1] && raisedGoverned && match.index + match[0].length <= before.length
      && (REVISION_TO_RE.test(context.slice(match.index + match[0].length, before.length))
        || REVISION_FROM_RE.test(context.slice(match.index + match[0].length, before.length)))) continue;
    const distance = match.index < before.length
      ? before.length - match.index - match[0].length
      : match.index - before.length - length;
    if (distance < closest) {
      closest = distance;
      nonSalary = Boolean(match[1]);
    }
  }
  return nonSalary;
}

/**
 * India's de-facto annual-comp notation: "12 LPA", "22-28 LPA", "CTC 18 LPA"
 * (Lakhs Per Annum; 1 lakh = 100,000), and the same figures written out as
 * lakh, lac, crore or Cr. Matched on its own because a posting or a profile
 * floor written this way carries no ISO code: the unit already implies INR and
 * an annual cadence.
 *
 * Both bounds may repeat the currency and the unit ("₹18 - ₹24 LPA",
 * "₹1.2 Cr - ₹1.6 Cr"), which is how the notation is usually written when the
 * currency symbol is present; reading only the last figure dropped the floor.
 *
 * Four digits is more lakhs than any posting states, and the second bound is
 * reached only through a connector, so a long digit run cannot make the two
 * number groups backtrack against each other.
 */
// A grouped figure is one number: "1,000 lakhs" is a thousand lakhs, so the
// commas stay inside the run and the match cannot start after one of them
// (#8922).
const LPA_NUM = String.raw`(?<![\d.,])\d(?:[\d,]*\d)?(?:\.\d+)?`;
const LPA_UNIT = String.raw`(?:lpa|lakhs?|lacs?|crores?|cr)`;
const LPA_CURRENCY = String.raw`(?:(?:₹|Rs\.?|INR)\s*)?`;
// The optional unit takes the blanks in front of it, as with NUM_TIGHT.
const LPA_RANGE_RE = new RegExp(`${LPA_CURRENCY}(${LPA_NUM})(?:\\s*(${LPA_UNIT}))?\\s*(?:[-–—]|to)\\s*${LPA_CURRENCY}(${LPA_NUM})\\s*(${LPA_UNIT})\\b`, 'gi');
const LPA_RE = new RegExp(`${LPA_CURRENCY}(${LPA_NUM})\\s*(${LPA_UNIT})\\b`, 'gi');
const LPA_MULTIPLIER = 100_000;
const CRORE_MULTIPLIER = 10_000_000;

/** Rupee value of one lakh or one crore figure. */
function lpaMultiplier(unit) {
  return /^cr/i.test(String(unit ?? '')) ? CRORE_MULTIPLIER : LPA_MULTIPLIER;
}

/**
 * A bare lakh or crore figure ("15 lakh users", "10 crore downloads") states a
 * magnitude, not pay. The unit reader takes one that has neither a currency in
 * front nor an annual marker behind it, because "Compensation: 12 Lacs" is
 * real pay, so a figure is dropped only when a quantity noun follows its unit.
 */
const QUANTITY_NOUN_RE = /^\s*(?:users?|downloads?|installs?|customers?|clients?|members?|subscribers?|followers?|visitors?|visits?|people|employees?|companies|records?|listings?|jobs?|roles?|applicants?|candidates?|orders?|transactions?|shipments?|devices?|vehicles?|hours?|acres?|sq\.?\s*ft)\b/i;
const INDIAN_CURRENCY_PREFIX_RE = /^\s*(?:₹|Rs\.?|INR)/i;
const ANNUAL_MARKER_AFTER_RE = /^\s*(?:per\s+annum|p\.?\s*a\.?|per\s+year|annually|yearly|\/\s*(?:yr|year))/i;

function isBareMagnitude(match, text) {
  if (INDIAN_CURRENCY_PREFIX_RE.test(match[0])) return false;
  // "LPA" already says per annum, so a figure written with it is pay whatever
  // word follows on the same line ("12 LPA role", "12 LPA backend engineer").
  if (/^lpa$/i.test(String(match.loUnit ?? ''))) return false;
  // A quantity noun has to follow the unit in the same clause: the lookahead
  // stops at the end of the line, so "CTC: 12 LPA" with "Role: Backend
  // Engineer" on the next line keeps its salary.
  const after = text.slice(match.index + match[0].length, match.index + match[0].length + 24).split(/\r?\n/, 1)[0];
  if (ANNUAL_MARKER_AFTER_RE.test(after)) return false;
  return QUANTITY_NOUN_RE.test(after);
}

/**
 * Every lakh/crore figure in `text`, in document order, each with its own
 * multiplier. A single figure inside a range ("₹24 LPA" in "₹18 - ₹24 LPA")
 * is part of that range, not a second figure.
 *
 * @param {string} text
 * @returns {Array<Array<string> & {index: number, lo: string, loUnit: string, hi: string|undefined, hiUnit: string}>}
 */
function indianUnitMatches(text) {
  const out = [];
  for (const m of text.matchAll(LPA_RANGE_RE)) {
    const match = [m[0]];
    match.index = m.index;
    match.lo = m[1];
    // "₹80 lakh - ₹1.2 crore": each bound carries its own unit, and a bound with
    // none inherits the unit the range states ("18-24 LPA").
    match.loUnit = m[2] ?? m[4];
    match.hi = m[3];
    match.hiUnit = m[4];
    out.push(match);
  }
  for (const m of text.matchAll(LPA_RE)) {
    const start = m.index;
    const end = start + m[0].trimEnd().length;
    if (out.some((range) => start < range.index + range[0].trimEnd().length && range.index < end)) continue;
    const match = [m[0]];
    match.index = start;
    match.lo = m[1];
    match.loUnit = m[2];
    match.hi = undefined;
    match.hiUnit = m[2];
    out.push(match);
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * A stated annual figure smaller than this fraction of the user's own floor is
 * not the salary the user is reading: it is a signing bonus, a learning budget,
 * a stipend, or a funding round captured at the wrong magnitude ("$10 million"
 * matches as 10). Whatever it is, it is not evidence about pay for the role, so
 * `scoreComp` ignores it rather than scoring it as a lowball.
 */
const PLAUSIBLE_FLOOR_FRACTION = 0.25;

/**
 * Normalize a captured currency token to an ISO-4217-style code.
 *
 * @param {string|undefined} token
 * @returns {string|null}
 */
function toCurrencyCode(token) {
  if (!token) return null;
  const trimmed = String(token).trim();
  // Postings write the rupee marker as Rs., rs. and RS. The table holds one
  // spelling, and the patterns find all of them, so resolve it here (#8922).
  if (/^rs\.?$/i.test(trimmed)) return 'INR';
  return SYMBOL_CURRENCY[trimmed]
    ?? CURRENCY_WORDS[trimmed.toLowerCase()]
    ?? (/^[A-Za-z]{3}$/.test(trimmed) ? trimmed.toUpperCase() : null);
}

/**
 * Hand a captured numeric run (or pair) to providers/_salary-text.mjs's `parseAmount`.
 *
 * `parseAmount` is anchored and accepts `-`, `–` and `—` between the bounds but
 * not the word "to", so the pair is rejoined with a hyphen here. Whitespace
 * inside a run ("120 k") is removed for the same reason.
 *
 * @param {string} lo
 * @param {string|undefined} hi
 * @returns {{min: number, max: number, mid: number}|null}
 */
function parseCapturedRange(lo, hi) {
  const clean = (s) => String(s ?? '').replace(/\s+/g, '');
  const loText = clean(lo);
  if (!loText) return null;
  const hiText = clean(hi);
  return parseWithWan(hiText ? `${loText}-${hiText}` : loText);
}

/**
 * parseAmount() for text that may carry a 万/萬 (×10,000) magnitude.
 *
 * parseAmount reads 万/萬 itself, with the Chinese separator rules (a period is
 * a decimal point there: "120.500萬" is 1,205,000), and a 万/萬 on either bound
 * of a range scales both. So the text goes in whole, unit included, and nothing
 * is rescaled here. Stripping the unit first sent the figure through the generic
 * rules, where "120.500" is a thousands group, and the rescale then read it as
 * 1,205,000,000. Only a figure parseAmount cannot read with the unit on, such as
 * the comma-grouped "1,200萬", falls back to strip-and-scale.
 *
 * @param {string} text
 * @returns {{min: number, max: number, mid: number}|null}
 */
function parseWithWan(text) {
  const whole = parseAmount(text);
  if (whole || !/[万萬]/.test(text)) return whole;
  const stripped = parseAmount(text.replace(/[万萬]/g, ''));
  return stripped
    ? { min: stripped.min * 10000, max: stripped.max * 10000, mid: stripped.mid * 10000 }
    : null;
}

/**
 * Every stated compensation figure in a JD, in document order.
 *
 * A currency marker (or the LPA notation) is required, which is what keeps
 * years, headcounts and version numbers out. A figure sitting next to an
 * hourly/daily/weekly/monthly cadence word is reported separately as
 * `nonAnnual`: that is evidence the posting stated comp, and evidence that it
 * cannot be compared with an annual floor, so `scoreComp` treats it as unknown
 * rather than as a match. Choosing between several annual figures is
 * `scoreComp`'s job, because it needs the user's floor to do it.
 *
 * @param {string} jdText
 * @returns {{annual: Array<{min: number, max: number, open: boolean, currency: string|null, raw: string, nonSalary: boolean}>,
 *            nonAnnual: {raw: string}|null}} `open` marks a lower bound with no top ("$100k+").
 */
export function extractJdComp(jdText) {
  const original = String(jdText ?? '');
  const { text, events: cadenceEvents } = prepareCadence(joinBetweenBounds(unifyRangeDashes(original)));
  // Matches are read on the joined text; the figure shows the words as written.
  const rawOf = (/** @type {RegExpMatchArray} */ m) => original.slice(m.index, (m.index ?? 0) + m[0].length).trim();
  const leading = [...text.matchAll(COMP_LEAD_RE)];
  const trailingAll = [...text.matchAll(COMP_TRAIL_RE)];
  const lpa = indianUnitMatches(text).filter((m) => !isBareMagnitude(m, text));
  // "from US$120,000 to US$150,000": the second bound carries its own glued
  // country letters, which the range pattern cannot consume, so read it as the
  // top of the same range instead of a separate figure below an open "from".
  // Merge only when both bounds name the same currency and sit on one line.
  const rangeTail = new RegExp(`^\\s*${RANGE_CONNECTOR}\\s*(A|AU|C|CA|NZ|S|SG|HK|MX|R|NT|US)\\$\\s*(${NUM})`, 'i');
  const leadingItems = [];
  let consumedTo = -1;
  for (const m of leading) {
    if (m.index < consumedTo) continue;
    const tail = m[3] === undefined ? rangeTail.exec(text.slice(m.index + m[0].length)) : null;
    const full = tail ? m[0] + tail[0] : '';
    if (tail && !/[\r\n]/.test(full.trim())) {
      const head = text.slice(0, m.index);
      const glued = m[1] === '$' ? DOLLAR_PREFIX_RE.exec(head) : null;
      // An explicit ISO code wins over the dollar symbol, as in `consider`.
      // Read both codes on this line only: one on a neighbouring line belongs to another figure.
      const isoBefore = new RegExp('\\b(' + ISO_CODES.join('|') + ')[^\\S\\r\\n]*$', 'i').exec((glued ? head.slice(0, glued.index) : head).split(/\r?\n/).at(-1))?.[1];
      const isoAfter = new RegExp('^[^\\S\\r\\n]*(' + ISO_CODES.join('|') + ')\\b', 'i').exec(text.slice(m.index + full.trimEnd().length).split(/\r?\n/, 1)[0])?.[1];
      const firstCurrency = isoBefore ? toCurrencyCode(isoBefore) : glued ? DOLLAR_PREFIX_CURRENCY[glued[1].toUpperCase()] : toCurrencyCode(m[1]);
      const secondCurrency = isoAfter ? toCurrencyCode(isoAfter) : DOLLAR_PREFIX_CURRENCY[tail[1].toUpperCase()];
      if (firstCurrency && firstCurrency === secondCurrency) {
        consumedTo = m.index + full.length;
        leadingItems.push({ match: Object.assign([full], { index: m.index }), token: m[1], lo: m[2], hi: tail[2] });
        continue;
      }
    }
    leadingItems.push({ match: m, token: m[1], lo: m[2], hi: m[3] });
  }
  // "€60.000 – 80.000 €" is one band: a trailing symbol match that sits inside
  // a leading one would report it twice. A trailing match that overlaps one but
  // ends on a different upper bound is another band, so it is kept. Both sides
  // are compared by that upper bound, which is the lower bound when a figure
  // states only one amount: in "Salary €60.000 – €80.000 €" the closing "€"
  // reads as a lone 80.000, and the band it closes is the one to drop.
  const upperBound = (lo, hi) => parseCapturedRange(lo, hi)?.max ?? null;
  const endsAtSameBound = (item, m) => {
    const upper = upperBound(item.lo, item.hi);
    return upper !== null && upper === upperBound(m[1], m[3]);
  };
  const trailing = trailingAll.filter((m) => !/^[€£]$/.test(m[4]) || !leadingItems.some((item) => m.index < item.match.index + item.match[0].length && item.match.index < m.index + m[0].length && endsAtSameBound(item, m)));
  const hasNonAnnualCadence = nonAnnualFigureLookup(text, [...leadingItems.map((item) => item.match), ...trailing, ...lpa], cadenceEvents);
  const annual = [];
  let nonAnnual = null;

  const consider = (match, currencyToken, lo, hi) => {
    // A currency or second bound on another line may belong to a requirement.
    if (/[\r\n]/.test(match[0].trim())) return;
    const parsed = parseCapturedRange(lo, hi);
    if (!parsed) return;
    const { before, after } = figureContext(text, match.index, match[0].trimEnd().length);
    // Company money with a currency marker of its own: "we raised ₹50 crore" is
    // a funding round, not pay (#8922).
    if (hasNonAnnualCadence(match)) {
      nonAnnual ??= { raw: rawOf(match) };
      return;
    }
    // "$100k+": a lower bound with no top. Kept apart so a floor above it is
    // read as "no top to compare", never as "top of band below floor".
    // "A$140,000": the country letters belong to the dollar sign, so an ISO code
    // written before them ("USD A$140,000") is still the code in front of it.
    const glued = currencyToken === '$' ? DOLLAR_PREFIX_RE.exec(before) : null;
    const beforeSymbol = glued ? before.slice(0, glued.index) : before;
    const currencyPrefix = new RegExp('\\b(' + ISO_CODES.join('|') + ')\\s*$', 'i').exec(beforeSymbol)?.[1] ?? '';
    const currencySuffix = new RegExp('^\\s*(' + ISO_CODES.join('|') + ')\\b', 'i').exec(after)?.[1] ?? '';
    // Explicit currency text wins over an ambiguous dollar symbol. Keep the
    // context local to this figure so a second salary cannot relabel it.
    const currencyText = currencyPrefix.toUpperCase() + ' ' + match[0] + ' ' + currencySuffix.toUpperCase();
    const dollarPrefix = glued && !currencyPrefix && !currencySuffix ? glued[1] : null;
    const currency = dollarPrefix
      ? DOLLAR_PREFIX_CURRENCY[dollarPrefix.toUpperCase()]
      : compensationCurrency(currencyText) ?? toCurrencyCode(currencyToken);
    const lowerBoundPrefix = beforeSymbol.replace(new RegExp('(?:' + CUR + ')\\s*$', 'i'), '').trimEnd();
    const open = isOpenLowerBound(lowerBoundPrefix, after, hi);
    annual.push({
      index: match.index,
      min: parsed.min,
      max: parsed.max,
      open,
      currency: currency || null,
      raw: rawOf(match) + (opensUpperBound(after) ? '+' : ''),
      nonSalary: isNonSalaryFigure(text, match.index, match[0].length),
    });
  };

  // "₹18-24 LPA" carries a currency symbol, so the generic reader also sees the
  // digits on their own ("₹18-24", i.e. eighteen rupees a year). The unit owns
  // those figures, so a generic match that overlaps a lakh/crore figure is the
  // same number read twice and is dropped.
  const overlapsIndian = (m) => lpa.some((indian) => m.index < indian.index + indian[0].trimEnd().length
    && indian.index < m.index + m[0].trim().length);

  for (const item of leadingItems) {
    if (!overlapsIndian(item.match)) consider(item.match, item.token, item.lo, item.hi);
  }
  for (const m of trailing) {
    if (!overlapsIndian(m)) consider(m, m[4], m[1], m[3]);
  }
  for (const m of lpa) {
    // A currency or a scale word on another line belongs to another figure:
    // "Compensation: 24" then "lakhs per month" is a cadence the per-figure
    // lookup never sees, and reading it as 2,400,000 a year compared a monthly
    // rate with an annual floor (#8922).
    if (/[\r\n]/.test(m[0].trim())) continue;
    // The company's money is excluded before the cadence is read: "Revenue: 1
    // crore per month" must add neither an annual figure nor a non-annual one
    // (#8922).
    const { before, after } = figureContext(text, m.index, m[0].trimEnd().length);
    // A scale word can count people or things instead of money: "we serve 50
    // lakh users" states no pay (#8922). A figure that names its own pay is not
    // a count, whatever noun follows it: "24 LPA Customer Success Manager" is the
    // role title after the figure, and "₹24 lakh client-facing role" carries its
    // mark (CodeRabbit on #8992).
    const statesOwnPay = INDIAN_CURRENCY_PREFIX_RE.test(m[0])
      || /^lpa$/i.test(String(m.hiUnit ?? m.loUnit))
      || statedIndianCurrency(before, after) !== null;
    if (COUNTED_NOUN_RE.test(after) && !statesOwnPay) continue;
    // LPA is per annum by definition, so "18-24 LPA, paid monthly" describes
    // the payroll and stays annual. A bare lakh or crore states a magnitude,
    // not a cadence: "₹6 lakh per month" is monthly pay, and reading it as
    // 600000 a year would compare it with an annual floor it never stated.
    const unit = m.hiUnit ?? m.loUnit;
    // The company's money is never the posting's rate: "Revenue: 1 crore per
    // month" is a flagged figure, not a monthly salary, so the cadence read
    // does not claim it (#8922).
    const flagged = isNonSalaryFigure(text, m.index, m[0].length);
    if (!flagged && !/^lpa$/i.test(String(unit)) && hasNonAnnualCadence(m)) {
      nonAnnual ??= { raw: rawOf(m) };
      continue;
    }
    const lo = Number(String(m.lo).replace(/,/g, '')) * lpaMultiplier(m.loUnit);
    const hi = (m.hi !== undefined ? Number(String(m.hi).replace(/,/g, '')) : Number(String(m.lo).replace(/,/g, ''))) * lpaMultiplier(m.hiUnit);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) continue;
    annual.push({
      index: m.index,
      min: Math.min(lo, hi),
      max: Math.max(lo, hi),
      open: isOpenLowerBound(before, after, m.hi),
      currency: statedIndianCurrency(before, after) ?? 'INR',
      raw: rawOf(m) + (opensUpperBound(after) ? '+' : ''),
      nonSalary: isNonSalaryFigure(text, m.index, m[0].length),
    });
  }

  annual.sort((a, b) => a.index - b.index);
  return {
    annual: annual.map(({ index, ...figure }) => figure),
    nonAnnual,
  };
}

/**
 * The user's walk-away number, from `compensation.minimum`.
 *
 * Absent is `null`. Present but unreadable ("TBD", "competitive", a negative
 * number) is returned with `value: null` and the raw text, so `scoreComp` can
 * say which it was: "no floor configured" and "the floor could not be read"
 * call for different fixes in config/profile.yml.
 *
 * @param {object|null} profile - Parsed config/profile.yml.
 * @returns {{value: number|null, currency: string|null, raw: string}|null}
 */
export function profileFloor(profile) {
  const comp = profile?.compensation;
  const raw = comp?.minimum;
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const rawText = String(raw).trim();
  const declared = comp?.currency ? String(comp.currency).trim().toUpperCase() : null;

  // "18 LPA": the LPA figure is read on its own by `parseAmount`, which strips
  // the unit and knows it means lakhs per annum, so a floor written as a band
  // ("18-24 LPA") takes its lower bound from the same parser as a posting
  // figure instead of a second one. Read apart from the rest of the string
  // because an LPA figure stays annual even when a note describes the payroll
  // ("18-24 LPA, paid monthly").
  // The currency can be written on both bounds ("₹18 - ₹24 LPA"), so it is
  // allowed in front of each figure: reading only the upper one turned the
  // floor into 2,400,000 and failed a band that clears it.
  const lpaFigure = new RegExp(`${LPA_CURRENCY}\\d[\\d.,]*(?:\\s*(?:[-–—]|to)\\s*${LPA_CURRENCY}\\d[\\d.,]*)?\\s*lpa\\b`, 'i').exec(rawText);
  const lpaParsed = lpaFigure ? parseAmount(lpaFigure[0]) : null;
  if (lpaParsed) return { value: lpaParsed.min, currency: declared ?? 'INR', raw: rawText };

  // "6 lakh per month" and "6lakh per month" state a magnitude on a monthly
  // cadence, so neither can be compared with an annual posting: report the
  // floor as one that could not be read, rather than letting the lakh reader
  // turn it into 600000 a year. The unit is written with and without a space,
  // so the check cannot require a word boundary in front of it. LPA is per
  // annum by definition, and a figure that says it is annual keeps its value
  // however its payroll is described ("6 lakh per annum (paid monthly)").
  const indianUnit = /(?<![A-Za-z])(?:lakhs?|lacs?|crores?|crs?)\b/i.test(rawText);
  if (indianUnit && compensationPeriod(rawText) !== 'annual' && (NON_ANNUAL_RE.test(rawText) || pcmAfterMoneyIndex(rawText) >= 0)) {
    return { value: null, currency: declared ?? 'INR', raw: rawText };
  }

  // "NT$240,000", "A$150,000": the country letters glued to the dollar sign name
  // the currency and are not part of the figure `parseAmount` reads.
  const glued = /(?<![A-Za-z])(A|AU|C|CA|NZ|S|SG|HK|MX|R|NT|US)\$/i.exec(rawText);
  const amountText = glued ? rawText.replace(glued[0], '$') : rawText;
  // 万/萬 goes to parseAmount with the figure (see parseWithWan above).
  const parsed = parseWithWan(amountText);
  const symbol = amountText.match(/[$€£¥₹]/)?.[0];
  const gluedCurrency = glued ? DOLLAR_PREFIX_CURRENCY[glued[1].toUpperCase()] : null;
  // A named currency ("C$100k", "EUR 90k", "90k €") outranks the bare-symbol guess.
  const named = compensationCurrency(rawText);
  // A lakh, crore or LPA floor states rupees by construction, so it keeps the
  // currency the text names even with no symbol and no declared currency.
  const indianCurrency = indianUnit || /\blpa\b/i.test(rawText) ? 'INR' : null;
  return { value: parsed ? parsed.min : null, currency: declared ?? gluedCurrency ?? (named || indianCurrency || toCurrencyCode(symbol)), raw: rawText };
}

/**
 * Score the posting's stated comp against the user's floor.
 *
 * Every path that cannot make a like-for-like comparison scores 4 (unknown):
 * no floor configured or none readable, no figure in the posting, only an
 * hourly/monthly figure, a different currency, or no figure large enough to be
 * an annual salary. There is no FX conversion here and there should not be: a
 * cross-currency comparison would be a guess wearing a number.
 *
 * Explicit bonuses, stipends and budgets are excluded before comparison.
 * Among the remaining comparable figures the LARGEST is the band; when it is
 * the top of a total-comp band, that top is what the tiers below compare.
 * Picking the largest can only err toward proceed. An
 * open-ended band ("$100k+") clears the floor when its start does and is
 * otherwise unknown: there is no top to call "below floor".
 *
 * @param {ReturnType<typeof extractJdComp>} comp
 * @param {ReturnType<typeof profileFloor>} floor
 * @returns {{score: number, evidence: string, unknown: boolean}}
 */
export function scoreComp(comp, floor) {
  if (!floor) {
    return { score: UNKNOWN_SCORE, evidence: 'config/profile.yml states no compensation.minimum', unknown: true };
  }
  if (floor.value === null) {
    return {
      score: UNKNOWN_SCORE,
      evidence: `compensation.minimum "${floor.raw}" in config/profile.yml is not a figure this gate can compare against`,
      unknown: true,
    };
  }
  const figures = comp?.annual ?? [];
  const annual = figures.filter((f) => !f.nonSalary);
  if (figures.length > 0 && annual.length === 0) {
    return { score: UNKNOWN_SCORE, evidence: `the posting states only bonuses or other non-salary figures ("${figures[0].raw}")`, unknown: true };
  }
  if (annual.length === 0) {
    if (comp?.nonAnnual) {
      return {
        score: UNKNOWN_SCORE,
        evidence: `the posting states a non-annual rate ("${comp.nonAnnual.raw}"), not comparable with an annual floor`,
        unknown: true,
      };
    }
    return { score: UNKNOWN_SCORE, evidence: 'the posting states no compensation', unknown: true };
  }

  const comparable = annual.filter((f) => f.currency && floor.currency && f.currency === floor.currency);
  if (comparable.length === 0) {
    return {
      score: UNKNOWN_SCORE,
      evidence: `posting comp "${annual[0].raw}" is not in the profile currency (${floor.currency ?? 'unset'})`,
      unknown: true,
    };
  }

  const plausible = comparable.filter((f) => f.max >= floor.value * PLAUSIBLE_FLOOR_FRACTION);
  if (plausible.length === 0) {
    return {
      score: UNKNOWN_SCORE,
      evidence: `no stated figure ("${comparable[0].raw}") is large enough to be an annual salary against the ${floor.value} ${floor.currency} floor`,
      unknown: true,
    };
  }

  const band = plausible.reduce((best, f) => (f.max > best.max ? f : best));
  // One closed regional band cannot close an alternative with no comparable
  // maximum. A known option that clears the floor remains positive evidence.
  if (!band.open && band.max < floor.value && (comp?.nonAnnual
    || annual.some((f) => f.currency !== floor.currency)
    || comparable.some((f) => f.open))) {
    return {
      score: UNKNOWN_SCORE,
      evidence: 'the posting includes an alternative with no comparable annual maximum',
      unknown: true,
    };
  }
  if (band.open) {
    if (band.min >= floor.value) {
      return { score: 5, evidence: `stated band ("${band.raw}") starts at or above the ${floor.value} ${floor.currency} floor`, unknown: false };
    }
    return {
      score: UNKNOWN_SCORE,
      evidence: `the posting states only a lower bound ("${band.raw}") below the ${floor.value} ${floor.currency} floor, with no top to compare`,
      unknown: true,
    };
  }
  if (band.max < floor.value) {
    return {
      score: 1,
      evidence: `top of the stated band ("${band.raw}") is below the ${floor.value} ${floor.currency} floor`,
      unknown: false,
    };
  }
  if (band.max < floor.value * 1.1) {
    return {
      score: 3,
      evidence: `top of the stated band ("${band.raw}") is within 10% of the ${floor.value} ${floor.currency} floor`,
      unknown: false,
    };
  }
  return {
    score: 5,
    evidence: `stated band ("${band.raw}") clears the ${floor.value} ${floor.currency} floor`,
    unknown: false,
  };
}

// ── Profile and brief reading ────────────────────────────────────────

/**
 * Read the target roles a profile declares.
 *
 * @param {object|null} profile
 * @returns {{primary: string[], archetypes: string[]}}
 */
export function profileTargets(profile) {
  const roles = profile?.target_roles;
  const primary = Array.isArray(roles?.primary)
    ? roles.primary.filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim())
    : [];
  const archetypes = Array.isArray(roles?.archetypes)
    ? roles.archetypes.map((a) => a?.name)
      .filter((name) => typeof name === 'string' && name.trim()).map((name) => name.trim())
    : [];
  return { primary, archetypes };
}

const PRIORITY_HEADING_RE = /^\s*#{1,6}\s*priority\s+override\s+list\b/i;

/**
 * Company names from the `## Priority Override List` section of `modes/_brief.md`.
 *
 * The same list `modes/triage.md` honours, read here so the two passes cannot
 * disagree about which companies are always surfaced. Bullets are
 * `- Company — reason`; only the part before the dash is the company. Template
 * placeholders (`- {Company name — reason}`) are skipped, so an unedited
 * `_brief.md` contributes nothing.
 *
 * @param {string} briefText
 * @returns {string[]}
 */
export function parsePriorityOverrides(briefText) {
  const lines = String(briefText ?? '').split('\n');
  const out = [];
  let inSection = false;
  for (const line of lines) {
    if (PRIORITY_HEADING_RE.test(line)) { inSection = true; continue; }
    if (inSection && /^\s*#{1,6}\s/.test(line)) break;
    if (!inSection) continue;
    // "-", "+", "•" accept optional whitespace ("-Acme" and "- Acme"), whereas
    // "*" requires whitespace so "*Note:...*" / "**Bold:**" prose is ignored.
    const bullet = /^\s*(?:[-+•]\s*|\*\s+|\d{1,3}[.)]\s+)(.+?)\s*$/.exec(line);
    if (!bullet) continue;
    // A placeholder the user never filled in.
    if (bullet[1].includes('{')) continue;
    // The reason follows a spaced dash, an em dash or a colon ("Acme: warm
    // intro"). A separator inside a Markdown link label ("[Acme: Labs](...)")
    // belongs to the company name, so unwrap a leading link before splitting.
    const trimmedBullet = bullet[1].trim();
    const mdLink = /^\[([^\]]+)\]\([^)]+\)(?:\s+[—–-]\s+|\s*—\s*|:\s+|$)/.exec(trimmedBullet);
    const rawName = mdLink
      ? mdLink[1]
      : trimmedBullet.split(/\s+[—–-]\s+|\s*—\s*|:\s+/)[0].trim();
    const company = rawName
      .replace(/^(\*\*|__|\*|_)(.+)\1$/, '$2')
      .trim();
    // A company name has at least one letter ("3M" yes, "42" or a rule "---" no).
    if (company && /\p{L}/u.test(company)) out.push(company);
  }
  return out;
}

/**
 * Drop trailing legal-form words ("inc", "gmbh", "ltd", "B.V.") from a company
 * name, folded for comparison. Works on the raw text so punctuation can tell a
 * dotted form ("B.V.", "P.L.C.", "B. V.") from plain letters ("Team A B" keeps
 * its "A B"), removes forms until none is left ("Acme Inc B.V." becomes
 * "acme"), and always keeps at least one word ("X B.V." stays "x").
 */
const AMBIGUOUS_STACKED_LEGAL_WORDS = new Set([
  'spa', 'as', 'sa', 'se', 'sl', 'nv', 'cv', 'ab', 'oy', 'ag', 'ug', 'company',
]);

function stripLegalForm(value) {
  const tokens = String(value ?? '').split(/[\s,()[\]{};]+/u).filter(Boolean);
  const letters = (t) => foldForCompare(t).replace(/ /g, '');
  const DOTTED = /^\p{L}(?:\.\p{L})+\.?$/u;
  let strippedAny = false;
  for (;;) {
    while (tokens.length >= 2 && /^[.;:]+$/.test(tokens[tokens.length - 1])) tokens.pop();
    const last = tokens[tokens.length - 1];
    if (!last) break;
    // Punctuation-joined legal suffix ("Acme-Inc", "Acme/Inc") even as a single token,
    // without splitting genuine one-token legal forms like "A/S".
    const sepMatch = /^(.+?)[-/]([^-/]+)$/.exec(last);
    if (sepMatch && /\p{L}|\p{N}/u.test(sepMatch[1]) && !LEGAL_FORM_WORDS.has(letters(last)) && LEGAL_FORM_WORDS.has(foldForCompare(sepMatch[2]))) {
      tokens[tokens.length - 1] = sepMatch[1];
      strippedAny = true;
      continue;
    }
    if (tokens.length < 2) break;
    // "B.V." / "P.L.C." / "A/S" as one token.
    if ((DOTTED.test(last) || /\//.test(last)) && LEGAL_FORM_WORDS.has(letters(last))) {
      tokens.pop();
      strippedAny = true;
      continue;
    }
    // "B. V." / "S. A." / "S. A. B. V." as separate one-letter dotted tokens:
    // pop the trailing legal-form suffix without breaking multi-letter initialisms
    // such as "U. S. A." (so either consume the whole dotted run or leave >=2 tokens).
    let start = tokens.length;
    while (start > 0 && /^\p{L}\.$/u.test(tokens[start - 1])) start--;
    let poppedDotted = false;
    for (let k = tokens.length - 2; k >= Math.max(1, start); k--) {
      if ((k === start || k - start >= 2) && LEGAL_FORM_WORDS.has(tokens.slice(k).map(letters).join(''))) {
        tokens.length = k;
        poppedDotted = true;
        strippedAny = true;
        break;
      }
    }
    if (poppedDotted) continue;
    // "Inc", "GmbH", "Ltd." as a plain word; skip ambiguous ordinary nouns
    // ("Spa", "As", "Company") once a terminal legal form was already stripped.
    const folded = foldForCompare(last);
    if (LEGAL_FORM_WORDS.has(folded) && !(strippedAny && AMBIGUOUS_STACKED_LEGAL_WORDS.has(folded))) {
      tokens.pop();
      strippedAny = true;
      continue;
    }
    break;
  }
  return foldForCompare(tokens.join(' '));
}

/**
 * Is this company on the priority override list?
 *
 * Case- and accent-insensitive, in any script. An entry also matches when it
 * appears as a whole phrase inside the supplied company ("Northwind Labs"
 * matches "Northwind Labs, Inc."), but never the reverse: a one-word
 * `--company` must not match a longer entry it merely prefixes.
 *
 * @param {string|null} company
 * @param {string[]} overrides
 * @returns {string|null} The matching entry, or null.
 */
export function matchPriorityOverride(company, overrides) {
  const folded = foldForCompare(company);
  if (!folded) return null;
  const padded = ` ${folded} `;
  // The same names without a trailing legal form: "Acme" on the list and
  // "Acme Inc" on the posting (or the reverse) are one employer.
  const bare = stripLegalForm(company);
  for (const entry of overrides ?? []) {
    const entryFolded = foldForCompare(entry);
    if (!entryFolded) continue;
    if (entryFolded === folded || padded.includes(` ${entryFolded} `)) return entry;
    // Once legal forms are stripped the names compare for equality only:
    // "Acme Labs" must not match an "Acme Inc" entry it merely contains.
    const entryBare = stripLegalForm(entry);
    if (entryBare === bare || entryBare === folded || bare === entryFolded) return entry;
  }
  return null;
}

/**
 * Read `pipeline.prescore.gate_threshold`, saying whether it is usable.
 *
 * A score can only ever be 0-5, so a configured gate outside that range is not
 * a strict setting but a broken one that silently repurposes the gate: 6 skips
 * every posting that has evidence against it however slight, and -1 proceeds
 * on everything while the flag reads as enabled. The whole string has to be a
 * number: `Number.parseFloat("4.5garbage")` would read 4.5 and turn a typo into
 * a different gate with no warning. `--threshold` rejects an unusable value
 * loudly (it is a per-run typo); a config value falls back to the default
 * instead, because failing a whole pipeline run over one profile key would be
 * worse, but the CLI says so.
 *
 * @param {object|null} profile
 * @returns {{raw: unknown, value: number|null, valid: boolean}} `value` is null
 *   when the key is absent (valid) or unusable (invalid).
 */
export function configuredThreshold(profile) {
  const raw = profile?.pipeline?.prescore?.gate_threshold;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return { raw: null, value: null, valid: true };
  }
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    return { raw, value: null, valid: false };
  }
  const text = String(raw).trim();
  const parsed = typeof raw === 'number'
    ? raw
    : (/^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 5) {
    return { raw, value: null, valid: false };
  }
  return { raw, value: parsed, valid: true };
}

/**
 * The gate threshold in force: `--threshold` > `pipeline.prescore.gate_threshold`
 * > DEFAULT_THRESHOLD.
 *
 * @param {object|null} profile
 * @param {number|null} [override]
 * @returns {number}
 */
export function resolveThreshold(profile, override = null) {
  if (typeof override === 'number' && configuredThreshold({ pipeline: { prescore: { gate_threshold: override } } }).valid) return override;
  return configuredThreshold(profile).value ?? DEFAULT_THRESHOLD;
}

// ── Assembly ─────────────────────────────────────────────────────────

/**
 * Run one signal, turning any exception into an unknown rather than a crash.
 *
 * Fail-open is the design, and it has to survive a bug too: a regex that throws
 * on one pathological posting must not take the whole pipeline run with it, and
 * must not silently score that posting toward a skip either.
 *
 * @param {string} name
 * @param {() => {score: number, evidence: string, unknown: boolean}} fn
 * @param {string[]} warnings - Collected, printed once by the CLI.
 * @returns {{score: number, evidence: string, unknown: boolean}}
 */
function safeSignal(name, fn, warnings) {
  try {
    return fn();
  } catch (err) {
    const detail = err?.message ?? String(err);
    warnings.push(`the ${name} signal could not be computed (${detail}), scored as unknown`);
    return { score: UNKNOWN_SCORE, evidence: `signal failed: ${detail}`, unknown: true, failed: true };
  }
}

/**
 * Score one posting.
 *
 * @param {object} input
 * @param {string} input.jdText - Raw JD text.
 * @param {string} [input.cvText] - cv.md contents.
 * @param {object|null} [input.profile] - Parsed config/profile.yml.
 * @param {string|null} [input.title] - `--title` override.
 * @param {string|null} [input.company] - `--company`, for the priority list;
 *   a `Company:` line in the JD is the fallback.
 * @param {string[]} [input.priorityCompanies] - From `modes/_brief.md`.
 * @param {number|null} [input.threshold] - `--threshold` override.
 * @param {string[]} [input.warnings] - Pre-seeded fail-open warnings.
 * @returns {object} See the header for the shape.
 */
export function prescore({
  jdText,
  cvText = '',
  profile = null,
  title = null,
  company = null,
  priorityCompanies = [],
  threshold = null,
  warnings = [],
}) {
  const notes = [...warnings];
  const jd = String(jdText ?? '');
  const knownCompany = (typeof company === 'string' && company.trim())
    ? company.trim()
    : preambleLabels(jd.split('\n')).company;

  // Title detection feeds two signals, so its own failure is handled here rather
  // than inside safeSignal: a null title makes both title and domain unknown,
  // which is the correct fail-open reading of "we could not tell what this
  // posting is for".
  let detected = null;
  let confidentTitle = false;
  let titleFailed = false;
  try {
    ({ title: detected, confident: confidentTitle } = detectTitleWithConfidence(jd, title, knownCompany));
  } catch (err) {
    titleFailed = true;
    notes.push(`the posting title could not be detected (${err?.message ?? err}), so title and domain scored as unknown`);
  }

  let hasTargets = false;
  const signals = {
    // profileTargets() is read INSIDE the guard, not hoisted above it: a profile
    // whose shape surprises us must degrade this one signal to unknown, not take
    // the whole run down.
    title: {
      ...safeSignal('title', () => {
        const targets = profileTargets(profile);
        hasTargets = targets.primary.length + targets.archetypes.length > 0;
        return scoreTitle(confidentTitle ? detected : null, targets);
      }, notes),
      weight: WEIGHTS.title,
    },
    requirements: { ...safeSignal('requirements', () => scoreRequirements(jdText, cvText), notes), weight: WEIGHTS.requirements },
    domain: { ...safeSignal('domain', () => scoreDomain(confidentTitle ? detected : null), notes), weight: WEIGHTS.domain },
    comp: {
      ...safeSignal('comp', () => scoreComp(extractJdComp(jdText), profileFloor(profile)), notes),
      weight: WEIGHTS.comp,
    },
  };

  let raw = 0;
  for (const signal of Object.values(signals)) raw += signal.weight * signal.score;
  const score = roundScore(raw);

  let gate = DEFAULT_THRESHOLD;
  try {
    gate = resolveThreshold(profile, threshold);
    if (threshold !== null && threshold !== undefined
      && (typeof threshold !== 'number' || !configuredThreshold({ pipeline: { prescore: { gate_threshold: threshold } } }).valid)) {
      notes.push('the threshold override is not a score between 0 and 5; using the configured or default threshold');
    }
  } catch (err) {
    notes.push(`the configured gate threshold could not be read (${err?.message ?? err}), using ${DEFAULT_THRESHOLD}`);
  }

  // Signals that actually argue against the posting: evidence, and below the
  // no-evidence-against baseline of 4.
  const negatives = SIGNAL_PRIORITY.filter((name) => !signals[name].unknown && signals[name].score < UNKNOWN_SCORE);

  // The dominant negative is the signal that cost the most weighted score, so a
  // skip line names the reason a human would have given. Ties break by
  // SIGNAL_PRIORITY, which is the iteration order here, and the comparison is
  // strictly `>` so the earlier signal keeps the slot.
  let dominantNegative = null;
  let worstLoss = 0;
  for (const name of negatives) {
    const loss = signals[name].weight * (5 - signals[name].score);
    if (loss > worstLoss) {
      worstLoss = loss;
      dominantNegative = { signal: name, reason: sanitizeField(signals[name].evidence) };
    }
  }

  // Verdict. The overrides below are rules on the VERDICT, not consequences of
  // the weights, so they hold at any threshold a user configures.
  const priorityHit = matchPriorityOverride(knownCompany, priorityCompanies);
  // The two inputs that define what "fit" MEANS here. Without a profile the gate
  // does not know which roles the user wants; without a CV it cannot tell which
  // requirements they already meet. Missing either is an operational failure, not
  // evidence against a posting, so the gate declines to filter at all rather than
  // filtering on the half it can still see.
  const missingInputs = [];
  if (!profile) missingInputs.push('config/profile.yml');
  // Targeting can live in modes/_profile.md instead. This gate has no parser
  // for that prose, so an empty YAML target list cannot authorize a skip.
  else if (!hasTargets) missingInputs.push('target_roles in config/profile.yml');
  if (!String(cvText ?? '').trim()) missingInputs.push('cv.md');

  let verdict;
  let override = null;
  let overrideReason = null;

  if (missingInputs.length > 0) {
    verdict = 'proceed';
    override = 'not-configured';
    overrideReason = `no usable ${missingInputs.join(' or ')}`;
  } else if (profile.pipeline?.prescore?.enabled !== true) {
    // Off by default, enforced here and not only in modes/pipeline.md: a gate
    // that filters when nobody opted in is the one outcome the flag exists to
    // rule out. The score and signals are still reported for inspection.
    verdict = 'proceed';
    override = 'disabled';
    overrideReason = 'gate disabled: pipeline.prescore.enabled is not true';
  } else if (priorityHit) {
    verdict = 'proceed';
    override = 'priority-list';
    overrideReason = `priority list: ${sanitizeField(priorityHit)}`;
  } else if (titleFailed || Object.values(signals).some((signal) => signal.failed)) {
    verdict = 'proceed';
    override = 'signal-failed';
    overrideReason = 'a signal could not be computed';
  } else if (score >= gate) {
    verdict = 'proceed';
  } else if (dominantNegative === null) {
    // Rule 1: a skip requires evidence. Every signal is unknown, so there is
    // nothing to skip on however low the arithmetic came out.
    verdict = 'proceed';
    override = 'no-evidence';
    overrideReason = 'no evidence against';
  } else if (negatives.length === 1 && negatives[0] === 'comp') {
    // Rule 2: comp cannot veto. It is the only signal arguing against this
    // posting, and posted comp is not reliable enough to end an evaluation.
    verdict = 'proceed';
    override = 'comp-only';
    overrideReason = 'comp cannot veto';
  } else {
    verdict = 'skip';
  }

  return {
    score,
    threshold: gate,
    verdict,
    title: detected,
    company: knownCompany,
    signals,
    dominantNegative,
    override,
    overrideReason,
    warnings: notes,
    discardLogged: false,
  };
}

/**
 * The one-line `--summary` rendering.
 *
 * `prescore {score}/5 {verdict}[ ({override reason})][: {signal}: {reason}]`.
 * No em-dashes anywhere, so the line survives copying into a TSV note or a
 * pipeline row without a second sanitizing pass.
 *
 * @param {ReturnType<typeof prescore>} result
 * @returns {string}
 */
export function summaryLine(result) {
  let line = `prescore ${result.score.toFixed(1)}/5 ${result.verdict}`;
  if (result.overrideReason) line += ` (${result.overrideReason})`;
  if (result.dominantNegative) {
    line += `: ${result.dominantNegative.signal}: ${result.dominantNegative.reason}`;
  }
  return sanitizeField(line);
}

/**
 * The reason written into the discard log and quoted by `modes/pipeline.md`.
 *
 * Self-describing on purpose: `data/discard.log` is shared with the LLM
 * pre-screen gate, and a reader (or `discard-analytics.mjs`) has to be able to
 * tell which pass dropped a posting. Every pre-score row starts `pre-score`.
 *
 * @param {ReturnType<typeof prescore>} result
 * @returns {string}
 */
export function discardReason(result) {
  const head = `pre-score ${result.score.toFixed(1)}/5`;
  if (!result.dominantNegative) return `${head}: below threshold ${result.threshold}`;
  return sanitizeField(`${head}: ${result.dominantNegative.signal}: ${result.dominantNegative.reason}`);
}

/**
 * One discard-log row: `{ISO8601}\t{url}\t{reason}`.
 *
 * Three fields, matching the interactive format in `modes/pipeline.md` and what
 * `discard-analytics.mjs` parses. The four-field variant belongs to
 * `batch/logs/discard.log`, which this script does not write. A URL is required
 * by the parser, so an unknown one is the sentinel `-`.
 *
 * Every field is sanitized: the URL and the reason both carry text that came out
 * of an untrusted posting, and one tab in a scraped title would silently turn a
 * three-field row into a four-field one, which the parser reads as a BATCH row
 * and whose fields it then assigns to the wrong columns.
 *
 * @param {string} timestamp - ISO 8601.
 * @param {string|null} url
 * @param {string} reason
 * @returns {string} The row, newline included.
 */
export function discardLogLine(timestamp, url, reason) {
  const safeUrl = String(url ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  return `${sanitizeField(timestamp)}\t${safeUrl || '-'}\t${sanitizeField(reason)}\n`;
}

// ── CLI ──────────────────────────────────────────────────────────────

const KNOWN_FLAGS = ['--url', '--title', '--company', '--threshold', '--summary', '--log', '--help', '-h'];
const VALUE_FLAGS = ['--url', '--title', '--company', '--threshold'];

const USAGE = `Usage:
  node prescore.mjs <jd-file|-> [options]

Options:
  --url <u>          Posting URL, recorded in the discard log; default: a "URL:" line in the JD
  --title <t>        Role title; default: a "Title:" line in the JD, then the JD's headings
  --company <c>      Company name, for the modes/_brief.md priority list; default: a "Company:" line in the JD
  --threshold <n>    Gate threshold (default ${DEFAULT_THRESHOLD}, or pipeline.prescore.gate_threshold)
  --summary          One human-readable line instead of JSON
  --log              On a skip verdict, append one row to data/discard.log
  --help, -h         This message

config/profile.yml, cv.md and modes/_brief.md are read from the data root
(CAREER_OPS_ROOT, the .career-ops-data marker, or the repository).

Exit codes: 0 both verdicts and every fail-open path, 1 usage error,
2 the JD could not be read, 3 the skip could not be logged.
A non-zero exit means PROCEED: never mark a posting skipped without its audit line.`;

/**
 * The positional JD operand, ignoring flags and their space-separated values.
 *
 * Written out rather than reusing `args.find(a => !a.startsWith('-'))` because
 * `-` IS the operand for stdin, and because `--title Senior Engineer` would
 * otherwise donate "Senior" as the file name.
 *
 * @param {string[]} args
 * @returns {{operand: string|null, flagArgs: string[]}}
 */
export function splitOperand(args) {
  let operand = null;
  const flagArgs = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (VALUE_FLAGS.includes(arg)) {
      flagArgs.push(arg);
      if (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) flagArgs.push(args[++i]);
      continue;
    }
    // A bare `-` is the stdin operand, not a flag. Every OTHER leading-dash
    // token is a flag, including `-h`: treating "starts with a single dash" as
    // "positional" would make `prescore.mjs -h` try to read a file named "-h".
    if (arg === '-' && operand === null) {
      operand = arg;
      continue;
    }
    if (arg.startsWith('-')) {
      flagArgs.push(arg);
      continue;
    }
    if (operand === null) operand = arg;
    else flagArgs.push(arg);
  }
  return { operand, flagArgs };
}

/**
 * Parse `--threshold`. A supplied-but-unusable value is a loud usage error, not
 * a silent fall back to the default: the caller asked for a specific gate.
 *
 * @param {string|undefined} raw
 * @returns {number|null}
 */
function parseThresholdFlag(raw) {
  if (raw === undefined) return null;
  const text = String(raw).trim();
  const value = /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
  if (!(value >= 0 && value <= 5)) {
    console.error(`Error: --threshold expects a number between 0 and 5, got "${raw}"`);
    process.exit(1);
  }
  return value;
}

/**
 * Read a YAML file. Absent is silent; malformed is a fail-open warning.
 *
 * @param {string} path
 * @param {string} label - How the file is named in the warning.
 * @returns {{value: object|null, warning: string|null}}
 */
function readYaml(path, label) {
  if (!existsSync(path)) return { value: null, warning: null };
  try {
    const loaded = loadYaml(readFileSync(path, 'utf-8'));
    // YAML that parses to a LIST (`[]`, or a file that is one long bullet list)
    // satisfies `typeof === 'object'`; without the Array check the caller would
    // treat it as a configured profile and let title/domain/requirements
    // evidence produce a skip against a profile shape that names nothing.
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
      return { value: loaded, warning: null };
    }
    return { value: null, warning: `${label} did not parse to a mapping, so its signals scored as unknown` };
  } catch (err) {
    return { value: null, warning: `${label} could not be read (${err?.message ?? err}), so its signals scored as unknown` };
  }
}

/**
 * Read a text file, returning '' when absent or unreadable.
 *
 * @param {string} path
 * @param {string} label - How the file is named in the warning.
 * @returns {{value: string, warning: string|null}}
 */
function readTextOrEmpty(path, label) {
  if (!existsSync(path)) return { value: '', warning: null };
  try {
    return { value: readFileSync(path, 'utf-8'), warning: null };
  } catch (err) {
    return { value: '', warning: `${label} could not be read (${err?.message ?? err}), so its signals scored as unknown` };
  }
}

function main() {
  const args = process.argv.slice(2);
  const { operand, flagArgs } = splitOperand(args);
  validateFlags(flagArgs, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });

  if (!operand) {
    console.error(USAGE);
    process.exit(1);
  }

  let jdText;
  try {
    jdText = operand === '-' ? readFileSync(0, 'utf-8') : readFileSync(operand, 'utf-8');
  } catch (err) {
    console.error(`Error: cannot read JD input "${operand}": ${err.message}`);
    process.exit(2);
  }

  const dataRoot = getCareerOpsRoot();
  const warnings = [];
  const profileRead = readYaml(getProfilePath(), 'config/profile.yml');
  if (profileRead.warning) warnings.push(profileRead.warning);
  const cvRead = readTextOrEmpty(join(dataRoot, 'cv.md'), 'cv.md');
  if (cvRead.warning) warnings.push(cvRead.warning);
  const briefRead = readTextOrEmpty(join(dataRoot, 'modes/_brief.md'), 'modes/_brief.md');
  if (briefRead.warning) warnings.push(briefRead.warning);

  const profile = profileRead.value;
  const configured = configuredThreshold(profile);
  if (!configured.valid) {
    const rawLabel = typeof configured.raw === 'object'
      ? (Array.isArray(configured.raw) ? '[sequence]' : '[mapping]')
      : String(configured.raw);
    warnings.push(
      `pipeline.prescore.gate_threshold is "${rawLabel}", which is not a score between 0 and 5; using the default ${DEFAULT_THRESHOLD}`,
    );
  }

  const result = prescore({
    jdText,
    cvText: cvRead.value,
    profile,
    title: flagValue(args, '--title') ?? null,
    company: flagValue(args, '--company') ?? null,
    priorityCompanies: parsePriorityOverrides(briefRead.value),
    threshold: parseThresholdFlag(flagValue(args, '--threshold')),
    warnings,
  });

  // One warning line, whatever went wrong. Several separate lines would make a
  // batch log unreadable and invite a caller to grep for the wrong one.
  // sanitizeField, because a parser's own message is often multi-line (js-yaml
  // prints the offending snippet with a caret).
  if (result.warnings.length > 0) {
    const outcome = result.verdict === 'proceed' ? 'Proceeding.' : 'Continuing with the resolved threshold.';
    console.error(sanitizeField(`Warning: ${result.warnings.join('; ')}. ${outcome}`));
  }

  let logFailure = null;
  // A priority-list proceed is never logged: it was not filtered, so there is
  // nothing to audit.
  if (hasFlag(args, '--log') && result.verdict === 'skip') {
    const logPath = join(dataRoot, 'data', 'discard.log');
    try {
      mkdirSync(dirname(logPath), { recursive: true });
      appendFileSync(
        logPath,
        discardLogLine(new Date().toISOString(), flagValue(args, '--url') ?? preambleLabels(jdText.split('\n')).url, discardReason(result)),
        'utf-8',
      );
      result.discardLogged = true;
    } catch (err) {
      logFailure = err?.message ?? String(err);
      result.verdict = 'proceed';
      result.override = 'log-failed';
      result.overrideReason = 'skip not auditable: data/discard.log could not be written';
    }
  }

  if (hasFlag(args, '--summary')) console.log(summaryLine(result));
  else console.log(JSON.stringify(result, null, 2));

  if (logFailure !== null) {
    // Exit 3, and the caller must PROCEED. A skip that cannot be written to the
    // audit log is not an auditable skip, and silently dropping the posting is
    // exactly the black box the discard log exists to prevent.
    console.error(`Error: the skip could not be logged to data/discard.log (${logFailure}). Treat this posting as PROCEED.`);
    process.exit(3);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
