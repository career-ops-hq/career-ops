#!/usr/bin/env node

/**
 * first-glance.mjs — zero-token first look at the pending queue (#1729).
 *
 * An unattended `node scan.mjs` (see #1729) quietly piles URLs
 * into data/pipeline.md; a full evaluation of every one costs tokens. This is
 * the cheap layer in between: it judges each `## Pending` row on TITLE and
 * LOCATION alone — the two fields the scanner already wrote — against the
 * targets in config/profile.yml, and writes a grouped shortlist to
 * data/shortlist.md. Pure Node, no network, no LLM: it never opens a URL,
 * never reads a JD, and leaves data/pipeline.md untouched.
 *
 * Not `modes/triage.md`: that one reads each JD with an LLM and scores it.
 *
 * Buckets (same contract as the prompt in docs/AUTOMATION.md):
 *   ## Worth a look — title clearly matches a primary/secondary target AND
 *                     the location fits (remote, or your city/country).
 *   ## Maybe        — partial title match, adjacent-tier match, or a strong
 *                     title whose location is missing or needs relocation.
 *   ## Skip         — title matches no target role. Location alone never
 *                     sends a row here: a wrong-city false negative is far
 *                     more expensive than an extra Maybe row.
 *
 * Widening the net is a profile edit, not a code change: every entry in
 * target_roles.primary and target_roles.archetypes[].name is a match target,
 * so add title variants there. A target of "Software Engineer" alone sends
 * "Backend Engineer" to Skip: the two share only the generic word "engineer",
 * exactly like "Sales Engineer", and no rule here can tell those apart.
 *
 * Usage:
 *   node first-glance.mjs [--json]
 *   node scan.mjs --first-glance  # same pass, chained after a scan
 *
 * Output: data/shortlist.md (derived, rewritten on every successful run — safe
 * to delete, unless CAREER_OPS_PIPELINE or CAREER_OPS_TRACKER points at it: it is
 * then the inbox or the tracker, and the only copy). `--json` prints the buckets
 * as JSON for scripting instead of the human summary.
 */

import { readFileSync, existsSync, mkdirSync } from 'fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { BASELINE_TOKENS } from './role-matcher.mjs';
import { GENERIC_TITLE_NOUNS, normalizeRoleTitle } from './prescore.mjs';
import { canonicalizeTrackerPath, getCareerOpsRoot, getProfilePath, resolvePipelinePath } from './path-resolver.mjs';
import { lockDirFor } from './pipeline-lock.mjs';
import { writeFileAtomic } from './tracker-utils.mjs';
import { releaseOrWarn, tryAcquireDirLockSync } from './lib/dir-lock.mjs';
import { entryPosting, pipelineEntries, pipelineSection } from './lib/pipeline-md.mjs';
import { loadYaml } from './lib/yaml-document.mjs';
import { foldAccents } from './title-keywords.mjs';
import { hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

// ── Title tokenization ──────────────────────────────────────────────────────

/**
 * Distinct content tokens of a role title, from the normalizer prescore.mjs
 * uses. C++, C#, C, R and R&D are spelled out first: the normalizer strips
 * punctuation and one-letter words, which would leave a "C++ Developer" target
 * as a bare "developer" that matches every developer posting. R&D goes before R,
 * so it is not read as the language.
 *
 * @param {string} title - Raw role title.
 * @param {{foldAcronyms?: boolean}} [options] - False keeps "user experience",
 *   "user interface" and "quality assurance" spelled out.
 * @returns {string[]} Ordered content tokens, without repeats.
 */
export function fitTokens(title, { foldAcronyms = true } = {}) {
  const text = String(title ?? '')
    .replace(/\bc\+\+/gi, 'cpp')
    .replace(/\bc#/gi, 'csharp')
    .replace(/\br\s*&\s*d\b/gi, 'rnd')
    // Not \b, which is ASCII-only and would find a bare "R" in "Régisseur".
    .replace(/(?<![\p{L}\p{M}\p{N}])[cr](?![\p{L}\p{M}\p{N}])/giu, letter => `${letter.toLowerCase()}lang`);
  return [...new Set(normalizeRoleTitle(text, { foldAcronyms }).tokens)];
}

// ── Pending-queue parsing ───────────────────────────────────────────────────

const LABELED_RE = /^(?:posted|trust|yrs|note|rank):/i;

/**
 * The open rows of the Pending section. An indented row still counts: here it
 * is a posting to look at, not a dedup key.
 *
 * @param {string} text - Full pipeline.md content.
 * @returns {{url:string,company:string,title:string,location:string,posted:string}[]} Rows in file order.
 */
export function parsePendingRows(text) {
  const rows = [];
  for (const entry of pipelineEntries(String(text ?? '').replace(/^\uFEFF/, ''))) {
    if (entry.section !== 'pending' || entry.checked) continue;
    const posting = entryPosting({ ...entry, indented: false });
    if (!posting) continue;
    // On a short row a labeled segment sits where the company or title would be.
    const [company, title] = [posting.company, posting.role].map(c => (LABELED_RE.test(c) ? '' : c));
    const posted = entry.cells.find(c => /^posted:/i.test(c))?.replace(/^posted:\s*/i, '') ?? '';
    rows.push({ url: posting.url, company, title, location: posting.location, posted });
  }
  return rows;
}

// ── Profile targets and location preferences ─────────────────────────────────

const FIT_TIERS = new Set(['primary', 'secondary', 'adjacent']);

/**
 * Collect match targets from the profile: every target_roles.primary entry
 * (fit=primary) and every archetype name (its own fit tier, defaulting to
 * secondary when absent/unknown).
 *
 * @param {object} profile - Parsed config/profile.yml.
 * @returns {{title:string, fit:'primary'|'secondary'|'adjacent'}[]}
 */
export function loadTargets(profile) {
  const targets = [];
  // Array.isArray guards: a scalar `primary:` would be iterated char by char,
  // a mapping `archetypes:` would throw. Both fall through to the clear
  // no-targets error instead.
  const primary = profile?.target_roles?.primary;
  for (const title of Array.isArray(primary) ? primary : []) {
    if (typeof title === 'string' && title.trim()) targets.push({ title: title.trim(), fit: 'primary' });
  }
  const archetypes = profile?.target_roles?.archetypes;
  for (const archetype of Array.isArray(archetypes) ? archetypes : []) {
    const name = archetype?.name;
    if (typeof name !== 'string' || !name.trim()) continue;
    const fit = FIT_TIERS.has(archetype?.fit) ? archetype.fit : 'secondary';
    targets.push({ title: name.trim(), fit });
  }
  return targets;
}

/**
 * Location needles from the profile: location.city, location.country, and the
 * comma-separated parts of candidate.location, minus two-letter codes there: the
 * "CA" of "San Francisco, CA" is also Canada, and "IN" is a word. Matched with
 * word boundaries so a short country like "US" never fires inside "Austin".
 *
 * @param {object} profile - Parsed config/profile.yml.
 * @returns {RegExp[]} Case-insensitive word-bounded matchers.
 */
export function loadLocationNeedles(profile) {
  const raw = [
    profile?.location?.city,
    profile?.location?.country,
    ...String(profile?.candidate?.location ?? '').split(',').filter(part => !/^[a-z]{2}$/i.test(part.trim())),
  ];
  const needles = new Set();
  for (const part of raw) {
    const s = String(part ?? '').trim();
    // Fold before measuring, as foldPlaceName in scan.mjs does: a needle of
    // only combining marks folds to "" and would match every location, and an
    // accented single letter folds to one letter. NFC recomposes so kana stay
    // whole and a voiced kana cannot match its unvoiced spelling.
    const folded = foldAccents(s.toLowerCase()).normalize('NFC');
    if (folded.length >= 2) needles.add(folded);
  }
  // Not \b, which is ASCII-only and never matches next to a letter like "Ł";
  // \p{M} keeps a combining mark from splitting a word.
  return [...needles].map(n => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{M}\\p{N}])`, 'iu'));
}

// ── Scoring ─────────────────────────────────────────────────────────────────

const LEVEL_RANK = { strong: 2, partial: 1, none: 0 };
const FIT_RANK = { primary: 3, secondary: 2, adjacent: 1 };

// Neither shared list has "engineering", so "Operations Engineering Manager"
// would otherwise count as specific overlap with "Software Engineering Manager".
const isSpecific = (token, generic) => token !== 'engineering' && !generic.has(token);

/**
 * Judge how well a posting title fits the user's targets. Coverage is the
 * fraction of a target's content tokens present in the posting title:
 *   strong  — every target token, or >= 2/3 of them including one outside
 *             BASELINE_TOKENS
 *   partial — over 1/2, or one shared token outside GENERIC_TITLE_NOUNS (the
 *             shorter list: a shared "backend" is worth a glance, not a strong match)
 *   none    — overlap is absent or purely generic ("engineer", "manager"...)
 *
 * Titles are compared with QA/UX/UI folded and again spelled out, and the better
 * result wins. Spelled out, only full coverage is strong: "User Interface
 * Designer" has 2/3 of "User Experience Designer" and is another job.
 *
 * @param {string} title - Posting title from the pending row.
 * @param {{title:string, fit:string}[]} targets - From loadTargets().
 * @returns {{level:'strong'|'partial'|'none', fit?:string, matched?:string}}
 */
export function matchTitle(title, targets) {
  const forms = [true, false].map(foldAcronyms => ({ foldAcronyms, posting: new Set(fitTokens(title, { foldAcronyms })) }));

  let best = { level: 'none' };
  let bestScore = -1;
  for (const target of targets) for (const { foldAcronyms, posting } of forms) {
    const targetTokens = fitTokens(target.title, { foldAcronyms });
    if (targetTokens.length === 0) continue;

    const overlap = targetTokens.filter(t => posting.has(t));
    const coverage = overlap.length / targetTokens.length;

    let level = 'none';
    if (coverage === 1 || (foldAcronyms && coverage >= 2 / 3 && overlap.some(t => isSpecific(t, BASELINE_TOKENS)))) level = 'strong';
    else if (coverage > 0.5 || overlap.some(t => isSpecific(t, GENERIC_TITLE_NOUNS))) level = 'partial';
    if (level === 'none') continue;

    const score = LEVEL_RANK[level] * 100 + FIT_RANK[target.fit] * 10 + coverage;
    if (score > bestScore) {
      bestScore = score;
      best = { level, fit: target.fit, matched: target.title };
    }
  }
  return best;
}

const REMOTE_RE = /\b(remote|anywhere|worldwide|distributed|wfh)\b|work from home/i;
const NOT_REMOTE_RE = /\b(?:non|not|no)[\s-]+remote\b/gi;

/**
 * Assess a posting location against the profile needles. Remote always fits,
 * "Remote - Germany" included: demoting by country would need an alias table,
 * since "Remote, US" does not contain a profile's "United States".
 *
 * @param {string} location - Location cell from the pending row (may be '').
 * @param {RegExp[]} needles - From loadLocationNeedles().
 * @returns {{status:'fit'|'unknown'|'mismatch', label:string}}
 */
export function assessLocation(location, needles) {
  const label = String(location ?? '').trim();
  if (!label) return { status: 'unknown', label };
  // Both tests: a profile location of "Remote" is a needle too.
  const place = label.replace (NOT_REMOTE_RE, ' ');
  if (REMOTE_RE.test(place)) return { status: 'fit', label };
  const folded = foldAccents(place.toLowerCase()).normalize('NFC');
  if (needles.some(re => re.test(folded))) return { status: 'fit', label };
  return { status: 'mismatch', label };
}

/**
 * Assign the bucket. Only an off-target title reaches skip — a location
 * mismatch demotes to maybe, never further (relocation/remote is a judgment
 * call this pass must not make).
 *
 * @param {{level:string, fit?:string}} titleMatch - From matchTitle().
 * @param {{status:string}} loc - From assessLocation().
 * @returns {'worth'|'maybe'|'skip'}
 */
export function bucketFor(titleMatch, loc) {
  if (titleMatch.level === 'none') return 'skip';
  if (
    titleMatch.level === 'strong' &&
    (titleMatch.fit === 'primary' || titleMatch.fit === 'secondary') &&
    loc.status === 'fit'
  ) return 'worth';
  return 'maybe';
}

// ── Shortlist rendering ────────────────────────────────────────────────────────

// One column of the shortlist line. Pipeline fields are third-party data:
// strip control chars, collapse the separators this file gives meaning to,
// and cap the length so a hostile title can't flood the shortlist. The URL is
// not capped: a shortened one no longer opens the posting.
function cleanField(value, max = 120) {
  const s = String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function reasonFor(row, titleMatch, loc) {
  if (!row.title) return 'no title on row (pasted URL?) — needs a look';
  if (titleMatch.level === 'none') return 'title matches no target role';
  const parts = [`title ≈ “${cleanField(titleMatch.matched, 60)}” (${titleMatch.fit})`];
  if (loc.status === 'fit') parts.push(`location fits (${cleanField(loc.label, 40)})`);
  else if (loc.status === 'unknown') parts.push('no location on row');
  else parts.push(`location ${cleanField(loc.label, 40)} — needs relocation/remote`);
  return parts.join('; ');
}

function shortlistLine(entry) {
  const company = cleanField(entry.row.company) || '—';
  const title = cleanField(entry.row.title) || '(no title)';
  const posted = entry.row.posted ? ` (posted: ${cleanField(entry.row.posted, 20)})` : '';
  return `- ${company} — ${title} — ${entry.reason}${posted}  ${cleanField(entry.row.url, Infinity)}`;
}

// Newest posted first; rows without a posted date keep file order at the end.
function byPostedDesc(a, b) {
  const pa = a.row.posted || '';
  const pb = b.row.posted || '';
  if (pa && pb) return pa < pb ? 1 : pa > pb ? -1 : a.index - b.index;
  if (pa) return -1;
  if (pb) return 1;
  return a.index - b.index;
}

const BUCKET_HEADINGS = { worth: 'Worth a look', maybe: 'Maybe', skip: 'Skip' };
const SHORTLIST_START_RE = new RegExp(`^(?:# Shortlist|## ${BUCKET_HEADINGS.worth})(?!\\S)`);

// A file this pass may replace: it opens like a shortlist (this script's title,
// or the first heading of the prompt in docs/AUTOMATION.md) and has no inbox
// section, which a scan adds when a lane's inbox points at the shortlist.
function isShortlist(text) {
  const content = text.replace(/^\uFEFF/, '').trimStart();
  const lines = content.split('\n');
  return SHORTLIST_START_RE.test(content) && !pipelineSection(lines, 'pending') && !pipelineSection(lines, 'processed');
}

// Relative inside the data root, absolute outside it.
function displayPath(path, root) {
  const absolute = resolve(path);
  const rel = relative(root, absolute);
  return rel.startsWith('..') || isAbsolute(rel) ? absolute : rel.split(sep).join('/');
}

function formatShortlist(buckets, generatedAt, total, source) {
  const lines = [
    '# Shortlist — first glance at pending postings',
    '',
    `Generated by \`node first-glance.mjs\` on ${generatedAt} — ${total} pending row(s) judged`,
    'on title + location only. No JD was read and no tokens were spent.',
    'Derived file: rewritten on every successful run. Safe to delete, unless',
    '`CAREER_OPS_PIPELINE` or `CAREER_OPS_TRACKER` points here: it is then your',
    'inbox or your applications tracker, and the only copy.',
    '',
    `Inbox: \`${source.pipeline}\``,
    `Profile: \`${source.profile}\``,
    '',
    'Next: paste the inbox row of each "Worth a look" posting you like into',
    '`/career-ops`. For a `local:` row, add the text of the file it names.',
    'Then mark the row `- [x]` in the inbox, or it stays pending.',
    '`/career-ops pipeline` evaluates every pending row, not only those.',
  ];
  for (const key of ['worth', 'maybe', 'skip']) {
    const entries = [...buckets[key]].sort(byPostedDesc);
    lines.push('', `## ${BUCKET_HEADINGS[key]} (${entries.length})`, '');
    if (entries.length === 0) lines.push('_none_');
    else lines.push(...entries.map(shortlistLine));
  }
  return `${lines.join('\n')}\n`;
}

// ── Entry point ───────────────────────────────────────────────────────────────

/**
 * Run the first-glance pass. Prints progress unless quiet; never throws for the
 * expected missing-file cases.
 *
 * @param {object} [opts]
 * @param {string} [opts.root] - Data root the default paths are built from. Passing
 *   one also skips CAREER_OPS_PROFILE, as in getProfilePath().
 * @param {string} [opts.pipelinePath] - Override for scan.mjs and tests.
 * @param {string} [opts.profilePath] - Override for scan.mjs and tests.
 * @param {string} [opts.outPath] - Override for tests.
 * @param {boolean} [opts.quiet] - Suppress console output.
 * @param {boolean} [opts.json] - Print the buckets as JSON instead of a summary.
 * @returns {{ok:boolean, noop?:boolean, reason?:string, counts?:{worth:number,maybe:number,skip:number}, outPath?:string}}
 */
export function runFirstGlance({
  root: givenRoot,
  pipelinePath: givenPipelinePath,
  profilePath = getProfilePath(givenRoot),
  outPath: givenOutPath,
  quiet = false,
  json = false,
} = {}) {
  const root = givenRoot ?? getCareerOpsRoot();
  const pipelinePath = givenPipelinePath ?? resolvePipelinePath(root);
  const outPath = givenOutPath ?? join(root, 'data', 'shortlist.md');
  const say = quiet ? () => {} : (...a) => console.log(...a);
  const complain = quiet ? () => {} : (...a) => console.error(...a);

  if (!existsSync(pipelinePath)) {
    if (json) console.log(JSON.stringify({ counts: { worth: 0, maybe: 0, skip: 0 }, worth: [], maybe: [], skip: [] }, null, 2));
    else say('No pipeline file yet — nothing to look at. Run `node scan.mjs` first.');
    if (existsSync(outPath)) complain(`Note: no pipeline file at ${pipelinePath}, so ${outPath} was left unchanged and may be out of date.`);
    return { ok: true, noop: true };
  }

  if (canonicalizeTrackerPath(outPath) === canonicalizeTrackerPath(pipelinePath)) {
    complain(`Error: the shortlist path ${outPath} is the pipeline file, and writing it would erase the queue. Set CAREER_OPS_PIPELINE to another file.`);
    return { ok: false, reason: 'shortlist-is-pipeline' };
  }

  if (!existsSync(profilePath)) {
    complain(`Error: ${profilePath} not found. Copy config/profile.example.yml there and fill in target_roles.`);
    return { ok: false, reason: 'missing-profile' };
  }

  let profile;
  try {
    profile = loadYaml(readFileSync(uprofilePath, 'utf-8')) || {};
  } catch (err) {
    complain(`Error: could not parse ${profilePath}: ${err.message}`);
    return { ok: false, reason: 'invalid-profile' };
  }

  const targets = loadTargets(profile);
  if (targets.length === 0) {
    complain(`Error: no target roles in ${profilePath}. Fill in target_roles.primary (and optionally target_roles.archetypes) so first-glance has something to match against.`);
    return { ok: false, reason: 'no-targets' };
  }

  const needles = loadLocationNeedles(profile);
  const rows = parsePendingRows(readFileSync(pipelinePath, 'utf-8'));

  const buckets = { worth: [], maybe: [], skip: [] };
  rows.forEach((row, index) => {
    const titleMatch = row.title ? matchTitle(row.title, targets) : { level: 'none' };
    const loc = assessLocation(row.location, needles);
    // A bare pasted URL has no title to judge — surface it in Maybe instead
    // of silently skipping something the user added by hand.
    const bucket = row.title ? bucketFor(titleMatch, loc) : 'maybe';
    buckets[bucket].push({ row, index, reason: reasonFor(row, titleMatch, loc) });
  });

  const counts = { worth: buckets.worth.length, maybe: buckets.maybe.length, skip: buckets.skip.length };
  const generatedAt = new Date().toISOString().slice(0, 10);
  const source = { pipeline: displayPath(pipelinePath, root), profile: displayPath(profilePath, root) };

  // Another lane's inbox may be this file. Its scan appends under this same lock,
  // so rows it saves cannot land between the check and the replacement.
  mkdirSync(dirname(outPath), { recursive: true });
  const lock = tryAcquireDirLockSync(lockDirFor(outPath), { staleMs: 30_000, createParent: true });
  if (!lock) {
    complain(`Error: ${outPath} is in use by another run, so it was left unchanged. Run this again.`);
    return { ok: false, reason: 'shortlist-busy' };
  }
  try {
    // Catches another lane's inbox, a tracker or an alias the path check cannot see.
    const replacing = existsSync(outPath);
    if (replacing && !isShortlist(readFileSync(outPath, 'utf-8'))) {
      complain(`Error: ${outPath} does not start like a shortlist, or it has an inbox section such as "## Pending", so it was left unchanged. Move it, then run this again.`);
      return { ok: false, reason: 'not-a-shortlist' };
    }
    // A new file is private, like the inbox scan.mjs creates; an existing one keeps its mode.
    writeFileAtomic(outPath, formatShortlist(buckets, generatedAt, rows.length, source), replacing ? {} : { mode: 0o600 });
  } finally {
    releaseOrWarn(lock);
  }

  if (json) {
    // JSON goes to stdout unconditionally — it IS the output when requested.
    console.log(JSON.stringify({ generated: generatedAt, counts, ...buckets }, null, 2));
  } else {
    say(`First glance at ${rows.length} pending row(s): ${counts.worth} worth a look, ${counts.maybe} maybe, ${counts.skip} skip.`);
    say(`→ Shortlist written to ${outPath} (inbox: ${source.pipeline}, profile: ${source.profile})`);
    if (counts.worth > 0) say('→ Paste the inbox row of each "Worth a look" posting you like into /career-ops (/career-ops pipeline evaluates every pending row).');
  }
  return { ok: true, counts, outPath };
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const USAGE = `Usage: node first-glance.mjs [--json]
  Sorts the Pending rows of data/pipeline.md into data/shortlist.md by title and
  location, against config/profile.yml. No network, no tokens.
  --json  also print the buckets as JSON on stdout
  Exit status: 0 shortlist written (or no pipeline yet), 1 the profile is missing,
  invalid or names no target roles, or the shortlist could not be written, is in
  use by another run, or would overwrite a file that is not a shortlist.`;
  validateFlags(args, ['--json', '--help', '-h'], USAGE, { rejectPositionals: true });
  try {
    if (!runFirstGlance({ json: hasFlag(args, '--json') }).ok) process.exitCode = 1;
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  }
}
