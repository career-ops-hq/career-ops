#!/usr/bin/env node
/**
 * invite-match.mjs — Interview-Invite / Rejection → Tracker Matcher for career-ops
 *
 * Recruiter calendar/ATS invite emails frequently name only the company
 * (generic subject lines like "Schedule Your Phone Screen") with no job
 * title or req number. Finding which `data/applications.md` row an invite
 * belongs to otherwise means a manual grep every time. Rejection emails —
 * the single most common ATS-generated email — have the exact same problem,
 * and are the more frequent case in practice (#2098).
 *
 * This script extracts a company name (and, if present, a date, a
 * req/job-ID-looking token, and a call platform/medium) from pasted invite
 * text, fuzzy-matches it against the tracker's Company column, and ranks
 * candidates when the same company has multiple applications — which is
 * common. A silent wrong guess is worse than showing a short ranked list,
 * so ambiguous input always returns all plausible candidates rather than
 * picking one. The text is also classified as `invite` / `rejection` /
 * `unknown` (see classifyEmail) — informational only, never a gate on
 * matching.
 *
 * Despite the filename, this now recognizes more than interview invites
 * (#2098). Kept as-is rather than renamed: a rename would break any doc or
 * script that already references `invite-match.mjs` (e.g. #1495's own
 * history) — left as a maintainer call, not blocking.
 *
 * Also reports interview rules found in the invite (`constraints`, #5732):
 * read-only tags like [constraint:no-ai]; --apply never writes them.
 *
 * An invite in which the employer also says no to a call ("we cannot set up a
 * phone screen with you") stays an invite, because an interview may still stand,
 * but `refusedCall` holds that sentence as a warning. --apply then needs --id,
 * and no clarification draft is made, also when the email offers another time or
 * a link: a person decides.
 *
 * Run: node invite-match.mjs < invite.txt          (JSON to stdout)
 *      node invite-match.mjs --file invite.txt
 *      echo "..." | node invite-match.mjs --summary
 *      node invite-match.mjs --apply [--id N]      (advances a matched application to Interview or Rejected)
 *      node invite-match.mjs --no-clarification-draft   (omit the pre-interview clarification draft)
 *      node invite-match.mjs --self-test
 *
 * Issue #1495, #2098 — github.com/career-ops-hq/career-ops
 */

import { readFileSync, existsSync } from 'fs';
import { join, dirname, resolve, relative, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { resolveColumns, parseTrackerRow, extractReqNumber, trackerRowIdentity, plainTypography } from './tracker-parse.mjs';
import { getCareerOpsRoot, resolveTrackerPath } from './path-resolver.mjs';
import { validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { LEGAL_SUFFIXES, GENERIC_DESCRIPTORS, CJK_LEGAL_FORMS, foldCompanyText, foldLatin1Accents, stripNationalAssociation, loadCanonicalStates, resolveCanonicalStateId, foldStatusInput, stripStatusDecoration } from './tracker-utils.mjs';
import { findRefusedCall, inviteEvidence, outsideSpans, refusedInviteSpans } from './lib/invite-evidence.mjs';
import { parseDate } from './lib/parse-date.mjs';

const CAREER_OPS = getCareerOpsRoot();
// Sibling scripts live next to this file in the *code* checkout, which is a
// different directory from CAREER_OPS whenever the data root is external
// (CAREER_OPS_ROOT / a .career-ops-data marker). Resolving them off the data
// root made --apply die with `Cannot find module <data-root>/set-status.mjs`.
// Same split, and the same constant name, as merge-tracker.mjs (#3761).
const CAREER_OPS_CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const APPS_FILE = resolveTrackerPath(CAREER_OPS);

// --- CLI args ---
const args = process.argv.slice(2);

// #2854: --help was never checked and an unrecognized/mistyped flag (e.g.
// `--sumary`) silently fell through instead of failing fast — same shape as
// scan-ats-full.mjs (#1633/#1635), reply-watch.mjs (#2743/#2745) and
// dedup-tracker.mjs (#2744/#2746), shared via lib/cli-flags.mjs's
// validateFlags() (#2775). Order matters: the unrecognized-flag check runs
// BEFORE the --help check, so `--help --bogus` still errors instead of
// printing usage and exiting 0.
const KNOWN_FLAGS = ['--summary', '--self-test', '--file', '--apply', '--id', '--no-clarification-draft', '--help', '-h'];
const USAGE = `Usage:
  node invite-match.mjs < invite.txt          # JSON to stdout
  node invite-match.mjs --file invite.txt     # read invite text from a file
  node invite-match.mjs --summary             # human-readable summary instead of JSON
  node invite-match.mjs --apply [--id N]      # advances a matched application to Interview or Rejected
  node invite-match.mjs --no-clarification-draft  # invites only: omit the pre-interview clarification email draft
  node invite-match.mjs --self-test           # run the built-in self-test suite
  node invite-match.mjs --help                # print this usage block and exit
  node invite-match.mjs -h                    # same as --help`;

// Only when invoked as a CLI, not when another script (scan.mjs,
// detect-reposts.mjs) imports a helper like normalizeCompanyName — otherwise
// invite-match's flag vocabulary would be validated against the IMPORTING
// script's own process.argv and reject its perfectly valid flags (e.g.
// detect-reposts.mjs --window). Same condition as the "Run" guard at the
// bottom of this file.
//
// --file/--id are NOT listed as valueFlags: both are read below via the
// existing hand-rolled `args.indexOf(...)` lookups (untouched — including
// their deliberate "a following recognized flag counts as a missing value"
// guard), which only understand the space-separated `--flag value` form.
// Declaring them as valueFlags would make validateFlags silently accept
// `--file=x`/`--id=5` as known, but that form would then fall straight
// through the untouched indexOf lookups below and be dropped — the same
// silent-ignore failure mode this issue exists to close, just moved to a
// different spelling. Leaving them out means that form is rejected loudly
// as an unrecognized flag instead.
// These are read only when this file is the process entry point. They used to
// be assigned (and process.exit) at import time. check-liveness.mjs imports
// scan.mjs, which imports normalizeCompanyName from here, so
// `node check-liveness.mjs --file` died with "invite-match: --file requires a
// path argument" before check-liveness looked at its own argv.
let summaryMode = false;
let selfTestMode = false;
let noClarificationDraft = false;
let filePathArg = null;
let applyMode = false;
let idArg = null;

if (isMainModule(import.meta.url)) {
  validateFlags(args, KNOWN_FLAGS, USAGE);

  summaryMode = args.includes('--summary');
  selfTestMode = args.includes('--self-test');
  noClarificationDraft = args.includes('--no-clarification-draft');
  const fileIdx = args.indexOf('--file');
  // Treat a following recognized flag (e.g. `--file --summary`) the same as a
  // missing value — otherwise it's silently accepted as the path and produces
  // a confusing "file not found: --summary" instead of the clearer error below.
  if (fileIdx !== -1 && (args[fileIdx + 1] === undefined || args[fileIdx + 1].startsWith('--'))) {
    console.error('invite-match: --file requires a path argument');
    process.exit(1);
  }
  filePathArg = fileIdx !== -1 ? args[fileIdx + 1] : null;

  // Both transitions use the same matching and write path.
  applyMode = args.includes('--apply');
  const idIdx = args.indexOf('--id');
  if (idIdx !== -1 && (args[idIdx + 1] === undefined || args[idIdx + 1].startsWith('--'))) {
    console.error('invite-match: --id requires a tracker # argument');
    process.exit(1);
  }
  const idArgRaw = idIdx !== -1 ? args[idIdx + 1] : null;
  if (idArgRaw !== null && !/^\d+$/.test(idArgRaw)) {
    console.error('invite-match: --id must be a tracker # (integer)');
    process.exit(1);
  }
  idArg = idArgRaw !== null ? parseInt(idArgRaw, 10) : null;
}

// Statuses ranked above others when disambiguating same-company candidates —
// an active application is a far more likely invite match than one already
// rejected or discarded, even if the rejected row is textually a closer date.
const STATUS_PRIORITY = {
  interview: 0,
  responded: 1,
  applied: 2,
  evaluated: 3,
  offer: 4,
  rejected: 5,
  discarded: 6,
  skip: 7,
};

let canonicalStates;

function normalizeStatusKey(status) {
  canonicalStates ??= loadCanonicalStates(join(CAREER_OPS_CODE_ROOT, 'templates', 'states.yml'));
  return resolveCanonicalStateId(status, canonicalStates)
    ?? foldStatusInput(stripStatusDecoration(status));
}

// Legal-entity suffixes and generic business descriptors live in
// tracker-utils.mjs next to companiesMatchIgnoringCorporateForm(), which shares
// the vocabulary. Re-exported here so `import { LEGAL_SUFFIXES } from
// './invite-match.mjs'` keeps working for existing callers while there is a
// single definition. normalizeCompanyName() below chain-strips LEGAL_SUFFIXES.
export { LEGAL_SUFFIXES, GENERIC_DESCRIPTORS, CJK_LEGAL_FORMS };

/**
 * Normalize a company name for matching: lowercase, strip punctuation and
 * parentheticals, collapse whitespace, chain-strip trailing legal-entity
 * suffixes (so "Acme Technologies Inc." reduces to "acme technologies"),
 * then strip at most one trailing generic descriptor word. Deliberately
 * stricter than dedup-tracker.mjs's normalizeCompany (which only lowercases
 * and strips punctuation): invite emails quote company names more loosely
 * than tracker rows quote each other, so matching across the two sources
 * needs the extra suffix-stripping that same-source dedup does not.
 *
 * Generic descriptors are deliberately stripped only once (not chained) and
 * only after legal suffixes, so two distinct companies that happen to both
 * end in a generic word (e.g. "Data Solutions" vs "Data Corp") don't
 * collapse to the same "data" key — see issue discussion on PR #1497.
 *
 * @param {string} name
 * @returns {string}
 */
const CJK_PAREN_FORMS = [
  ['(株)', '株式会社'],
  ['(有)', '有限会社'],
  ['(同)', '合同会社'],
  ['(資)', '合資会社'],
  ['(名)', '合名会社'],
];

/**
 * Strip CJK legal-entity forms only from the leading/trailing edges of an
 * already normalized key, recording any stripped forms in `collected`.
 */
export function stripCjkEdgeForms(rawKey, collected = null) {
  let key = String(rawKey ?? '').trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const form of CJK_LEGAL_FORMS) {
      const prefixRe = new RegExp(`^${form}\\s*`);
      const suffixRe = new RegExp(`\\s*${form}$`);
      if (prefixRe.test(key)) {
        if (collected) collected.push(form);
        key = key.replace(prefixRe, '').trim();
        changed = true;
      }
      if (suffixRe.test(key)) {
        if (collected) collected.push(form);
        key = key.replace(suffixRe, '').trim();
        changed = true;
      }
    }
  }
  return key;
}

// Each dotted initialism as written ("s.a.", "n.a.s.a.", "g.m.b.h."), its
// letters joined. The dots say which letters belong together, and the key
// loses them: by the strip loop every dot is a space.
const DOTTED_GROUP_RE = /(?<![\p{L}\p{N}])(?:\p{L}\.)+\p{L}?(?![\p{L}\p{N}])/gu;

function dottedGroups(text) {
  return [...text.matchAll(DOTTED_GROUP_RE)].map((match) => match[0].replace(/\./g, ''));
}

// The key without a dotted legal form at its end, or the key itself. A dotted
// form reaches the strip loop as single letters ("acme s a"). It is stripped
// only as whole groups from the end, the longest first: "Plan B S.A." keeps its
// undotted "b", "Acme S.A.S." strips "sas" rather than "as", and "Acme
// N.A.S.A." keeps every letter, since "nasa" spells no form and "S.A." is only
// part of its group. A name made only of initials ("S.A.S.", "G.m.b.H.") is a
// name, not a form, and stays.
function stripDottedForm(key, groups) {
  const tokens = key.split(' ');
  if (tokens.every((token) => [...token].length === 1)) return key;
  let run = 0;
  while (run < tokens.length && [...tokens[tokens.length - 1 - run]].length === 1) run++;
  const letters = tokens.slice(tokens.length - run).join('');
  const tails = [];
  let tail = '';
  for (let i = groups.length - 1; i >= 0; i--) {
    tail = groups[i] + tail;
    if (!letters.endsWith(tail)) break;
    tails.push(tail);
  }
  for (const form of tails.reverse()) {
    if ([...form].length >= 2 && LEGAL_SUFFIXES.includes(form)) return tokens.slice(0, -[...form].length).join(' ');
  }
  return key;
}

function stripEdgeFormsAndCollect(name) {
  const folded = foldCompanyText(name);
  const articleFolded = /^the(?:\s+|[^\p{L}\p{N}\p{Ps}]+)(?=\S)/iu.test(foldLatin1Accents(name));
  // Folding "The" off "The (US)" leaves only a parenthetical, which the strip
  // below empties; keep the original so a bare "The" keeps a non-empty key.
  const pre = (folded.replace(/\([^)]*\)/g, '').trim() ? folded : String(name ?? ''))
    // NFKC before folding so full-width and half-width spellings of the same
    // name compare equal, matching the shared normalizeTextKey() contract.
    .normalize('NFKC')
    .toLowerCase()
    .trim();

  const cjkForms = [];
  // Capture edge parenthesized CJK legal abbreviations (e.g. "ABC（株）" / "（株）ABC")
  // before removing parentheticals so 株式会社 stays distinguishable from bare names
  // without misclassifying interior parentheticals inside a name.
  for (const [abbr, full] of CJK_PAREN_FORMS) {
    if (pre.startsWith(abbr) || pre.endsWith(abbr)) cjkForms.push(full);
  }

  const unparenthesized = stripNationalAssociation(pre.replace(/\([^)]*\)/g, ' '));
  const groups = dottedGroups(unparenthesized);
  let key = unparenthesized
    .replace(/&/g, ' and ')
    // Letters and digits of ANY script, not just [a-z0-9]: the Latin-only
    // class DELETED every non-Latin name, so アクメ株式会社 and Яндекс both
    // produced '' — and matchInvite() bails on an empty key, so pasting an
    // invite from any company in the ja/ko/zh/zh-TW/ru/ua/ar/hi markets that
    // modes/ ships returned ZERO candidates even when the row was right
    // there. Combining marks are kept for the same reason normalizeTextKey
    // keeps them: Indic matras have no precomposed form (#2517).
    .replace(/[^\p{L}\p{M}\p{N} ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Legal forms strip from the two ENDS of the key, never from the middle:
  // "Foo 株式会社 Bar" names a company that has the form inside it, and dropping
  // it made that key equal to "Foo Bar". A CJK form glues to the name without a
  // space ("アクメ株式会社"), so it is anchored at ^ or $ with optional spaces
  // rather than matched as a trailing token. CJK forms and Latin suffixes share
  // one loop, so a mixed name ("Acme 株式会社 Inc", "株式会社ABC Co") strips
  // whichever end form is exposed next until none is left.
  let changed = true;
  let dottedStripped = false;
  while (changed) {
    changed = false;
    const afterCjk = stripCjkEdgeForms(key, cjkForms);
    const cjkStripped = afterCjk !== key;
    if (cjkStripped) {
      key = afterCjk;
      changed = true;
    }
    for (const suffix of LEGAL_SUFFIXES) {
      const re = new RegExp(`\\s${suffix}$`);
      if (re.test(key)) {
        key = key.replace(re, '').trim();
        changed = true;
      }
    }
    // The dotted spelling of a form, once per name. companiesMatchIgnoringCorporateForm()
    // joins the whole dotted tail into one word through collapseInitialisms(),
    // so "Acme S.A. S.A." ("sasa") is no form there, and it is not stripped
    // down to "acme" here either.
    const undotted = dottedStripped ? key : stripDottedForm(key, groups);
    if (undotted !== key) {
      key = undotted;
      dottedStripped = true;
      changed = true;
    }
    // A legal form can expose "N.A." (already punctuation-folded to "n a").
    const afterNa = key.replace(/(?<=\b(?:bank|trust))\s+(?:n a|na)$/, '');
    if (afterNa !== key) {
      key = afterNa;
      changed = true;
    }
    // A CJK edge form can expose a leading "The".
    const afterThe = cjkStripped || !articleFolded ? key.replace(/^the\s+(?=\S)/, '') : key;
    if (afterThe !== key) {
      key = afterThe;
      changed = true;
    }
  }

  // Legal-form removal left a name that was only "The" plus a form: keep
  // the bare article, as before folding existed, so the key is not empty.
  if (articleFolded && (!key || LEGAL_SUFFIXES.includes(key))) key = 'the';

  for (const word of GENERIC_DESCRIPTORS) {
    const re = new RegExp(`\\s${word}$`);
    if (re.test(key)) {
      key = stripCjkEdgeForms(key.replace(re, '').trim(), cjkForms)
        .replace(/(?<=\b(?:bank|trust))\s+(?:n a|na)$/, '');
      break;
    }
  }

  return {
    key,
    cjkFormKey: cjkForms.length ? [...new Set(cjkForms)].sort().join('|') : null,
  };
}

export function normalizeCompanyName(name) {
  return stripEdgeFormsAndCollect(name).key;
}

/**
 * Canonical key of explicit CJK edge legal forms on `name` (e.g. '株式会社',
 * '合同会社'), or null when none are present. Used so 株式会社 and 合同会社
 * are never merged as the same legal entity while bare names still match either.
 */
export function extractCjkLegalForms(name) {
  return stripEdgeFormsAndCollect(name).cjkFormKey;
}

export function hasConflictingCjkLegalForm(nameA, nameB) {
  const formA = extractCjkLegalForms(nameA);
  const formB = extractCjkLegalForms(nameB);
  return Boolean(formA && formB && formA !== formB);
}

/**
 * Token-overlap similarity between two normalized company-name strings.
 * Returns 1 for an exact match, otherwise the fraction of the shorter name's
 * tokens found in the longer name (order-independent), and 0 when there is
 * no overlap at all. Deliberately simple — this is a "does this look like
 * the same company" check, not a general string-distance metric.
 *
 * @param {string} a - Already-normalized name.
 * @param {string} b - Already-normalized name.
 * @returns {number} 0..1
 */
export function companySimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;

  const tokensA = a.split(' ').filter(Boolean);
  const tokensB = b.split(' ').filter(Boolean);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const [shorter, longer] = tokensA.length <= tokensB.length ? [tokensA, tokensB] : [tokensB, tokensA];
  const longerSet = new Set(longer);
  const overlap = shorter.filter(t => longerSet.has(t)).length;
  if (overlap === 0) return 0;

  // Dice coefficient (2 * overlap / total tokens), not overlap/shorter-length:
  // a full-containment match ("acme" inside "acme corp") still scores below
  // an exact match, so when the tracker has both an exact-name row and a
  // longer-name row for the same company, the exact match ranks first.
  return (2 * overlap) / (tokensA.length + tokensB.length);
}

// --- Extract signals from invite text ---

// Prefer explicit company lines, then common interview and application phrases.
//
// The name class is Unicode, not `[A-Z][\w…]`: `\w` is ASCII-only in JS, so a
// lazy `[\w…]{1,60}?` cannot cross the `é` in Nestlé and the terminator it is
// looking for never arrives — the whole pattern fails and the invite yields no
// company at all. `[A-Z]` refused a non-Latin first letter for the same reason,
// so Яндекс and 株式会社 never even started matching. `\p{Lo}` covers
// scripts with no case distinction; the body class is the one
// normalizeCompanyName() already uses (#2517), plus the punctuation company
// names carry, plus `_`: `\w` included it, and dropping it reproduces the
// exact same failure mode this fix is for (a lazy class with no reachable
// terminator fails the whole pattern, not just the one character) for any
// ASCII company name that happens to contain an underscore. The first
// pattern captures `(.+)` and was never script-bound.
const APPLICATION_COMPANY = /([\p{Lu}\p{Lo}][\p{L}\p{M}\p{N}_.,&' -]{1,60}?)(?:\.(?=\s|$)|[!?;:\r\n]|,(?=[ \t]+(?:we|unfortunately|however|(?:and|but)[ \t]+(?:we|you|they|i|it|this|that|the|our|unfortunately|however))\b)|$)/u;
// The company after the usual application wording: "applying to Acme", "your
// interest in joining Acme", "the Data Engineer role at Acme". Case counts here,
// unlike in the patterns below: a name opens with a capital, so "the role at this
// time" names no company. It ends where the sentence goes on ("Acme and the ...",
// "Acme on January 5") or at the possessive of a role ("Acme's Data Engineer role").
// "For" ends it only ahead of a lowercase word or a job title: "Business for Social
// Responsibility" is one name.
const NAMED_COMPANY = String.raw`([\p{Lu}\p{Lo}][\p{L}\p{M}\p{N}_.,&'’ -]{1,60}?)(?:\.(?=\s|$)|[!?;:()\r\n]|,?[ \t]+(?:(?:and|but)[ \t]+(?:the|a|an|your|our|we|you|they|it|will|have|has|are|is|would)|on|for(?=[ \t]+(?:\p{Ll}|[^\r\n.!?]{0,60}?\b(?:[Rr]ole|[Pp]osition|[Oo]pening|[Ee]ngineer|[Dd]eveloper|[Mm]anager|[Aa]nalyst|[Ss]cientist|[Dd]esigner|[Cc]onsultant)\b))|has|have|is|was|will|[Ww]e|[Uu]nfortunately|[Hh]owever|this|next|via|after)\b|['’]s[ \t]+[^\r\n.!?]{0,80}?\b(?:role|position|opening|opportunity|team|job)\b|$)`;
const APPLICATION_WORDS = String.raw`(?:[Ii]nterest[ \t]+in|[Aa]ppl(?:y|ying|ied|ication)[ \t]+(?:to|for)|[Ii]nterview(?:ing)?[ \t]+for)`;
const APPLICATION_COMPANY_PATTERNS = [
  new RegExp(String.raw`\b${APPLICATION_WORDS}[ \t]+(?![ \t])[^\r\n.!?]{1,120}?(?<![ \t])[ \t]+at[ \t]+${NAMED_COMPANY}`, 'u'),
  new RegExp(String.raw`\b(?:[Ii]nterest[ \t]+in(?:[ \t]+(?:joining|working[ \t]+(?:for|with)))?|[Aa]ppl(?:y|ying|ied)[ \t]+to)[ \t]+${NAMED_COMPANY}`, 'u'),
];
// "Applying to Senior Data Engineer" names the role.
const ROLE_NAME_END = /(?:^|\s)(?:role|position|engineer|developer|manager|analyst|scientist|designer|architect|consultant|specialist|coordinator|director|assistant|associate|intern|internship|administrator|technician|representative|officer|lead)$/i;
const COMPANY_LINE_PATTERNS = [
  /(?:^|\n)\s*company\s*[:\-]\s*(.+)/i,
  /interview(?:ing)?\s+(?:with|at)\s+([\p{Lu}\p{Lo}][\p{L}\p{M}\p{N}_.,&' -]{1,60}?)(?:[.,\n]|\s+(?:for|regarding|is|has|will|was)\s|$)/iu,
  /(?:phone screen|screening|interview)\s*[-–—:]\s*([\p{Lu}\p{Lo}][\p{L}\p{M}\p{N}_.,&' -]{1,60}?)(?:\s+opportunity)?(?:[.,\n]|$)/iu,
  /schedule your (?:phone screen|interview)\s*(?:[-–—:]\s*)?([\p{Lu}\p{Lo}][\p{L}\p{M}\p{N}_.,&' -]{1,60}?)\s*opportunity/iu,
  ...APPLICATION_COMPANY_PATTERNS,
  new RegExp(String.raw`\bapplying[ \t]+to[ \t]+(?![ \t])[^\r\n.!?]{1,120}?(?<![ \t])[ \t]+at[ \t]+${APPLICATION_COMPANY.source}`, 'iu'),
  new RegExp(String.raw`\b(?:interest[ \t]+in|application[ \t]+(?:to|at|with))[ \t]+${APPLICATION_COMPANY.source}`, 'iu'),
  /\bthe[ \t]+([\p{Lu}\p{Lo}][\p{L}\p{M}\p{N}_.,&' -]{1,60}?)[ \t]+(?:recruiting|talent)[ \t]+team\b/iu,
];

/**
 * Best-effort extraction of the company name from raw invite or rejection email text.
 * Tries common email phrasings; returns null if nothing
 * plausible is found (caller should surface that to the user rather than
 * guessing further).
 *
 * @param {string} text - Raw pasted invite email text.
 * @returns {string|null}
 */
export function extractCompany(text) {
  if (!text) return null;
  for (const pattern of COMPANY_LINE_PATTERNS) {
    const m = text.match(pattern);
    if (m && m[1]) {
      const candidate = m[1].trim().replace(/[.,;:]+$/, '');
      if (APPLICATION_COMPANY_PATTERNS.includes(pattern) && ROLE_NAME_END.test(candidate)) continue;
      if (candidate.length >= 2 && candidate.length <= 60) return candidate;
    }
  }
  return null;
}

// Where the email says the candidate applied: the words after "application to",
// "interest in", "the role at". "Application for" opens a job, not a company. The
// space between two words may be a line break. A job the candidate has now
// ("your current role at Initech") is not one applied for.
const GAP = String.raw`(?:[ \t]+|[ \t]*\r?\n[ \t]*)`;
const APPLIED_TO = new RegExp(String.raw`\b(?:interest${GAP}in(?:${GAP}(?:joining|working${GAP}(?:for|with)))?|application${GAP}(?:(?:(?:was|has${GAP}been|you)${GAP})?(?:sent|submitted)${GAP}to|to(?:${GAP}(?:join|work${GAP}(?:at|for|with)))?|at|with|(for))|appl(?:y|ying|ied)${GAP}(?:to|at|with|(for))|(?<!\b(?:current|present|previous|former|last|recent)\s(?:(?!(?:for|about|the)\s)[\p{L}-]+\s){0,3})(?:role|position|opening|opportunity|job)${GAP}at)${GAP}(?=(\S[^\r\n]{0,120})(?:\r?\n([ \t]*)(\S[^\r\n]{0,120}))?)`, 'giu');
// Where the sentence goes on ("... and good luck with your interview with Acme"),
// and where a name ends inside it.
const CLAUSE_END = /\.(?=\s|$)|[!?;:|]|\s(?:interview(?:ing)?\s+(?:with|at)|(?:and|but)\s+(?:the|a|an|your|our|we|you|they|it|will|have|has|are|is|would)|on|has|have|is|was|were|will|we|unfortunately|however|this|next|via|through|after|while|because|since|when|as)\b/iu;
const NAME_END = /[,()]|\s[-–—]+\s|\sfor\b|'s\s/iu;
// "Coca-Cola in the future" is "Coca-Cola", "Bank of America" goes on.
const LOWER_CASE_TAIL = /(?:\s(?:and|or))?\s(?!(?:of|and|the|de|du|la|di|y|et|und)\s)\p{Ll}[\p{Ll}'-]*(?:\s.*)?$/u;
// A job, a team or a programme, not a company: "Data Engineer II", "Summer Internship Program".
const JOB_END = /(?:^|\s)(?:roles?|positions?|openings?|opportunit(?:y|ies)|vacanc(?:y|ies)|jobs?|careers?|teams?|departments?|programs?|programmes?|engineers?|developers?|managers?|analysts?|scientists?|designers?|architects?|consultants?|specialists?|coordinators?|directors?|assistants?|associates?|interns?|internships?|administrators?|technicians?|representatives?|officers?|leads?)(?:\s+(?:[IVX]+|\d{1,2}))?$/iu;
// A mail program breaks lines near the margin, so a short line ends by itself.
const WRAPPED_LINE_MIN = 50;

/**
 * The company the email says the candidate applied to, when that is not the one
 * found: "Initech" for "Your application to Initech. We know your interview with
 * Acme is still open" and Acme. Such an email is probably about the other one.
 * null when there is none, and when the email also says they applied to the
 * company found, or names it in a "Company:" line.
 *
 * @param {string} text - Email text in plain characters.
 * @param {string[]} companies - The company read from the email and those of the applications found.
 * @param {string[]} roles - The roles of the applications found.
 * @returns {string|null}
 */
function otherCompanyAppliedTo(text, companies, roles) {
  const keys = companies.map(normalizeCompanyName).filter(Boolean);
  const roleKeys = roles.map(normalizeCompanyName).filter(Boolean);
  const startsWith = (long, short) => long === short || long.startsWith(`${short} `);
  const upTo = (words, end) => { const at = words.search(end); return (at === -1 ? words : words.slice(0, at)).trim().replace(/[.,]+$/, ''); };
  // true for the company found, a string for another name, null for neither.
  const nameIn = (words) => {
    const whole = upTo(words, NAME_END).replace(/^the\s+(?=\p{Lu})/u, '');
    // "a career with Acme", "our Talent Pool": what belongs to the sender is no other name.
    const named = whole.replace(/^(?:\p{Ll}+\s+)+/u, '');
    const name = named.replace(LOWER_CASE_TAIL, '');
    const nameKeys = [...new Set([whole, name])].map(normalizeCompanyName).filter(Boolean);
    if (nameKeys.some((key) => keys.some((k) => startsWith(k, key)))) return true;
    if (!nameKeys.length || /^(?:our|my|your|this|that|any|other)(?:\s|$)/i.test(whole) || /^us\b/.test(whole)) return null;
    if (!/^(?:\p{Ll}*[\p{Lu}\p{Lo}]|\d+-?(?![ap]m\b)\p{L})/iu.test(name) || !/[\p{Lu}\p{Lo}]/u.test(name)) return null;
    if ([named, name].some((words) => JOB_END.test(words)) || nameKeys.some((key) => roleKeys.some((k) => startsWith(key, k) || startsWith(k, key)))) return null;
    return whole.slice(0, whole.length - (named.length - name.length));
  };
  const readTarget = (words, opensJob) => {
    const clause = upTo(words, CLAUSE_END);
    const direct = opensJob ? null : nameIn(clause);
    if (direct === true) return direct;
    // "Software Engineer, Payments at Initech": the company comes after the job.
    const afterJob = clause.match(/.*\s(?:at|with)\s+(.+)$/iu);
    return (afterJob && nameIn(afterJob[1])) || direct;
  };
  const companyLine = text.match(COMPANY_LINE_PATTERNS[0]);
  if (companyLine && nameIn(companyLine[1]) === true) return null;
  // Quotes, bold and links around a name, and the ">" of a quoted line. A single
  // such mark inside a name stays: "Acme_Cloud", "E*TRADE".
  const plain = text.replace(/^[ \t]*>[> \t]*/gm, '').replace(/<[^<>\n]{0,200}>|(?<![\p{L}\p{N}])[*_"“”[\]]+|[*_"“”[\]]+(?![\p{L}\p{N}])/gu, '');
  let other = null;
  for (const { 0: words, 1: applicationFor, 2: applyFor, 3: line, 4: indent, 5: nextLine, index } of plain.matchAll(APPLIED_TO)) {
    const opensJob = Boolean(applicationFor || applyFor);
    let name = readTarget(line, opensJob);
    const at = index + words.length;
    const before = plain.slice(Math.max(0, at - 200), at).split('\n').pop();
    // The name or the job goes on in the next line, but not below a header
    // ("Subject: ..."), unless the header is folded: then that line is indented.
    const wrapped = nextLine && before.length + line.length >= WRAPPED_LINE_MIN && (indent || !/^[ \t]*[\p{L}-]+[ \t]?:/u.test(before));
    if (wrapped && name !== true) name = readTarget(`${line} ${nextLine}`, opensJob);
    if (name === true) return null;
    other ??= name;
  }
  return other;
}

const ENGLISH_MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
// A full month name or its short form, with an optional dot: "December",
// "Dec", "Dec.", "Sept". The same spellings closing-soon.mjs reads.
const ENGLISH_MONTH_NAME = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember|t)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const ENGLISH_MONTH_PATTERN = String.raw`${ENGLISH_MONTH_NAME}\.?`;
const ORDINAL_DAY = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;
const NAMED_INVITE_DATE_RE = new RegExp(
  String.raw`\b(?:(${ENGLISH_MONTH_PATTERN})\s+${ORDINAL_DAY},?|${ORDINAL_DAY}\s+(?:of\s+)?(${ENGLISH_MONTH_PATTERN}))\s+(\d{4})\b`,
  'gi',
);
// "Dec. 16, 2026" and "16th of Dec. 2026": the dot ends the abbreviation, not
// the sentence. Only inside a complete date, month first (a day and a year
// follow) or day first (a day before, a year after), so "... in May.
// 2026-05-01 is the deadline" still ends at "May.".
const MONTH_ABBREVIATION_DOT_RE = new RegExp(
  String.raw`\b(${ENGLISH_MONTH_NAME})\.(?:(?=[ \t]+\d{1,2}(?:st|nd|rd|th)?,?[ \t]+\d{4}\b(?!-\d))|(?<=\b\d{1,2}(?:st|nd|rd|th)?[ \t]+(?:of[ \t]+)?${ENGLISH_MONTH_NAME}\.)(?=[ \t]+\d{4}\b(?!-\d)))`,
  'gi',
);

/**
 * Best-effort extraction of a date mentioned in the invite (interview date
 * or email send date). Matches ISO dates and English dates with a full or
 * short month name in either order, with or without an ordinal day ("16th").
 *
 * A date that does not exist on the calendar ("February 31, 2026",
 * "2026-13-45") is skipped rather than reported: it is a typo or not a date,
 * and returning it would show the user a day that cannot be the interview.
 *
 * @param {string} text
 * @returns {string|null} YYYY-MM-DD or null.
 */
export function extractDate(text) {
  if (!text) return null;
  for (const iso of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    if (parseDate(iso[0])) return iso[0];
  }

  for (const [, leadingMonth, trailingDay, leadingDay, trailingMonth, year] of text.matchAll(NAMED_INVITE_DATE_RE)) {
    const monthName = (leadingMonth ?? trailingMonth).toLowerCase().slice(0, 3);
    const month = String(ENGLISH_MONTHS.findIndex((name) => name.startsWith(monthName)) + 1).padStart(2, '0');
    const day = (trailingDay ?? leadingDay).padStart(2, '0');
    const date = `${year}-${month}-${day}`;
    if (parseDate(date)) return date;
  }
  return null;
}

// Look ahead for the candidate so it cannot consume another cue on the same line.
const SCHEDULE_DATE_PATTERNS = [
  /(?:interview|round|screen|session|call|chat|meeting)\s+(?:scheduled\s+)?(?:for|on|at|is\s+on)\s+/i,
  /scheduled\s+(?:our\s+)?(?:interview|call|conversation|meeting|chat\s+)?(?:for|on)\s+/i,
  /see\s+you\s+(?:on\s+)?/i,
  /(?:speaking|meeting|chatting)\s+(?:with\s+[^\n,;]+\s+)?(?:on\s+)/i,
  /confirmed\s+for\s+/i,
  /(?:interview|appointment)\s+date\s*[:\-]\s*/i,
  /(?:date\s+(?:and|&)\s+time|time\s+(?:and|&)\s+date)\s*[:\-]\s*/i,
  /(?:taking\s+place|holding)\s+on\s+/i,
  /look(?:ing)?\s+forward\s+to\s+(?:meeting|speaking|interviewing|seeing\s+you)\s+(?:on\s+)?/i,
].map((cue) => new RegExp(String.raw`${cue.source}(?=([^\n\r;]{1,60}))`, 'i'));

const SCHEDULE_TIME_ABBREVIATION_RE = new RegExp(
  String.raw`\b([ap])\.m\.(?=[ \t]+(?:on\b|${ENGLISH_MONTH_PATTERN}[ \t]+\d|[a-z]+[ \t]+\d|\d{4}-|\d{1,2}(?:st|nd|rd|th)?[ \t]+(?:of[ \t]+)?${ENGLISH_MONTH_PATTERN}[ \t]+\d{4}\b))`,
  'gi',
);

// Keep the general date signal used for matching separate from the date
// written to the tracker, which must be tied to the interview schedule.
export function extractInterviewDate(text) {
  const body = String(text ?? '').replace(/^(?:sent|date|received|from|to|subject|cc|bcc)[ \t]*:[^\r\n]*/gim, '');
  // The first match of each cue, in cue order.
  for (const pattern of SCHEDULE_DATE_PATTERNS) {
    const match = body.match(pattern);
    // A mention the email calls off is not the interview date here either.
    const date = match && !calledOff(body, match.index) && scheduleDate(match[1]);
    if (date) return date;
  }
  // A vague first cue ("an interview on a weekday") can be followed by a dated
  // one. Try the later matches in body order, so a later mention, such as a
  // cancelled date, cannot outrank an earlier confirmation.
  const later = SCHEDULE_DATE_PATTERNS
    .flatMap((pattern) => [...body.matchAll(new RegExp(pattern.source, 'gi'))].slice(1))
    .sort((a, b) => a.index - b.index);
  for (const match of later) {
    // The first pass never read these later mentions, so one the email calls
    // off ("... December 7 was cancelled.") must not become the interview date.
    if (calledOff(body, match.index)) continue;
    const date = scheduleDate(match[1]);
    if (date) return date;
  }
  return null;
}

// "cancelled", "postponed", "called off", or "rescheduled". "rescheduled from
// December 7" names the old date and keeps the one at the cue, unless a date
// follows "to", with or without a weekday: "rescheduled from December 7 to
// (Wednesday,) December 16" moves the date away, while "... to accommodate the
// panel" does not.
const CALLED_OFF = /\b(?:cancell?ed|postponed|called\s+off|rescheduled(?!\s+from\b(?![^.!?;\n]*\bto\s+(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+)?(?:\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d))))\b/i;
// The negation covers a whole list: "not postponed or cancelled".
const CALL_OFF_TERM = String.raw`(?:cancell?ed|postponed|called\s+off|rescheduled)`;
const NOT_CALLED_OFF = new RegExp(
  String.raw`(?:\bnot|n't|\bnever)\s+(?:been\s+)?${CALL_OFF_TERM}(?:(?:\s*,\s*|\s+)(?:(?:or|nor|and)\s+)?${CALL_OFF_TERM})*\b`,
  'gi',
);
const CALLED_OFF_ALL = new RegExp(CALLED_OFF.source, 'gi');
// "... on December 3 to December 5": the date at the cue is the old one. The
// target has to be a date, so a move to another time ("from 9 a.m. to 10 a.m.")
// keeps the date.
const MOVED_TO_DATE = new RegExp(
  String.raw`\bto\s+(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+)?(?:${ENGLISH_MONTH_NAME}\.?\s+\d|(?:the\s+)?\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${ENGLISH_MONTH_NAME}\b|(?:the\s+)?\d{1,2}(?:st|nd|rd|th)(?=\s*(?:[.,;!?)]|$)|\s+(?:at|from|between|in|by|@)\b|\s+\d)|\d{1,2}\/\d{1,2}\b|\d{4}-\d{1,2}-\d{1,2}\b)`,
  'i',
);
// A contrast can start a clause about another appointment: "We cancelled the
// old appointment, but your interview on ... is confirmed."
const CONTRAST = /\b(?:but|however|whereas|while|although|though|yet|and)\b/gi;
// A later clause is about another appointment only if it has its own subject
// ("but the old appointment was cancelled", "but we cancelled the old one") and
// does not point back with "it". "but has been cancelled" and "but we
// cancelled it" are still about this one.
const OWN_SUBJECT = /^\W*\w+[\s,]+(?:the|that|this|our|your|their|an?|another|other|we|they|i|he|she)\b/i;
const REFERS_BACK = /\b(?:it|this\s+one)\b/i;
// Before the cue, "and" starts an independent clause only if a subject and a
// verb follow it ("and your interview is on ..."). "and your interview on ..."
// is a second object of the verb before it.
const AND_CLAUSE = /^and\s+(?:the|that|this|our|your|their|an?|another|we|they|i|he|she|it)\b[^;]*?\b(?:is|are|was|were|will|has|have|had|remains?|stays?|starts?|takes?|\w+ed)\b/i;

// Whether the clause holding the cue at `index` calls the interview off. The
// whole clause is read, so "We cancelled your interview on ..." counts, and
// "a.m." and "p.m." do not end it.
function calledOff(body, index) {
  // Same length, so the offsets into body stay valid.
  const text = body.replace(/\b([ap])\.m\./gi, '$1m  ').replace(MONTH_ABBREVIATION_DOT_RE, '$1 ');
  const sentenceStart = text.slice(0, index).search(/[^.!?;\n]*$/);
  let start = sentenceStart;
  let end = text.slice(index).search(/[.!?](?=\s|$)|[;\n]/);
  end = end === -1 ? text.length : index + end;
  for (const contrast of text.slice(sentenceStart, end).matchAll(CONTRAST)) {
    const at = sentenceStart + contrast.index;
    // Before the cue, "and" starts a new clause ("We cancelled the old
    // appointment and your interview is on ...") unless it joins a call-off
    // to the cue ("...and cancelled your interview on ...") or adds a second
    // object ("We cancelled your screening and your interview on ...").
    if (at < index) {
      const between = text.slice(at, index);
      if (!/^and$/i.test(contrast[0]) || (AND_CLAUSE.test(text.slice(at, end)) && !CALLED_OFF.test(between))) start = at;
    }
    else if (OWN_SUBJECT.test(text.slice(at, end)) && !REFERS_BACK.test(text.slice(at, end))) { end = at; break; }
  }
  // Blanked rather than removed, so offsets in the clause still match body.
  const clause = text.slice(start, end).replace(NOT_CALLED_OFF, (m) => ' '.repeat(m.length));
  for (const term of clause.matchAll(CALLED_OFF_ALL)) {
    // "We rescheduled your interview for December 16": a "rescheduled" before
    // the cue introduces the new date rather than withdrawing it.
    if (/^rescheduled/i.test(term[0]) && start + term.index < index
      && !MOVED_TO_DATE.test(text.slice(index, end))) continue;
    return true;
  }
  return false;
}

// The same in German: "abgesagt", "verschoben".
// "Ein Verschieben des Termins" and "das Absagen" name the act without doing it, while
// "Leider müssen wir das absagen" does it: after "das" the capital tells them apart.
const GERMAN_CALL_OFF_TERM = String.raw`(?:[Aa]bgesagt|ABGESAGT|[Vv]erschoben|VERSCHOBEN|(?<!\b(?:[Ee]in|[Kk]ein|[Bb]eim|[Zz]um|[Dd]as)\s)(?:[Aa]bsagen|ABSAGEN|[Vv]erschieben|VERSCHIEBEN)|(?<=\b[Dd]as\s)(?:absagen|verschieben))`;
const CALLED_OFF_GERMAN = new RegExp(String.raw`\b${GERMAN_CALL_OFF_TERM}\b`);
const NOT_CALLED_OFF_GERMAN = /\bnicht\s+(?:abgesagt|verschoben)\b/gi;
// "Falls Sie den Termin verschieben möchten, ..." calls nothing off.
const CALL_OFF_CONDITION = /\b(?:if|unless|in case|falls|wenn|sollten?)\b[^.!?\n]*/gi;
// "If you already arranged travel, please note that this interview has been
// cancelled": what follows the condition states the call-off as done. "If you do
// not confirm, your interview will be cancelled" does not.
const DEFINITE_CALL_OFF = new RegExp([
  String.raw`\b(?:has|have|had|was|were)\s+(?:\w+\s+){0,2}?${CALL_OFF_TERM}\b`,
  String.raw`\b(?:note\s+that|unfortunately)\b[^,]{0,120}?\bis\s+(?:\w+\s+)?${CALL_OFF_TERM}\b`,
].join('|'), 'i');
const DEFINITE_CALL_OFF_GERMAN = new RegExp(String.raw`\b(?:[Ww]urden?|[Hh]aben|[Mm]ussten?|WURDEN?|HABEN|MUSSTEN?)\b[^,]{0,120}?\b${GERMAN_CALL_OFF_TERM}\b`);
// "If you have not heard, your interview is cancelled" tells the news, whatever the reader
// knows. "If you have not heard from us by tomorrow, ..." sets a deadline instead.
const NEWS_CONDITION = /^if\s+you\s+(?:have\s+not|haven['’]t|did\s+not|didn['’]t)\s+(?:yet\s+|already\s+)?(?:heard|seen|been\s+(?:told|informed|notified))\b(?![^,]*\b(?:by(?!\s+(?:now|e-?mail|phone)\b)|before|until|till|within)\b)/i;
// "If you already booked, your interview is cancelled": the reader's step is behind them,
// so "is cancelled" is the state of things, unless a condition of its own follows.
const PAST_STEP_CONDITION = /^if\s+you(?:\s+have|['’]ve)?\s+already\b/i;
const IS_CALLED_OFF = new RegExp(String.raw`\bis\s+(?:\w+\s+)?${CALL_OFF_TERM}\b(?!\s+(?:if|unless)\b)`, 'i');
const withoutCallOffCondition = (condition) => {
  const comma = condition.indexOf(',');
  const mainClause = comma === -1 ? '' : condition.slice(comma);
  const callsOff = DEFINITE_CALL_OFF.test(mainClause) || DEFINITE_CALL_OFF_GERMAN.test(mainClause)
    || NEWS_CONDITION.test(condition) || (PAST_STEP_CONDITION.test(condition) && IS_CALLED_OFF.test(mainClause));
  return callsOff ? mainClause : ' ';
};
// "Rescheduled from 11.01.2027 at 14:00" names the date that no longer holds.
const RESCHEDULED_FROM_DATE = /\brescheduled\s+from\b[^.!?\n]{0,30}\d/i;

/**
 * The interview date `--apply` writes to the tracker. The date in the interview
 * wording comes first. Otherwise it is the day of the time the evidence pass
 * found, which reads formats extractInterviewDate() does not ("11.01.2027 at
 * 14:00"). That pass does not read call-offs, so an email that calls anything
 * off gets no date from it.
 *
 * @param {{inviteEvidence?: {when?: string}}} result - analyzeInvite() output.
 * @param {string} text - The email the result was read from.
 * @returns {string|null} YYYY-MM-DD
 */
export function trackerInterviewDate(result, text) {
  const date = extractInterviewDate(text);
  if (date) return date;
  const body = [NOT_CALLED_OFF, NOT_CALLED_OFF_GERMAN]
    .reduce((rest, pattern) => rest.replace(pattern, ' '), String(text ?? ''))
    .replace(CALL_OFF_CONDITION, withoutCallOffCondition);
  if ([CALLED_OFF, CALLED_OFF_GERMAN, RESCHEDULED_FROM_DATE].some((pattern) => pattern.test(body))) return null;
  return result.inviteEvidence?.when?.slice(0, 10) || null;
}

function scheduleDate(candidate) {
  // Keep a time abbreviation intact when it leads into a date.
  const schedule = candidate.replace(SCHEDULE_TIME_ABBREVIATION_RE, '$1m')
    .replace(MONTH_ABBREVIATION_DOT_RE, '$1')
    .split(/[.!?](?=\s|$)/, 1)[0];
  return extractDate(schedule.split(/\breply[ \t]+by\b/i, 1)[0]);
}

const INTERVIEWER_PATTERNS = [
  /(?:^|\n)\s*interviewers?(?:\(s\))?\s*[:\-]\s*([^\n\r;]+)/i,
  /(?:^|\n)\s*(?:speaking|meeting|chatting)\s+with\s*[:\-]\s*([^\n\r;]+)/i,
  /\b(?:you(?:'ll| will)? be )?(?:speaking|meeting|chatting)\s+with\s+([\p{Lu}\p{Lo}][\p{L}\p{M}' -]{1,40}?)(?:[.,\n\r]|\s+(?:from|at|on|via|regarding|about|to)\s|$)/iu,
  /\binterview(?:ing)?\s+with\s+([\p{Lu}\p{Lo}][\p{L}\p{M}' -]{1,40}?)\s+(?:at|from)\s+[\p{Lu}\p{Lo}]/iu,
];

const NON_INTERVIEWER_WORDS = new Set([
  'us', 'me', 'our team', 'the team', 'the hiring team', 'the interview panel',
  'the recruiter', 'a recruiter', 'someone', 'everyone', 'hr', 'talent acquisition',
]);

// Scripts written without spaces between words, where a company name has no
// word boundary to test and a substring is the only usable signal. The kana
// marks U+30FC, U+FF70, U+FF9E, U+FF9F, U+3099 and U+309A have Script=Common or
// Inherited but end kana words, as in jd-similarity.mjs and scan.mjs.
const UNSPACED_SCRIPTS = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC\uFF70\uFF9E\uFF9F\u3099\u309A\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}`;
const UNSPACED_SCRIPT_RE = new RegExp(`[${UNSPACED_SCRIPTS}]`, 'u');

// A letter, mark or digit that continues a word. A letter of an unspaced
// script is a word edge, not a continuation, so "Acme" still stands alone in
// "Acme採用チーム" (the same rule as WORD_CHAR in title-keywords.mjs).
const WORD_CHAR = String.raw`(?:(?![${UNSPACED_SCRIPTS}])[\p{L}\p{M}\p{N}])`;

// Whether an interviewer candidate is (or contains) the company name. The name
// must stand as whole words: a plain substring test read "Robert Chen" as the
// company "Ro" and "Steven Park" as "Eve", and dropped the interviewer.
function candidateNamesCompany(lower, compNorm) {
  if (lower === compNorm) return true;
  if (UNSPACED_SCRIPT_RE.test(compNorm)) return lower.includes(compNorm);
  const escaped = compNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<!${WORD_CHAR})${escaped}(?!${WORD_CHAR})`, 'u').test(lower);
}

/**
 * Best-effort extraction of an interviewer name from raw invite email text (#1960).
 * Only returns plausible person names; returns null if nothing plausible is found.
 *
 * @param {string} text - Raw pasted invite email text.
 * @param {string|null} [company] - Extracted company name to prevent false matches.
 * @returns {string|null}
 */
export function extractInterviewer(text, company = null) {
  if (!text) return null;
  const compNorm = company ? company.toLowerCase().trim() : null;
  for (const pattern of INTERVIEWER_PATTERNS) {
    const m = text.match(pattern);
    if (m && m[1]) {
      const candidate = m[1].trim().replace(/[.,;:]+$/, '');
      if (candidate.length >= 2 && candidate.length <= 50) {
        const lower = candidate.toLowerCase();
        if (NON_INTERVIEWER_WORDS.has(lower)) continue;
        if (compNorm && candidateNamesCompany(lower, compNorm)) continue;
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Format the note text to record in the tracker row for an Interview transition (#1960).
 *
 * @param {{date?: string|null, interviewer?: string|null}} [signals]
 * @returns {string}
 */
export function formatInviteNote(signals = {}) {
  const { date, interviewer } = signals;
  if (date && interviewer) return `Interview: ${date} with ${interviewer}`;
  if (date) return `Interview: ${date}`;
  if (interviewer) return `Interview with ${interviewer}`;
  return 'Interview scheduled';
}

// The req branch's optional `id` carries its own leading `\s*` INSIDE the
// optional group, so exactly one unbounded class follows it.
//
// The earlier shape, `\s*(?:id)?[:\s#]*`, let two unbounded quantifiers compete
// for the same spaces whenever `id` was absent: a run of N spaces can be divided
// between `\s*` and `[:\s#]*` in N+1 ways, and every division is retried before
// the match finally fails. That is quadratic on input that never matches —
// measured on Node 22 with "Requisition " followed by spaces and a non-matching
// character: 36ms at 8K, 157ms at 16K, 669ms at 32K, ~2.8s at 64K.
//
// It is reachable rather than theoretical: analyzeInvite() runs this over whole
// pasted emails, including `--file` input, so the length is chosen by whoever
// wrote the message.
//
// `(?:\s*id)?[\s:#]*` accepts the same language as `\s*(?:id)?[:\s#]*` — both are
// "optionally whitespace then `id`, then any run of space/colon/hash", since the
// id-absent path `\s*[:\s#]*` and a bare `[\s:#]*` accept exactly the same
// strings — but it has no competing pair: with `id` absent there is a single
// class scan, and with `id` present the group's `\s*` backtracks against a
// literal, which is linear. Measured after: 0.25ms at 64K.
//
// The `job` branch is upstream's verbatim: `job\s*id[:\s#]*` was never ambiguous
// (the literal `id` separates its two quantifiers), so it is deliberately left
// alone. Rewriting it once looked harmless and silently widened what may precede
// `id` — `job#id 43683` began matching where it had not before.
//
// Equivalence was established by differential-testing this against the previous
// patterns out-of-tree, comparing match index, full match and capture. What is
// committed here is the distilled result: the guards in the self-test below pin
// the colon- and hash-before-`id` shapes specifically, because an earlier draft
// of this fix diverged on exactly those.
//
// The label is also spelled "Number" or "No." ("Requisition Number: 48213"), the
// way extractReqNumber (tracker-parse.mjs) reads it in the notes. "no" is a word
// too, so it counts only with a `.`, `:` or `#` after it.
// A calendar date after a label is not an id there either.
const REQ_ID_LABELLED = /\b(?:req(?:uisition)?\.?(?:\s*(?:id|number|no(?=\s*[.:#])\.?))?[\s:#]*|job\s*(?:id|number|no(?=\s*[.:#])\.?)[:\s#]*)(?!\d{4}-\d{2}-\d{2}(?!\d))((?:[A-Z]{1,3}[-_]?)?\d{3,10}(?:-\d{3,10})*)\b(?!-\d{3})/i;
const REQ_ID_PREFIXED = /\b([A-Z]{1,3}\d{5,10})\b/;

/**
 * Best-effort extraction of a req/job-ID-looking token (e.g. "R260013984",
 * "Req 32807", "Requisition Number: 48213", "Job ID: 43683", "JR12352", "Req ID: R-12345",
 * "Job ID: 202606-116491") — present in a minority of
 * invites but a strong disambiguator when it is, since it can be cross-
 * checked against the tracker's notes column.
 *
 * @param {string} text
 * @returns {string|null}
 */
export function extractReqId(text) {
  if (!text) return null;
  const m = text.match(REQ_ID_LABELLED) || text.match(REQ_ID_PREFIXED);
  return m ? m[1] : null;
}

// A meeting-platform URL is unambiguous, so these are checked in a fixed
// order and the first hit wins — no scoring needed, unlike company-name
// matching where several candidates can plausibly overlap.
//
// Each pattern requires a proper URL/host boundary, not just a substring
// match: an optional scheme + single subdomain label ahead of the host, a
// real host-boundary character (or start-of-string) before that, and a
// path/query/fragment/whitespace delimiter (or end-of-string) after the
// host. This rejects lookalike hosts (`notzoom.us`, `teams.microsoft.com.evil.
// example`) and email addresses (`support@zoom.us`) that merely contain the
// host string as a substring — "silence stays silence" per this file's
// extractDate/extractReqId convention, so a lookalike is never reported as
// a real meeting platform.
//
// The prefix boundary also excludes URL-structure characters (`/ ? = & #`)
// so a platform host is only recognized at the true start of a URL
// authority, not when it's actually a path segment or query value on a
// *different* host: `https://example.com/zoom.us` (path segment) and
// `https://example.com?next=zoom.us` (query value) must NOT match, since
// `zoom.us` is not the URL's actual host in either case.
//
// An optional explicit port (`:443`, `:8443`, etc.) is permitted between
// the host and the following delimiter, since a URL authority may legally
// include one (`https://zoom.us:443/j/123456789`) and rejecting it would
// silently drop otherwise-legitimate invite links.
// The `isAIInterviewer` flag distinguishes AI-interviewer platforms (#2673)
// — where the candidate talks live to an AI system instead of a human —
// from the human-mediated platforms above. It does NOT change
// extractPlatform()'s return contract (still a plain platform-name string);
// it's read separately by isAIInterviewerPlatform() below so existing
// extractPlatform() callers are unaffected.
//
// This flag is a best-effort heuristic tied to extractPlatform()'s own
// first-match resolution, NOT a guarantee that the host is exclusively
// AI-led: isAIInterviewerPlatform() below derives its answer from whichever
// pattern actually wins the same ordered scan extractPlatform() runs, so the
// two agree by construction. Alex/Apriora is flagged `true` for a clean
// single-link Alex match, but Alex is itself multi-modal in practice — it
// also sells a "Coordinator" product that schedules and sends calendar
// invites for human-conducted rounds, so an alex.com link can legitimately
// appear on an invite to a human interview (#2676 review, santifer). When a
// human-platform link (Zoom, Teams, etc.) is also present and wins the scan,
// the match resolves to that human platform and this flag is `false` for
// that invite, even though alex.com appears somewhere in the text. HireVue
// is flagged `false` unconditionally: its `hirevue.com` hosts serve
// on-demand recorded screening, live human-conducted interviews scheduled
// through the platform, and a separate "AI Interviewer" product, all under
// the same domain, with no public discriminator (subdomain, path) that
// reliably distinguishes which modality a given hirevue.com invite link is
// for — HireVue is still detected and named by extractPlatform(), it just
// isn't asserted as confirmed-AI. If HireVue later exposes a reliable
// discriminator, promote its entry then.
const PLATFORM_URL_PATTERNS = [
  { name: 'Zoom', pattern: /(?:^|[^\w@./?=&#-])(?:https?:\/\/)?(?:[\w-]+\.)?zoom\.us(?::\d{1,5})?(?:[/?#\s]|$)/i, isAIInterviewer: false },
  { name: 'Microsoft Teams', pattern: /(?:^|[^\w@./?=&#-])(?:https?:\/\/)?(?:[\w-]+\.)?teams\.(?:microsoft|live)\.com(?::\d{1,5})?(?:[/?#\s]|$)/i, isAIInterviewer: false },
  { name: 'Google Meet', pattern: /(?:^|[^\w@./?=&#-])(?:https?:\/\/)?(?:[\w-]+\.)?meet\.google\.com(?::\d{1,5})?(?:[/?#\s]|$)/i, isAIInterviewer: false },
  // Alex/Apriora — AI-interviewer platform, post-rebrand from a 2024 public
  // glitch incident. `meet.alex.com` and bare `alex.com` are both real
  // invite hosts; the optional-subdomain shape already covers both, same as
  // the Zoom pattern above. Always AI-led by product design.
  { name: 'Alex', pattern: /(?:^|[^\w@./?=&#-])(?:https?:\/\/)?(?:[\w-]+\.)?alex\.com(?::\d{1,5})?(?:[/?#\s]|$)/i, isAIInterviewer: true },
  // HireVue — multi-modal video-screening platform (on-demand recorded,
  // live human-conducted, and a separate AI Interviewer product all share
  // this domain). Detected and named, but NOT asserted as confirmed-AI —
  // see the comment above the array.
  { name: 'HireVue', pattern: /(?:^|[^\w@./?=&#-])(?:https?:\/\/)?(?:[\w-]+\.)?hirevue\.com(?::\d{1,5})?(?:[/?#\s]|$)/i, isAIInterviewer: false },
];

// A plain phone number, used only when no meeting-platform URL was found —
// deliberately simple (not a full E.164/i18n validator), since this is a
// "does this look like a call-in number" heuristic, not a phone-format
// validator. Requires a separator between digit groups so it doesn't fire
// on unrelated long digit runs (req IDs, zip+4, order numbers, etc.).
const PHONE_PATTERN = /(?:\+?\d{1,3}[\s.-])?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/;

/**
 * Best-effort extraction of the call platform/medium from raw invite or
 * scheduling text — distinct from the round *type* (recruiter screen vs.
 * onsite, etc.), this is specifically about whether the candidate will be
 * on a video call and which one, or on a plain phone call. A meeting-
 * platform URL is checked first (Zoom / Microsoft Teams / Google Meet); if
 * none is present, falls back to a phone-number pattern. Returns null when
 * nothing plausible is found — never guessed, consistent with this
 * project's "silence stays silence" convention (see extractDate/extractReqId
 * above and the title/location filters in scan.mjs).
 *
 * @param {string} text - Raw pasted invite/scheduling text.
 * @returns {'Zoom'|'Microsoft Teams'|'Google Meet'|'Alex'|'HireVue'|'Phone'|null}
 */
export function extractPlatform(text) {
  if (!text) return null;
  for (const { name, pattern } of PLATFORM_URL_PATTERNS) {
    if (pattern.test(text)) return name;
  }
  if (PHONE_PATTERN.test(text)) return 'Phone';
  return null;
}

/**
 * Whether the call platform detected in `text` is a CONFIRMED AI-interviewer
 * platform (#2673) — the candidate has a live conversation with an AI
 * system rather than a human panel. Currently true only for Alex/Apriora,
 * and only when Alex is the pattern that WINS the same ordered scan
 * extractPlatform() runs: the host is not exclusively AI-led, since Alex also
 * sells a "Coordinator" product that sends invites for human-conducted rounds,
 * so an invite carrying both a human link and an alex.com link resolves to the
 * human platform and answers false here. See the comment above
 * PLATFORM_URL_PATTERNS, which this line used to contradict by calling the
 * host "single-purpose and always AI-led by product design" (#2676).
 * HireVue is deliberately excluded even though it's detected by
 * extractPlatform(): it's a multi-modal platform (on-demand recorded,
 * live human-conducted, and a separate AI Interviewer product all share the
 * `hirevue.com` domain) with no public discriminator that reliably tells
 * which modality a given invite link is for, so asserting AI-led for every
 * HireVue match would be a guess, not a detection — see the comment above
 * PLATFORM_URL_PATTERNS. Deliberately a separate boolean helper rather than
 * a change to extractPlatform()'s return contract, so existing callers
 * (interview-prep.md's Platform field, analyzeInvite() below) keep working
 * unmodified. Same "never guessed" discipline as extractPlatform(): pure
 * pattern matching against the same PLATFORM_URL_PATTERNS table, false when
 * nothing plausible — or nothing *confirmed* — is found.
 *
 * @param {string} text - Raw pasted invite/scheduling text.
 * @returns {boolean}
 */
export function isAIInterviewerPlatform(text) {
  if (!text) return false;
  // Must use the SAME first-match iteration as extractPlatform() (#2676
  // review, santifer): scanning independently for any AI-flagged pattern
  // anywhere in the text — regardless of which platform extractPlatform()
  // actually resolves to — let a body containing both a human-platform link
  // (Zoom, Teams) AND an alex.com link flag as AI even though the platform
  // that wins is the human one. Deriving from the same match means the two
  // functions agree by construction: whichever pattern extractPlatform()
  // would report is exactly the one whose isAIInterviewer flag decides this.
  for (const { pattern, isAIInterviewer } of PLATFORM_URL_PATTERNS) {
    if (pattern.test(text)) return isAIInterviewer === true;
  }
  return false;
}

// --- Email-type classification (#2098) ---

// Phrasings that suggest a rejection email. Case-insensitive substring match
// against the raw text — small, documented, and extensible, same discipline
// as COMPANY_LINE_PATTERNS above: this is "does this look like a rejection",
// not an exhaustive NLP classifier. Ordered roughly by how common each
// phrasing is in real ATS-generated rejection templates.
//
// Split into a strong tier and a corroborating-only tier (mirrors the
// strong-marker / corroborating-only-marker distinction modes/oferta.md
// already uses for its jurisdiction-mismatch signal, and the "single
// instance vs. corroborated" framing in modes/interview-redflag.md) — the
// asymmetry matters because `--apply` performs an irreversible tracker write
// gated on a `rejection` classification (#2098). A false `rejection` is the
// unsafe direction (it can mark an active application Rejected); a false
// `invite`/`unknown` merely causes `--apply` to safely refuse. Any phrase
// here that is common in *non-rejection* professional correspondence
// (reschedules, apologies for delays, unrelated bad news) must never be
// sufficient on its own to classify as `rejection` — see CodeRabbit review
// on PR #2100.
//
// Strong-tier bar (maintainer finding, PR #2100 review comment, 2026-08-07):
// a phrase belongs here ONLY if it cannot reasonably appear outside an
// actual candidate rejection — e.g. "we have decided not to move forward"
// and "pursuing other candidates" are safe because they are boilerplate ATS
// rejection language with no other plausible use. Several phrases previously
// listed here fail that bar and can fire on a reschedule, a delay apology,
// or an unrelated (non-candidate-directed) bad-news announcement — those
// have been demoted to REJECTION_PHRASES_WEAK below, where they can only
// contribute as corroborating evidence, never trigger `rejection` alone.
const REJECTION_PHRASES_STRONG = [
  'not been selected to advance',
  'not selected for this position',
  'not selected for this role',
  'not moving forward with your application',
  'decided not to move forward',
  'decided to move forward with other candidates',
  'pursue other candidates',
  'pursuing other candidates',
  'other candidates whose qualifications',
  'not able to offer you a position',
  // The verbs alone are weak (see below). Naming the reader's own application
  // is what makes them a rejection.
  ...['your application', 'your candidacy'].flatMap(own => [
    `not be moving forward with ${own}`,
    `won't be moving forward with ${own}`,
    `not be proceeding with ${own}`,
    `won't be proceeding with ${own}`,
  ]),
  // Said by the employer: "if you decide not to proceed with your application" is no rejection.
  ...['we have', "we've", 'we'].flatMap(we => [
    `${we} decided to proceed with other candidates`,
    ...['your application', 'your candidacy'].flatMap(own => [
      `${we} decided not to proceed with ${own}`,
      `${we} made the decision to not move forward with ${own}`,
    ]),
  ]),
];

const REFUSED_APPLICATION = String.raw`(?:(?:(?:not|won't) be (?:moving forward|proceeding)|decided not to proceed|made the decision to not move forward) with your (?:application|candidacy)|decided to proceed with other candidates)`;
const NO_REPLY = String.raw`(?!if you have(?: not|n't) (?:already |yet )?heard(?: already| yet)?,)if (?:we|you) (?:(?:do|have) not|(?:do|have)n't|can(?:not|'t))|should (?:we|you) not`;
const clauseWithout = (stop) => String.raw`(?:(?!${stop}|\n\s*\n)[^.!?;])`;
// "If you won't be proceeding with your application" refuses nothing yet. A later
// "we" starts the employer's own statement: "if you wonder why we will not be ...".
// A missing reply or document holds across that "we", and also after the refusal.
const CONDITIONAL_REFUSAL = new RegExp([
  String.raw`(?<=\b(?:if|in case|should you)\b(?: we\b)?${clauseWithout(String.raw`\bwe\b`)}{0,300})${REFUSED_APPLICATION}`,
  String.raw`(?<=\b(?:unless|${NO_REPLY})\b${clauseWithout(String.raw`\b(?:why|but|and we)\b`)}{0,300})${REFUSED_APPLICATION}`,
  String.raw`${REFUSED_APPLICATION}(?=${clauseWithout(String.raw`(?:,|\s[-\u2013\u2014])(?!\s*(?:(?:not )?until|unless|if|should)\b)|\((?!not until\b)(?=[^()]{1,100}\buntil\b)|\b(?:and|but|as|because|since|we)\b`)}{0,100}?\b(?:until|unless|${NO_REPLY})\b)`,
].join('|'), 'g');

// Corroborating-only: too generic to trigger a `rejection` classification by
// itself (e.g. "Unfortunately we need to reschedule your interview" is a
// benign reschedule, not a rejection). Only counts toward `rejection` when
// it co-occurs with a strong phrase above, or with a second distinct
// corroborating phrase — never alone. See classifyEmail() below.
//
// Demoted from the strong tier (maintainer finding, PR #2100 review comment,
// 2026-08-07) because each can plausibly appear outside a rejection:
//   - 'not been selected'          — "a candidate has not been selected yet"
//     is delay-apology phrasing, not necessarily a rejection.
//   - 'will not be moving forward' — generic enough to describe an
//     unrelated project/deal, e.g. "the Q3 expansion will not be moving
//     forward", not specific to a candidate. ('not be moving forward' is
//     deliberately NOT also listed as a separate weak entry: it is a literal
//     substring of 'will not be moving forward', so any text containing the
//     latter would double-count as two "distinct" weak matches from a single
//     utterance and defeat the two-corroborating-phrases gate below.)
//   - 'not successful'             — extremely generic ("was not successful
//     in reaching you", "the negotiation was not successful").
//   - 'regret to inform'           — the classic company-wide bad-news
//     opener (layoffs, restructuring announcements) as much as a rejection
//     opener; not directed at the candidate by itself.
//   - 'will not be proceeding'     — generic business phrasing (mergers,
//     projects, purchases) with no candidate-specific anchor.
//   - 'unable to offer you'        — also plausible mid-negotiation, e.g.
//     "unable to offer you a higher base salary" is not a rejection.
const REJECTION_PHRASES_WEAK = [
  'unfortunately',
  'not been selected',
  'will not be moving forward',
  'not successful',
  'regret to inform',
  'will not be proceeding',
  'unable to offer you',
  'position has been filled',
];

// Strong-tier interview invite phrasings: unambiguous ATS or recruiter
// invite language that clearly indicates an interview invitation.
const INVITE_PHRASES_STRONG = [
  'schedule your phone screen',
  'schedule your interview',
  'invite you to interview',
  'invite you to a phone screen',
  'invitation to interview',
  'your interview is scheduled',
];

const INVITE_PHRASES_WEAK = [
  'would like to invite you',
  'invite you to schedule',
  'next steps in the interview process',
  'move you forward to the next round',
  'interviewing with',
  'interview with',
  'phone screen',
  'like to set up a time',
  'like to set up a call',
  'book a time',
];

/** Every invite-phrase match in `text`, with its span. */
const invitePhraseHits = (text) => [...INVITE_PHRASES_STRONG, ...INVITE_PHRASES_WEAK].flatMap(phrase =>
  [...text.matchAll(new RegExp(`\\b${phrase}\\b`, 'gi'))].map(m => ({ phrase, start: m.index, end: m.index + m[0].length })));

// A reply keeps the thread's "Subject: Invitation to interview" after the body
// refuses it, so a phrase only in the subject does not outvote that refusal.
const subjectSpan = (text) => {
  const m = /^[ \t]*(?:subject|betreff|тема)[ \t]*:.*$/im.exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
};
const within = (span, h) => Boolean(span) && h.start >= span.start && h.end <= span.end;

/** The invite phrases that occur in `text` at least once as an actual invite. */
function invitePhrasesIn(text) {
  const hits = invitePhraseHits(text);
  // A phrase inside a refusal's clause is refused with it: "not able to invite
  // you to a phone screen" also contains "phone screen".
  const refused = refusedInviteSpans(text, hits);
  const subject = subjectSpan(text);
  const bodyRefuses = refused.some(r => !within(subject, r));
  return new Set(outsideSpans(hits, refused)
    .filter(h => !(bodyRefuses && within(subject, h)))
    .map(h => h.phrase));
}

/**
 * Classify pasted email text as `invite`, `rejection`, or `unknown`, and
 * report which phrase(s) drove the call — so a human/agent can sanity-check
 * a classification before `--apply` performs its tracker write (#2098, #1960).
 *
 * Rejection requires either a strong phrase (unambiguous on its own) or two
 * distinct corroborating-only phrases together — a single corroborating-only
 * phrase (e.g. "unfortunately") is never sufficient by itself, since it is
 * common in unrelated professional correspondence (reschedules, delays) and
 * a false `rejection` is the unsafe misclassification direction here.
 *
 * Informational only — never a gate on matching. An email that mentions both
 * (e.g. a rejection that references an earlier phone screen: "Thank you for
 * interviewing with us. Unfortunately, we regret to inform you...") is
 * classified `rejection`: that language is the more decisive signal of the
 * two.
 *
 * `phraseStrength` reports whether a `rejection` or `invite` classification was
 * driven by a strong (unambiguous-on-its-own) phrase or only by weak
 * corroborating phrases — the `--apply` confidence gate on a sole candidate
 * requires `'strong'` before auto-writing (#2100 CodeRabbit review, see
 * selectApplyTarget()). `null` for `unknown` classifications.
 *
 * @param {string} text - Raw pasted email text.
 * @returns {{classification: 'invite'|'rejection'|'unknown', matchedPhrases: string[], phraseStrength: 'strong'|'weak'|null}}
 */
export function classifyEmail(text) {
  if (!text) return { classification: 'unknown', matchedPhrases: [], phraseStrength: null };
  const lower = text.toLowerCase().replaceAll('\u2019', "'");
  const stated = lower.replace(CONDITIONAL_REFUSAL, '');
  const strongMatches = REJECTION_PHRASES_STRONG.filter(p => stated.includes(p));
  const weakMatches = REJECTION_PHRASES_WEAK.filter(p => lower.includes(p));
  const isStrongRejection = strongMatches.length > 0;
  const isRejection = isStrongRejection || weakMatches.length >= 2;
  if (isRejection) {
    return {
      classification: 'rejection',
      matchedPhrases: [...strongMatches, ...weakMatches],
      phraseStrength: isStrongRejection ? 'strong' : 'weak',
    };
  }

  const invitePhrases = invitePhrasesIn(text);
  const strongInviteMatches = INVITE_PHRASES_STRONG.filter(p => invitePhrases.has(p));
  const weakInviteMatches = INVITE_PHRASES_WEAK.filter(p => invitePhrases.has(p));
  const isStrongInvite = strongInviteMatches.length > 0;
  const isInvite = isStrongInvite || weakInviteMatches.length > 0;
  if (isInvite) {
    return {
      classification: 'invite',
      matchedPhrases: [...strongInviteMatches, ...weakInviteMatches],
      phraseStrength: isStrongInvite ? 'strong' : 'weak',
    };
  }

  return { classification: 'unknown', matchedPhrases: [], phraseStrength: null };
}

// --- Interview constraints (#5732) ---

// Phrase matching only (zero-token, no network). Each detector is deliberately
// narrow: "silence stays silence" -- a constraint is reported only when the
// invite says it. Keys are stable; the tag form `[constraint:<key>]` mirrors
// the `[process-friction]` convention parsed by process-quality.mjs.
// A duration counts as the interview's length only when the text ties it to the
// interview: a length verb or noun right before it ("lasts 30 minutes", "plan for
// 45 minutes", "Duration: 30 minutes"), an adjective form ("a 45-minute interview",
// "30 minutes long"), or a bracketed length ("(30 minutes)"). Other intervals --
// "join 10 minutes early", "reply within 24 hours", "starts 30 minutes after the
// assessment" -- have no such tie, so they never suppress length-not-stated.
const LENGTH_CONTEXT = /\b(?:last|lasts|lasting|take|takes|taking|run|runs|running|duration|length|scheduled for|set for|plan for|allow|allot|allocate|expect|approximately|about|around|up to|for)\b[^.\n]{0,25}?\b\d+(?:\.\d+)?\s*[-–]?\s*(?:minutes?|mins?|hours?|hrs?)\b/i;
const LENGTH_ADJECTIVE = /\b\d+(?:\.\d+)?\s*[-–]?\s*(?:minutes?|mins?|hours?|hrs?)\s*[-–]?\s*(?:long\b|(?:interview|call|conversation|session|meeting|chat|screen|screening|assessment)\b)/i;
const LENGTH_BRACKETED = /\(\s*\d+(?:\.\d+)?\s*[-–]?\s*(?:minutes?|mins?|hours?|hrs?)\s*\)/i;
const LENGTH_NAMED = /\b(?:half|one|an)[-\s]hour\b/i;
function statesDuration(text) {
  // "The interview will be 30 minutes": an interview noun + copula + duration.
  const copula = /\b(?:interview|call|conversation|session|meeting|chat|screen|screening|assessment)\s+(?:will\s+be|would\s+be|should\s+be|is|runs?)\s+(?:about\s+|around\s+|approximately\s+)?\d+(?:\.\d+)?\s*[-–]?\s*(?:minutes?|mins?|hours?|hrs?)\b/i;
  return LENGTH_CONTEXT.test(text) || LENGTH_ADJECTIVE.test(text) || LENGTH_BRACKETED.test(text) || LENGTH_NAMED.test(text) || copula.test(text);
}

const NAME = "[\\p{Lu}][\\p{L}'.-]*(?:\\s+[\\p{Lu}][\\p{L}'.-]*){0,3}";
const DASH = "\\s*[-\\u2013\\u2014,]\\s*";
// "with Jordan Reyes - Director of X and Sam Ito - Manager of Y"
const PANEL_LINE = new RegExp(`\\bwith\\s+(${NAME}${DASH}[^\\n]+)`, 'u');
const PANEL_SPLIT = new RegExp(`\\s+and\\s+(?=${NAME}${DASH})`, 'u');
const PANEL_DASH = new RegExp(DASH, 'u');

const CONSTRAINT_DETECTORS = [
  // The prohibition must sit in the same sentence as the AI-tool mention.
  { key: 'no-ai', test: t => /\b(?:ai|artificial intelligence|chatgpt|copilot|generative)\b[^.\n]{0,120}\b(?:not (?:be )?(?:permitted|allowed)|(?<!\bnot\s)(?<!n't\s)(?<!\bno longer\s)(?:prohibited|forbidden)|not be used)\b/i.test(t)
      || /\b(?:not (?:be )?(?:permitted|allowed)|prohibited|forbidden|may not use|do not use|must not use)\b[^.\n]{0,80}\b(?:ai|artificial intelligence|chatgpt|copilot)\b/i.test(t) },
  { key: 'recorded', test: t => /\b(?:will|may) be (?:audio[- ]?|video[- ]?)?recorded\b|\bwe (?:will|may) record\b|\bthis (?:interview|call|session|meeting) is (?:being )?recorded\b/i.test(t) },
  { key: 'no-recording', test: t => /\b(?:recording|recordings)\b[^.\n]{0,60}\b(?:not (?:be )?(?:permitted|allowed)|prohibited)\b|\b(?:do not|don't|may not|must not) (?:record|screenshot)\b|\bno recording\b/i.test(t) },
  { key: 'camera-required', test: t => /\bcamera\b[^.\n]{0,40}\b(?:(?<!\bnot\s)(?<!n't\s)(?<!\bno longer\s)(?:required|mandatory)|must be on|on throughout)\b|\b(?:required|must|please) (?:to )?(?:have|keep|turn on|enable)\b[^.\n]{0,30}\b(?:camera|video on)\b|\bvideo (?:must be|required)\b/i.test(t) },
  { key: 'test-link', test: t => /\b(?:test|check|try)\b[^.\n]{0,40}\b(?:link|connection|audio|video|setup)\b[^.\n]{0,40}\b(?:before(?:hand)?|ahead of|in advance|prior to)\b/i.test(t) },
  { key: 'id-required', test: t => /\b(?:photo |government[- ]issued |valid )?(?:id|identification)\b[^.\n]{0,40}\b(?:(?<!\bnot\s)(?<!n't\s)(?<!\bno longer\s)required|must|will be (?:checked|verified|requested))\b|\b(?:bring|have|present|show)\b[^.\n]{0,40}\b(?:photo id|government[- ]issued id|identification)\b/i.test(t) },
];

// Untitled list: "with Jordan Reyes and Sam Ito" / "with A B, C D and E F".
// Product and platform words are not interviewers.
const PANEL_UNTITLED = new RegExp(`\\bwith\\s+(${NAME}(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*&\\s*)${NAME}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*&\\s*)${NAME})*)`, 'u');
const NOT_A_PERSON = /\b(?:teams|zoom|google|meet|microsoft|webex|skype|outlook|calendar|link|phone|video|camera|team|hr|recruiter|us|me)\b/i;
function extractPanel(text) {
  const m = text.match(PANEL_LINE);
  if (m) {
    const people = m[1].replace(/[.\s]+$/, '').split(PANEL_SPLIT).map(p => p.trim()).filter(Boolean);
    if (people.length >= 2) return people.map(p => p.split(PANEL_DASH)[0].trim());
  }
  const u = text.match(PANEL_UNTITLED);
  if (!u) return null;
  const names = u[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*/).map(n => n.replace(/[.\s]+$/, '').trim()).filter(Boolean);
  if (names.length < 2 || names.some(n => NOT_A_PERSON.test(n))) return null;
  return names;
}

/**
 * Extract the interview's rules from pasted invite text by phrase matching.
 * Returns an array of `{key, tag, detail?}` in a fixed order. Keys: no-ai,
 * recorded, no-recording, camera-required, test-link, id-required, panel
 * (detail = names), length-not-stated. Empty/non-string input returns [];
 * `length-not-stated` is only added when the text is non-empty and reads like
 * an invite (so unrelated text does not gain a spurious constraint).
 *
 * @param {string} text
 * @param {{classification?: string}} [options] - the caller's final classification
 *   (analyzeInvite's evidence pass can promote an email to `invite`); defaults to classifyEmail's.
 * @returns {Array<{key: string, tag: string, detail?: string}>}
 */
export function extractConstraints(text, options = {}) {
  if (!text || typeof text !== 'string') return [];
  const out = [];
  const add = (key, detail) => out.push({ key, tag: `[constraint:${key}]`, ...(detail ? { detail } : {}) });
  for (const { key, test } of CONSTRAINT_DETECTORS) if (test(text)) add(key);
  const panel = extractPanel(text);
  if (panel) add('panel', panel.join('; '));
  const classification = options.classification ?? classifyEmail(text).classification;
  if (classification === 'invite' && !statesDuration(text)) add('length-not-stated');
  return out;
}

// --- Tracker loading ---
function loadTracker(appsFile = APPS_FILE) {
  if (!existsSync(appsFile)) return [];
  const content = readFileSync(appsFile, 'utf-8');
  const lines = content.split('\n');
  const colmap = resolveColumns(lines);
  const entries = [];
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (row) entries.push(row);
  }
  return entries;
}

/**
 * Core matcher: given extracted invite signals and a list of tracker rows,
 * return ranked candidates. Exported so tests can drive it directly against
 * fixture rows without touching the real tracker file.
 *
 * @param {{company: string|null, date: string|null, reqId: string|null}} signals
 * @param {Array<object>} trackerRows - Rows from parseTrackerRow().
 * @returns {Array<object>} Ranked candidates, highest confidence first.
 */
export function matchInvite(signals, trackerRows) {
  if (!signals || !signals.company || !Array.isArray(trackerRows)) return [];

  const targetKey = normalizeCompanyName(signals.company);
  if (!targetKey) return [];
  const targetCjkForm = extractCjkLegalForms(signals.company);
  const reqId = signals.reqId?.toLowerCase();

  const scored = [];
  for (const row of trackerRows) {
    if (targetCjkForm) {
      const rowCjkForm = extractCjkLegalForms(row.company);
      if (rowCjkForm && rowCjkForm !== targetCjkForm) continue;
    }
    const rowKey = normalizeCompanyName(row.company);
    const nameScore = companySimilarity(targetKey, rowKey);
    if (nameScore <= 0) continue;

    let confidence = nameScore;

    // A req/job ID appearing in the row's notes is a near-certain match —
    // boost it above any name-only match (including another exact name
    // match without the req ID). Match the whole ID token, so JR1234 cannot
    // also boost a different requisition JR12345 or JR1234-A. Preserve the
    // shared parser's explicit glued labels (req_JR1234, reqJR1234), but require the
    // whole suffix. A bare JR1234 is an ID, not a label for numeric ID 1234;
    // after a separate label, REQ-1234 is itself the ID, not another label.
    // Compared case-insensitively: the invite
    // and the notes may case the same ID differently ("jr12352" vs
    // "JR12352"). matchConfidence is a ranking score, not a probability,
    // so it's intentionally allowed to exceed 1 here.
    if (reqId && row.notes
      && row.notes.toLowerCase().split(/[^a-z0-9_-]+/)
        .filter(token => /[a-z0-9]/.test(token)).some((token, index, tokens) =>
        token === reqId || (!/^(?:(?:requisition|req|job(?:id)?|posting(?:id)?|ref(?:erence)?|jr|id)[_-]*|r_[_-]*)$/.test(tokens[index - 1] || '')
          && /^(?:(?:requisition|req|job(?:id)?|posting(?:id)?|ref(?:erence)?)[_-]?|r_)/.test(token)
          && token.endsWith(reqId) && extractReqNumber(token)?.toLowerCase() === reqId))) {
      confidence += 0.5;
    }

    // Prefer rows in an active/actionable status over closed-out ones when
    // the same company has multiple tracker entries.
    const statusRank = STATUS_PRIORITY[normalizeStatusKey(row.status)] ?? 8;
    confidence += (7 - Math.min(statusRank, 7)) * 0.01; // tiny tiebreaker, never dominates nameScore

    scored.push({
      appNumber: row.num,
      company: row.company,
      role: row.role,
      status: row.status,
      date: row.date,
      matchConfidence: Math.round(confidence * 1000) / 1000,
      // Raw company-name similarity (1 == exact/confirmed match), separate
      // from matchConfidence — the reqId boost or status tiebreaker can push
      // matchConfidence above 1 for a fuzzy (non-exact) name match, so
      // matchConfidence alone can't answer "was this an exact company-name
      // match". The --apply sole-candidate confidence gate needs that exact
      // answer (#2100 CodeRabbit review, see selectApplyTarget()).
      nameScore,
    });
  }

  scored.sort((a, b) => b.matchConfidence - a.matchConfidence);
  return scored;
}

// --- Pre-interview clarification draft (#6092) ---

// Locale-keyed so a market mode can add its own wording later; English only for
// now. Placeholders are literal bracketed text the candidate fills in.
const CLARIFICATION_TEMPLATES = {
  en: {
    subject: (company, role) => `Questions ahead of the ${role} interview at ${company}`,
    greeting: name => (name ? `Hello ${name},` : 'Hello,'),
    intro: (company, role) =>
      `Thank you for the invitation to interview for the ${role} position at ${company}. I am looking forward to it, and I would like to prepare well. Could you share a few details beforehand?`,
    questions: [
      'Who does this role report to?',
      'What are the main deliverables expected in the first three months?',
      'Is the posting the full scope of the role, or are there responsibilities beyond what it lists?',
    ],
    closing: 'Thank you, and I look forward to speaking with you.',
    signoff: 'Best regards,\n[Your name]',
  },
};
const PLACEHOLDER_COMPANY = '[company]';
const PLACEHOLDER_ROLE = '[role]';

const REPORTING_LINE_STATED = /\b(?:reports?\s+(?:directly\s+)?to|reporting\s+(?:line|to|structure)|you\s+will\s+report|will\s+report\s+to)\b/i;
const DELIVERABLES_STATED = /\b(?:deliverables?|first\s+(?:three|3|90|ninety)\s+(?:months?|days?)|first\s+(?:quarter|90\s*days)|key\s+responsibilities|responsibilities\s+(?:include|are)|you\s+will\s+be\s+responsible)\b/i;

// Text that came from the invite is untrusted: only ever let a short, plain
// name through, never anything carrying a link, address, or line break.
function safeName(value, maxLen) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v.length > maxLen) return null;
  if (!/^[\p{L}][\p{L}0-9 '&.,-]*$/u.test(v)) return null;
  if (/https?|www\.|@/i.test(v)) return null;
  return v;
}

// Tracker cells are the user's own data, so they get a wider allowlist than
// invite-derived text (parentheses, slashes, digits, combining marks), with the
// same hard stops: length, control characters, links and addresses.
const TRACKER_NAME_RE = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} '&.,()+\/#:;\u{2019}\u{2013}\u{2014}-]*$/u;
function safeTrackerName(value, maxLen) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v.length > maxLen) return null;
  if (/[\p{Cc}\u{2028}\u{2029}]/u.test(v)) return null;
  if (!TRACKER_NAME_RE.test(v) || /https?|www\.|@/i.test(v)) return null;
  return v;
}

// A contact name is used only when the invite names one in a place a sender
// belongs: a From: line, or a sign-off followed by a name line. First name only.
function extractContactName(text) {
  const NAME_ONLY = /^[\p{Lu}][\p{L}'.-]*(?:\s+[\p{Lu}][\p{L}'.-]*){0,2}$/u;
  // Sender labels that name a team or organisation, not a person. Deliberately
  // not NOT_A_PERSON, whose "link" would reject real surnames.
  const NOT_A_CONTACT = /\b(?:careers?|recruit(?:er|ers|ing|ment)|talent|hiring|resources|team|support|notifications?|hr|staffing)\b/i;
  const firstName = raw => {
    const t = raw.trim();
    if (!NAME_ONLY.test(t) || NOT_A_CONTACT.test(t)) return null;
    return safeName(t, 40)?.split(/\s+/)[0] ?? null;
  };
  const from = text.match(/^\s*from\s*:\s*([^\n<]+?)\s*(?:<[^>\n]*>)?\s*$/im);
  const fromName = from ? firstName(from[1]) : null;
  if (fromName) return fromName;
  // A rejected From: label (e.g. a team) falls through to the sign-off.
  const sign = text.match(/\n\s*(?:best(?: regards)?|kind regards|regards|thanks|thank you|sincerely|cheers)\s*,?\s*\n\s*([^\n]+)\s*(?:\n|$)/i);
  return sign ? firstName(sign[1]) : null;
}

// The report cell is a markdown link; resolve it against each root in turn.
// Reads only local .md files that stay inside one of those roots.
function readReportHeader(reportCell, roots) {
  const href = typeof reportCell === 'string' ? reportCell.match(/\]\(([^)\s]+)\)/)?.[1] : null;
  if (!href || !href.toLowerCase().endsWith('.md') || /^[a-z]+:/i.test(href)) return '';
  for (const root of roots) {
    const full = resolve(root, href);
    const rel = relative(root, full);
    if (rel.startsWith('..') || isAbsolute(rel)) continue;
    try {
      if (existsSync(full)) return readFileSync(full, 'utf-8').split('\n').slice(0, 40).join('\n');
    } catch { /* unreadable report: treat as no record */ }
  }
  return '';
}

/**
 * Build the pre-interview clarification email draft (subject + body) for an
 * invite-classified analysis. Pure and offline: reads only the analysis, the
 * invite text, and (optionally) the matched row's report header. Never sends.
 *
 * Company/role come from the tracker row only when exactly one candidate
 * matched with an exact company-name match; otherwise the role is left as a
 * `[role]` placeholder rather than guessed.
 *
 * @param {object} analysis - Result of analyzeInvite (before clarificationDraft is added).
 * @param {string} text - The pasted invite text.
 * @param {{row?: object|null, readReport?: (row: object) => string, lang?: string}} [options]
 * @returns {{subject: string|null, body: string|null, skipped: boolean, skipReason: string|null}|null}
 */
export function buildClarificationDraft(analysis, text, options = {}) {
  if (!analysis || analysis.classification !== 'invite') return null;
  const tpl = CLARIFICATION_TEMPLATES[options.lang] || CLARIFICATION_TEMPLATES.en;
  const skip = reason => ({ subject: null, body: null, skipped: true, skipReason: reason });
  const invite = typeof text === 'string' ? text : '';

  if (analysis.refusedCall) return skip('the email says no to a call');

  const candidates = analysis.candidates || [];
  const confident = candidates.length === 1 && candidates[0].nameScore === 1 ? candidates[0] : null;

  if (confident && options.row) {
    const row = options.row;
    if (REPORTING_LINE_STATED.test(row.notes || '')) {
      return skip(`tracker row #${row.num} notes already record a reporting line`);
    }
    const header = options.readReport ? options.readReport(row) : '';
    if (REPORTING_LINE_STATED.test(header)) {
      return skip(`report for tracker row #${row.num} already records a reporting line`);
    }
  }
  if (REPORTING_LINE_STATED.test(invite) && DELIVERABLES_STATED.test(invite)) {
    return skip('the invite already states the reporting line and deliverables');
  }

  let company = null;
  let role = null;
  if (confident) {
    company = safeTrackerName(confident.company, 60);
    role = safeTrackerName(confident.role, 80);
  } else {
    // No tracker fallback outside an exact single match.
    company = safeName(analysis.signals?.company, 60);
  }
  company = company || PLACEHOLDER_COMPANY;
  role = role || PLACEHOLDER_ROLE;

  const lines = [
    tpl.greeting(extractContactName(invite)), '',
    tpl.intro(company, role), '',
    ...tpl.questions.map((q, i) => `${i + 1}. ${q}`), '',
    tpl.closing, '',
    tpl.signoff,
  ];
  return { subject: tpl.subject(company, role), body: lines.join('\n'), skipped: false, skipReason: null };
}

// Why an application needs confirming (`needsConfirmation`): the email names another
// company as the one applied to, or the application was found only in plain characters.
function mayBeAnother(result) {
  if (!result.otherCompany) return 'The email has special characters, such as a curly apostrophe or a no-break hyphen, and may be about another company.';
  // The name comes from the email, so only a plain one is shown. It may open with a digit ("3M").
  const name = safeName(result.otherCompany.replace(/^\d+-?/, ''), 60) && result.otherCompany;
  return `The email may be about another company${name ? `: it also names "${name}"` : ''}.`
    + (result.refusedCall ? ` It also says no to a call: "${result.refusedCall}"` : '');
}

/**
 * End-to-end: parse invite text, load the tracker, return ranked candidates
 * plus the signals that were extracted (so the caller/CLI can show what was
 * understood from the email, not just the result). `needsConfirmation: true` is
 * added when the application was found only in plain characters, or when the
 * email names another company as the one applied to (`otherCompany`).
 *
 * @param {string} text - Raw invite/rejection email text.
 * @param {Array<object>} [trackerRows] - Injectable for tests; defaults to loadTracker().
 * @param {{clarificationDraft?: boolean, readReport?: (row: object) => string}} [options] - clarificationDraft:false suppresses the draft (`--no-clarification-draft`); readReport is injectable for tests.
 * @returns {{signals: object, classification: 'invite'|'rejection'|'unknown', matchedPhrases: string[], phraseStrength: 'strong'|'weak'|null, candidates: Array<object>, constraints: Array<{key: string, tag: string, detail?: string}>, clarificationDraft: object|null, refusedCall: string|null}}
 *   refusedCall: in an invite, the sentence that says no to a call.
 */
export function analyzeInvite(text, trackerRows = null, options = {}) {
  const company = extractCompany(text);
  const signals = {
    company,
    date: extractDate(text),
    reqId: extractReqId(text),
    platform: extractPlatform(text),
    // Additive field (#2673) — does not change the shape of any existing
    // key above, so existing callers reading `signals.platform` etc. are
    // unaffected.
    isAIInterviewer: isAIInterviewerPlatform(text),
    interviewer: extractInterviewer(text, company),
  };
  const rows = trackerRows ?? loadTracker();
  const candidates = matchInvite(signals, rows);
  // Most name patterns know only the plain apostrophe, hyphen and space, so they
  // miss a company with a typographic one. When the text as written finds no
  // application, read all of it again in plain characters: a refusal can hold such
  // a character too ("decided not to move forward" with a no-break space).
  // The company found that way may only be mentioned in a mail about another one,
  // so --apply does not write to its row without --id.
  const plain = plainTypography(text);
  if (plain !== text && !candidates.length) {
    const again = analyzeInvite(plain, rows, options);
    if (again.candidates.length) {
      // The draft names only what the text as written says, not the application found.
      const clarificationDraft = again.clarificationDraft
        && buildClarificationDraft({ classification: again.classification, signals }, text);
      return { ...again, clarificationDraft, needsConfirmation: true };
    }
    if (!company) return again;
  }
  // The company read above may only be mentioned ("we know your interview with Acme
  // is still open") in an email about an application somewhere else.
  const otherCompany = candidates.length
    ? otherCompanyAppliedTo(plain, [company, ...candidates.map((c) => c.company)], candidates.map((c) => c.role))
    : null;
  const phrases = classifyEmail(text);
  const { matchedPhrases, phraseStrength } = phrases;
  // Evidence pass (#6167): a calendar invite, a booking link or a proposed time
  // makes an invite of text the phrase list missed, and receipt or process
  // wording with no such signal ("if there is a match, we will invite you")
  // stops a confirmation reading as one. A rejection stays a rejection.
  // A pasted email often keeps its headers: the Subject line is evidence too.
  const subject = (String(text || '').match(/^[ \t]*(?:subject|betreff|тема)[ \t]*:[ \t]*(.+)$/im) || [])[1] || '';
  // The evidence pass reads this module's invite phrases for refusals too: a
  // body that refuses the interview and invites nowhere else stays a refusal,
  // whatever the subject or calendar markers promote ("Subject: Invitation to
  // interview" over "we have decided not to move you forward to the next round").
  const body = String(text || '');
  const evidence = inviteEvidence({ subject: subject.trim(), text: body, refusalHits: invitePhraseHits(body) });
  let classification = phrases.classification;
  if (classification !== 'rejection') {
    if (evidence.invite) classification = 'invite';
    else if (classification === 'invite' && (evidence.receipt || evidence.calledOff)) classification = 'unknown';
  }
  // Additive (#5732): top-level so every existing key keeps its shape. Read after
  // the evidence pass, so a promoted invite still gets length-not-stated.
  const constraints = extractConstraints(text, { classification });
  const result = { signals, classification, matchedPhrases, phraseStrength, candidates, constraints };
  const refusedCall = (classification === 'invite' && findRefusedCall(body)) || null;
  // Additive (#6092): appended last so every existing key keeps its position.
  // null unless the text is an invite and the draft was not suppressed.
  let clarificationDraft = null;
  if (options.clarificationDraft !== false) {
    const row = candidates.length === 1 ? rows.find(r => r.num === candidates[0].appNumber) : null;
    // The draft names no company when the email may be about another one.
    clarificationDraft = otherCompany ? buildClarificationDraft({ classification, refusedCall }, text) : buildClarificationDraft({ ...result, refusedCall }, text, {
      row,
      readReport: options.readReport ?? (r => readReportHeader(r.report, [dirname(APPS_FILE), CAREER_OPS])),
    });
  }
  // Additive (#6167): appended last, after clarificationDraft. Then refusedCall.
  return {
    ...result, clarificationDraft, inviteEvidence: evidence, refusedCall,
    ...(otherCompany && { needsConfirmation: true, otherCompany }),
  };
}

/**
 * Advance a single tracker row's status via set-status.mjs as a subprocess
 * — the canonical, locked, atomic write path (#2098, #1960).
 *
 * Never call this on an ambiguous match — the CLI layer below is responsible
 * for confirming a single confident candidate (or an explicit --id) before
 * reaching this function.
 *
 * @param {number} appNumber - Tracker # to update (must be unambiguous).
 * @param {string} newStatus - Target status ('Rejected', 'Interview', etc.).
 * @param {{appsFile?: string, note?: string, expectStatus?: string, expectRow?: string}} [options] - appsFile overrides CAREER_OPS_TRACKER for the child process (tests only).
 * @returns {object} set-status.mjs's own --json result (or its structured error).
 */
export function applyStatusUpdate(appNumber, newStatus, options = {}) {
  const scriptPath = join(CAREER_OPS_CODE_ROOT, 'set-status.mjs');
  const env = options.appsFile ? { ...process.env, CAREER_OPS_TRACKER: options.appsFile } : process.env;
  const cmdArgs = [scriptPath, '--row', String(appNumber), newStatus];
  if (options.expectStatus) cmdArgs.push('--expect-status', options.expectStatus);
  if (options.expectRow) cmdArgs.push('--expect-row', options.expectRow);
  if (options.note !== undefined && options.note !== null && options.note !== '') {
    cmdArgs.push('--note', options.note);
  }
  cmdArgs.push('--json');

  try {
    const out = execFileSync(process.execPath, cmdArgs, {
      encoding: 'utf-8', env,
      // Capture the child's stderr instead of letting execFileSync's default
      // inherit it. set-status.mjs's failWith writes the machine payload to
      // stdout AND an `❌ {message}` line to stderr; inherited, that line
      // printed straight through this function — which by contract returns a
      // structured result and never speaks for itself — into whatever was
      // running it. In the test suite a *passing* assertion therefore emitted
      // `❌ No tracker row with #999`, indistinguishable from a real failure.
      // Nothing is lost: it is the same string as the JSON `error` field the
      // CLI already prints as "Apply FAILED: ...".
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(out);
  } catch (err) {
    // set-status.mjs writes JSON to stdout even on failure when --json is
    // passed (its failWith/failUsage contract) — prefer that structured
    // payload over a raw exception when it is present and parseable.
    if (err.stdout) {
      try { return JSON.parse(err.stdout); } catch { /* fall through */ }
    }
    // failUsage's non-JSON branch (and any hard crash) leaves stderr as the
    // only account of what went wrong; now that it is piped, fold it into the
    // returned error rather than dropping it on the floor.
    const stderr = typeof err.stderr === 'string' ? err.stderr.trim() : '';
    return { error: stderr || err.message, code: 'apply-failed' };
  }
}

/**
 * Advance a single tracker row's status to Rejected, reusing set-status.mjs
 * via applyStatusUpdate() — the canonical, locked, atomic write path (#2098).
 *
 * @param {number} appNumber - Tracker # to update (must be unambiguous).
 * @param {{appsFile?: string}} [options] - appsFile overrides CAREER_OPS_TRACKER for the child process (tests only).
 * @returns {object} set-status.mjs's own --json result (or its structured error).
 */
export function applyRejectionStatus(appNumber, options = {}) {
  return applyStatusUpdate(appNumber, 'Rejected', options);
}

/**
 * Advance a single tracker row's status to Interview, recording the interview
 * date and interviewer in the notes column via applyStatusUpdate() (#2098, #1960).
 *
 * @param {number} appNumber - Tracker # to update (must be unambiguous).
 * @param {object} [signals] - Extracted signals {date, interviewer, ...}.
 * @param {{appsFile?: string, note?: string, expectStatus?: string, expectRow?: string}} [options] - appsFile overrides CAREER_OPS_TRACKER for the child process (tests only).
 * @returns {object} set-status.mjs's own --json result (or its structured error).
 */
export function applyInviteStatus(appNumber, signals = {}, options = {}) {
  const note = options.note !== undefined ? options.note : formatInviteNote(signals);
  return applyStatusUpdate(appNumber, 'Interview', { ...options, note });
}

const CLOSED_STATUSES = new Set(['rejected', 'timeout', 'offline', 'discarded', 'skip']);
const OFFER_STATUSES = new Set(['offer', 'hired']);

/**
 * Decide which (if any) candidate `--apply` should act on, given an
 * `analyzeInvite()` result and an optional `--id` override. Pure decision
 * logic, no I/O — pulled out of the CLI block so tests can drive every
 * branch directly (#2100 CodeRabbit review nitpick: this branch logic had no
 * direct test coverage).
 *
 * An application found only in plain characters, or in an email that names another
 * company as the one applied to (`needsConfirmation`), is never changed without `--id`.
 *
 * The single-candidate auto-select branch additionally requires confidence
 * and safety gates:
 *   - For rejection: requires exact company match (`nameScore === 1`) AND strong
 *     rejection phrase (`phraseStrength === 'strong'`).
 *   - For invite: requires exact company match (`nameScore === 1`) AND strong
 *     invite phrase (`phraseStrength === 'strong'`) AND an actionable (non-closed)
 *     status — closed rows (`Rejected`, `Discarded`, `Skip`) must not be reopened
 *     automatically, requiring an explicit `--id` override (#5016).
 *   - For both: a row at `Offer` or `Hired` keeps its status. The email may be
 *     older than the offer, so changing it takes an explicit `--id`.
 *
 * An invite with a `refusedCall` warning is never applied without `--id`.
 *
 * A sole candidate that clears "one row matched" but not these confidence bars
 * falls back to requiring an explicit `--id`.
 *
 * @param {{candidates: Array<object>, phraseStrength: 'strong'|'weak'|null, classification?: string, refusedCall?: string|null}} result - analyzeInvite() output.
 * @param {number|null} idArg - Parsed --id value, or null if not passed.
 * @returns {{target: object}|{error: string, code: number, candidate?: object, candidates?: Array<object>}}
 */
export function selectApplyTarget(result, idArg) {
  if (idArg !== null) {
    const target = result.candidates.find(c => c.appNumber === idArg);
    if (!target) {
      return {
        error: `invite-match: --id ${idArg} is not among the matched candidates — not applying.`,
        code: 2,
      };
    }
    return { target };
  }

  if (result.candidates.length === 0) {
    return { error: 'invite-match: no matching tracker entries found — not applying.', code: 2 };
  }

  if (result.needsConfirmation) {
    const [found, ...others] = result.candidates;
    if (others.length) {
      return {
        error: `invite-match: found ${result.candidates.length} applications, but nothing was saved. ${mayBeAnother(result)} `
          + 'If it is about one of these, run the same command again and add --id <#>.',
        code: 3,
        candidates: result.candidates,
      };
    }
    const isInvite = result.classification === 'invite';
    return {
      error: `invite-match: found #${found.appNumber} ${found.company} — ${found.role} (${found.status}), but nothing was saved. ${mayBeAnother(result)} `
        + (found.nameScore === 1 ? '' : 'The company names are only similar. ')
        + (result.phraseStrength === 'strong' ? '' : `Check that it really is ${isInvite ? 'an invitation' : 'a rejection'}. `)
        + `If it is about this application, run the same command again and add --id ${found.appNumber} to set it to ${isInvite ? 'Interview' : 'Rejected'}.`,
      code: 2,
      candidate: found,
    };
  }

  if (result.candidates.length === 1) {
    const sole = result.candidates[0];
    const isExactCompanyMatch = sole.nameScore === 1;
    const status = normalizeStatusKey(sole.status);
    const hasOffer = OFFER_STATUSES.has(status);
    const offerNote = hasOffer
      ? `it is at ${sole.status} and would change to ${result.classification === 'invite' ? 'Interview' : 'Rejected'}; `
      : '';
    if (result.classification === 'invite') {
      if (result.refusedCall) {
        return {
          error: `invite-match: this email says no to a call: "${result.refusedCall}" — #${sole.appNumber} is left as it is. `
            + `If an interview is still on, re-run with --id ${sole.appNumber}.`,
          code: 2,
          candidate: sole,
        };
      }
      const isStrongInvite = result.phraseStrength === 'strong';
      const isActionable = Boolean(status && !hasOffer && !CLOSED_STATUSES.has(status));
      if (isExactCompanyMatch && isStrongInvite && isActionable) {
        return { target: sole };
      }
      return {
        error: `invite-match: sole candidate #${sole.appNumber} did not meet the confidence bar for auto-apply `
          + `(exact company match: ${isExactCompanyMatch}, strong invite phrase: ${isStrongInvite}, actionable status: ${isActionable}) — `
          + `${offerNote}re-run with --id ${sole.appNumber} to confirm explicitly.`,
        code: 2,
        candidate: sole,
      };
    }
    const isStrongRejection = result.phraseStrength === 'strong';
    if (isExactCompanyMatch && isStrongRejection && !hasOffer) {
      return { target: sole };
    }
    return {
      error: `invite-match: sole candidate #${sole.appNumber} did not meet the confidence bar for auto-apply `
        + `(exact company match: ${isExactCompanyMatch}, strong rejection phrase: ${isStrongRejection}) — `
        + `${offerNote}re-run with --id ${sole.appNumber} to confirm explicitly.`,
      code: 2,
      candidate: sole,
    };
  }

  return {
    error: `invite-match: ${result.candidates.length} candidates matched — ambiguous, refusing to auto-apply. `
      + `Re-run with --id <#> to disambiguate.`
      + (result.classification === 'invite' && result.refusedCall ? ` This email says no to a call: "${result.refusedCall}" — check first that an interview is still on.` : ''),
    code: 3,
    candidates: result.candidates,
  };
}

// --- Summary mode ---
function printClarificationDraft(draft) {
  if (!draft) return;
  if (draft.skipped) {
    console.log(`  Clarification draft: skipped (${draft.skipReason})\n`);
    return;
  }
  console.log('  Clarification draft (not sent -- review before sending):');
  console.log(`  Subject: ${draft.subject}`);
  for (const line of draft.body.split('\n')) console.log(`    ${line}`);
  console.log('');
}

function printSummary(result) {
  console.log(`\n${'='.repeat(70)}`);
  console.log('  Interview Invite / Rejection Matcher — career-ops');
  console.log(`${'='.repeat(70)}\n`);

  console.log(`  Classification:     ${result.classification}`);
  if (result.refusedCall) {
    console.log(`  WARNING: this email says no to a call: "${result.refusedCall}"`);
    console.log('           Check it before you treat it as an interview.');
  }
  console.log(`  Matched phrase(s):  ${result.matchedPhrases && result.matchedPhrases.length ? result.matchedPhrases.join(', ') : '(none)'}`);
  console.log(`  Extracted company:  ${result.signals.company || '(not found)'}`);
  console.log(`  Extracted date:     ${result.signals.date || '(not found)'}`);
  console.log(`  Extracted req ID:   ${result.signals.reqId || '(not found)'}`);
  console.log(`  Extracted platform: ${result.signals.platform || '(not found)'}`);
  const constraints = result.constraints || [];
  console.log(`  Constraints:        ${constraints.length ? constraints.map(c => c.tag + (c.detail ? ` (${c.detail})` : '')).join(' ') : '(none)'}`);
  if (constraints.some(c => c.key === 'length-not-stated')) {
    console.log('  Length not stated -- mark the calendar block as a guess.');
  }
  if (result.needsConfirmation) console.log(`  Check the company:  ${mayBeAnother(result)}`);
  console.log('');
  printClarificationDraft(result.clarificationDraft);

  if (!result.signals.company) {
    console.log('  Could not find a company name in the invite text — paste more context or check manually.\n');
    return;
  }

  if (result.candidates.length === 0) {
    console.log('  No matching tracker entries found for this company.\n');
    return;
  }

  console.log('  ' + '#'.padEnd(6) + 'Company'.padEnd(20) + 'Role'.padEnd(34) + 'Status'.padEnd(12) + 'Confidence');
  console.log('  ' + '-'.repeat(88));
  for (const c of result.candidates.slice(0, 5)) {
    console.log(
      '  ' +
      String(c.appNumber).padEnd(6) +
      c.company.substring(0, 18).padEnd(20) +
      c.role.substring(0, 32).padEnd(34) +
      c.status.padEnd(12) +
      String(c.matchConfidence)
    );
  }
  console.log('');
}

// --- Self-test ---
function runSelfTest() {
  let pass = 0;
  let fail = 0;
  const check = (cond, label) => {
    if (cond) { pass += 1; } else { fail += 1; console.error(`  FAIL: ${label}`); }
  };

  // Smoke checks across the core pipeline
  check(normalizeCompanyName('Acme Corp.') === 'acme', 'normalizeCompanyName strips corporate suffixes');
  check(extractCompany('Company: Example Industries\nRole: Analyst') === 'Example Industries', 'extractCompany extracts company name');
  check(extractPlatform('Join via Zoom: https://us02web.zoom.us/j/1234567890') === 'Zoom', 'extractPlatform detects Zoom URL');
  check(classifyEmail('Unfortunately, we have decided not to move forward with your application.').classification === 'rejection', 'classifyEmail detects rejection');
  check(classifyEmail('We would like to invite you to schedule your phone screen for next week.').classification === 'invite', 'classifyEmail detects invite');

  const rows = [
    { num: 101, company: 'Example Industries', role: 'Analyst', status: 'Applied', date: '2026-06-01', notes: '' },
  ];
  const fullText = 'Company: Example Industries\nWe would like to invite you to schedule your phone screen.\nInterview scheduled for 2026-07-09\nJoin via Zoom: https://zoom.us/j/1234567890';
  const result = analyzeInvite(fullText, rows);
  check(
    result.signals.company === 'Example Industries' &&
    result.signals.platform === 'Zoom' &&
    result.candidates.length === 1 &&
    result.candidates[0].appNumber === 101 &&
    result.classification === 'invite',
    'analyzeInvite extracts signals and matches candidates end-to-end'
  );

  console.log(`\n  invite-match self-test: ${pass} passed, ${fail} failed\n`);
  process.exit(fail > 0 ? 1 : 0);
}

// --- Run (CLI only; guarded so the module is safely importable for tests) ---
if (isMainModule(import.meta.url)) {
  if (selfTestMode) {
    runSelfTest();
  } else {
    let text;
    if (filePathArg) {
      if (!existsSync(filePathArg)) {
        console.error(`invite-match: file not found: ${filePathArg}`);
        process.exit(1);
      }
      text = readFileSync(filePathArg, 'utf-8');
    } else {
      text = readFileSync(0, 'utf-8'); // stdin
    }

    const trackerRows = loadTracker();
    const result = analyzeInvite(text, trackerRows, { clarificationDraft: !noClarificationDraft });
    // The date --apply writes is read from the text again: from its plain
    // characters when the application needs confirming.
    if (result.needsConfirmation) text = plainTypography(text);

    if (applyMode) {
      if (result.classification !== 'rejection' && result.classification !== 'invite') {
        console.error(`invite-match: --apply requires an interview invite or rejection, but this text classified as "${result.classification}" — not applying.`);
        if (summaryMode) printSummary(result); else console.log(JSON.stringify(result, null, 2));
        process.exit(1);
      }

      const selection = selectApplyTarget(result, idArg);
      if (selection.error) {
        console.error(selection.error);
        if (selection.candidates) {
          // Ambiguous multi-candidate case: the ranked list IS the
          // actionable output (each row's # is what --id expects), so print
          // that instead of the full JSON/summary dump the other refusal
          // branches use.
          for (const c of selection.candidates) {
            console.error(`  #${c.appNumber}\t${c.company}\t${c.role}\t${c.status}\t${c.matchConfidence}`);
          }
        } else if (summaryMode) {
          printSummary(result);
        } else {
          console.log(JSON.stringify(result, null, 2));
        }
        process.exit(selection.code);
      }
      const target = selection.target;

      let applyResult;
      if (result.classification === 'invite') {
        applyResult = applyInviteStatus(target.appNumber, { ...result.signals, date: trackerInterviewDate(result, text) }, {
          expectStatus: target.status,
          expectRow: trackerRowIdentity(trackerRows.find(row => row.num === target.appNumber)),
        });
      } else {
        const matchingRows = trackerRows.filter(row => row.num === target.appNumber);
        applyResult = matchingRows.length === 1
          ? applyRejectionStatus(target.appNumber, {
            // set-status.mjs takes a value that starts with `--` for a missing one.
            expectStatus: target.status.startsWith('--') ? undefined : target.status,
            expectRow: trackerRowIdentity(matchingRows[0]),
          })
          : { error: `#${target.appNumber} is shared by multiple tracker rows; resolve the duplicate before retrying`, code: 'ambiguous' };
      }
      const output = { ...result, applied: applyResult };
      if (summaryMode) {
        printSummary(result);
        console.log(applyResult.error
          ? `  Apply FAILED: ${applyResult.error}\n`
          : `  Applied: #${applyResult.num} ${applyResult.company} — ${applyResult.role}: ${applyResult.oldStatus} → ${applyResult.newStatus}\n`);
      } else {
        console.log(JSON.stringify(output, null, 2));
      }
      process.exit(applyResult.error ? 1 : 0);
    }

    if (summaryMode) {
      printSummary(result);
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
  }
}
