#!/usr/bin/env node
/**
 * weekly-digest.mjs — Weekly Interview Digest for career-ops
 *
 * `interview/debrief` and `interview/practice` already write structured
 * session transcripts to `interview-prep/sessions/{company-slug}-{role-slug}-
 * {round}-{YYYY-MM-DD}.md` (schema documented in
 * `interview-prep/sessions/README.md`). Nothing aggregated them until now —
 * a candidate running multiple concurrent interview processes had to
 * manually cross-reference each file to see "which companies did I talk to
 * this week, and what's recurring across rounds." This is the first real
 * consumer of that schema.
 *
 * Zero-LLM by design: front-matter parsing, date-range filtering, and tag
 * counting only. No judgment calls — just mechanical rollup.
 *
 * Reads:
 *   - interview-prep/sessions/*.md — front matter (company/role/round/date/
 *     source) + `<!-- competency: tag[, tag...] -->` annotations
 *   - interview-prep/question-bank.md (optional, best-effort) — counts
 *     🔴-tagged lines whose nearest heading matches a company that has a
 *     session in range, as a mechanical (not schema-guaranteed) proxy for
 *     "recurring gap." question-bank.md has no fixed markdown schema (it's
 *     candidate-edited free text), so this is intentionally a loose textual
 *     match, not a strict parser — absent or unmatched entries degrade
 *     silently rather than erroring.
 *
 * Run: node weekly-digest.mjs                       (JSON to stdout)
 *      node weekly-digest.mjs --summary              (human-readable digest)
 *      node weekly-digest.mjs --from 2026-07-13 --to 2026-07-19
 *      node weekly-digest.mjs --dir path/to/sessions  (override sessions dir; test isolation)
 *      node weekly-digest.mjs --self-test
 *
 * Default range: the current ISO week (Monday–Sunday), matching the
 * `isoWeek` convention already used by `stats.mjs`'s scan-run trends.
 *
 * Issue #2129 — github.com/career-ops-hq/career-ops
 */

import { readFileSync, existsSync, readdirSync, mkdtempSync, writeFileSync, rmSync, statSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { loadYaml } from './lib/yaml-document.mjs';

import { validateFlags, flagValue } from './lib/cli-flags.mjs';
import { localToday } from './lib/local-today.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';

// The USER's data root. interview-prep/ is USER_PATHS in update-system.mjs, so
// resolving it from this file's directory meant that with a data root configured
// the digest looked in the checkout, found nothing, and said "no session files
// fall inside this range" — blaming the dates for a directory it never opened.
const DATA_ROOT = getCareerOpsRoot();
const DEFAULT_SESSIONS_DIR = join(DATA_ROOT, 'interview-prep', 'sessions');
const DEFAULT_QUESTION_BANK_PATH = join(DATA_ROOT, 'interview-prep', 'question-bank.md');

const ROUND_ENUM = ['screen', 'hiring-manager', 'technical', 'system-design', 'behavioral', 'onsite', 'final'];

// A session's competency annotation: `<!-- competency: tag[, tag...] -->`.
const COMPETENCY_ANNOTATION_RE = /<!--\s*competency:\s*(.*?)\s*-->/g;

// ── Date helpers ────────────────────────────────────────────────────

function isValidDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Current ISO week (Monday–Sunday) containing `now`, as {from, to} strings.
 * `now` is injectable so callers (and tests) never depend on wall-clock time
 * implicitly.
 *
 * WHICH day `now` falls on is read from the LOCAL calendar; the arithmetic that
 * follows stays anchored at UTC midnight. That is the split lib/local-today.mjs
 * documents, and both halves matter here. Reading getUTCDate() made a Sunday
 * evening in the Americas resolve to Monday, so "this week" was the week that
 * had not started yet: every session the user logged Mon–Sun fell outside
 * inRange() and the digest for the week just ended came back empty — which
 * reads as "a quiet week", not as a wrong window.
 */
export function computeDefaultRange(now = new Date()) {
  const d = new Date(`${localToday(now)}T00:00:00Z`);
  const dayIdx = (d.getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
  d.setUTCDate(d.getUTCDate() - dayIdx); // roll back to Monday
  const from = d.toISOString().slice(0, 10);
  const end = new Date(d);
  end.setUTCDate(d.getUTCDate() + 6);
  const to = end.toISOString().slice(0, 10);
  return { from, to };
}

function inRange(dateStr, from, to) {
  return isValidDateStr(dateStr) && dateStr >= from && dateStr <= to;
}

// ── Session file parsing ────────────────────────────────────────────

/**
 * Parse one session file's content: YAML front matter + competency tags
 * pulled from `<!-- competency: tag[, tag...] -->` comments in the body.
 * Returns null for a file with no parseable front matter (never throws —
 * a malformed or hand-edited session file must not crash the digest).
 *
 * @param {string} content - Raw session file text.
 */
export function parseSessionFile(content) {
  const text = String(content ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return null;
  let front;
  try {
    front = loadYaml(match[1]) || {};
  } catch {
    return null;
  }
  if (typeof front !== 'object' || front === null) return null;
  const company = String(front.company ?? '').trim();
  const role = String(front.role ?? '').trim();
  // js-yaml auto-parses an unquoted YYYY-MM-DD scalar into a JS Date (YAML
  // 1.1 timestamp type) rather than leaving it a string — normalize back to
  // YYYY-MM-DD before validating, or a well-formed date front-matter value
  // would be silently rejected as invalid.
  const rawDate = front.date instanceof Date ? front.date.toISOString().slice(0, 10) : String(front.date ?? '').trim();
  if (!company || !role || !isValidDateStr(rawDate)) return null;
  const date = rawDate;

  const round = String(front.round ?? '').trim();
  const source = String(front.source ?? '').trim();
  const interviewerRole = String(front.interviewer_role ?? '').trim();

  const body = match[2] || '';
  // One entry per competency per session. The digest counts interviews, so a
  // tag a session names twice — in one annotation (`sql, SQL`) or in two — is
  // still one competency of that interview; counting mentions put a single
  // screen call under "Recurring competencies this week (2x)".
  //
  // An annotation inside a fenced code block is an example the notes quote, not
  // an annotation: the debrief tool's README shows the syntax, and a session
  // that pastes it would otherwise report the example as a competency. This is
  // the rule extractGapsByCompany() already applies to its 🔴 lines.
  const competencyTags = [];
  const seenTags = new Set();
  // Fenced lines are blanked rather than dropped, so an annotation whose tag
  // list starts on the next line still reads as one annotation: the regex
  // crosses newlines, and only the fenced regions are out of its reach.
  const visibleOf = lineVisibility();
  const visible = body.split('\n').map(visibleOf).join('\n');
  for (const m of visible.matchAll(COMPETENCY_ANNOTATION_RE)) {
    for (const tag of m[1].split(',')) {
      const t = tag.trim().toLowerCase();
      if (!t || seenTags.has(t)) continue;
      seenTags.add(t);
      competencyTags.push(t);
    }
  }

  return { company, role, date, round, source, interviewerRole, competencyTags };
}

/**
 * Load and parse every session file in `dir`. Non-.md files (README.md,
 * .gitkeep) and files that fail to parse are silently skipped — this
 * mirrors the "torn/malformed row never poisons the aggregate" convention
 * used throughout this codebase (e.g. detect-reposts.mjs, stats.mjs).
 *
 * @param {string} dir - Sessions directory path.
 */
export function loadSessions(dir = DEFAULT_SESSIONS_DIR) {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md') && f.toLowerCase() !== 'readme.md');
  const sessions = [];
  for (const f of files) {
    let content;
    try {
      content = readFileSync(join(dir, f), 'utf-8');
    } catch {
      continue;
    }
    const parsed = parseSessionFile(content);
    if (parsed) sessions.push({ ...parsed, file: f });
  }
  return sessions;
}

// ── Question bank (best-effort, optional) ──────────────────────────

/**
 * Match a company name in a heading as a whole name, so "Meta" does not take
 * the gaps under "Metabase". Scripts written without spaces are not a boundary
 * problem: "株式会社" may follow the name directly. A run of Katakana is one
 * word though, so "ソニー" does not match inside "パナソニー". Both sides are
 * lowercased, since the `i` flag does not pair "İ" with "i̇".
 */
function wholeNamePattern(name) {
  const lower = name.toLowerCase();
  const word = String.raw`[[\p{L}\p{M}\p{N}]--[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]]`;
  const kana = String.raw`[[\p{L}\p{M}]&&\p{scx=Katakana}]`;
  const before = new RegExp(`^${kana}`, 'v').test(lower) ? `(?<!${kana})` : '';
  const after = new RegExp(`${kana}$`, 'v').test(lower) ? `(?!${kana})` : '';
  const escaped = lower.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  return new RegExp(`(?<!${word})${before}${escaped}${after}(?!${word})`, 'v');
}

/** Replace tabs with spaces. A tab goes to the next multiple of 4 columns. */
function expandTabs(line) {
  let out = '';
  for (const ch of line) out += ch === '\t' ? ' '.repeat(4 - (out.length % 4)) : ch;
  return out;
}

/** Column where a horizontal rule ("* * *") starts at the end of a line, or Infinity. */
function ruleColumn(line) {
  const mark = line.at(-1);
  let start = Infinity;
  let marks = 0;
  if (mark !== '-' && mark !== '*') return start;
  for (let i = line.length - 1; line[i] === mark || line[i] === ' '; i--) {
    if (line[i] === mark) {
      start = i;
      marks += 1;
    }
  }
  return marks >= 3 ? start : Infinity;
}

/**
 * Returns a function that takes the lines of a Markdown text in order and gives
 * back what that line contributes as content: '' for a line inside a fenced code
 * block, '' for a line inside an ordinary HTML comment, and the readable part
 * otherwise.
 *
 * An annotation is itself an HTML comment, so it needs the opposite treatment
 * from a quoted example: a `<!-- competency: ... -->` keeps its own lines
 * readable (the tag list may be on the next one), while any other comment is
 * blanked, because what it quotes is an example rather than a gap or a
 * competency. Text after a comment's `-->` on the same line is content again.
 *
 * Fences follow their containers. A fence opened inside a blockquote or a list
 * item ends when that container does: an unquoted line after an unclosed quoted
 * fence is ordinary text rather than the fence's content, a dedent out of the
 * list item ends the fence inside it, and a literal `> ``` ` inside a top-level
 * fence stays code instead of closing it. A marker may sit at most 3 columns
 * inside its container, and a closing marker must be the same character and at
 * least as long as the opener.
 */
function lineVisibility() {
  // Content columns of the list items still open, outermost first. They carry
  // across lines; a line left of one ends it, and with it any fence inside it.
  const items = [];
  let fence = null;
  let comment = null;
  return (rawLine) => {
    const expanded = expandTabs(rawLine).trimEnd();
    if (!expanded.trim()) return '';
    const firstNonSpace = expanded.length - expanded.trimStart().length;
    while (items.length && items[items.length - 1] > firstNonSpace) items.pop();

    if (fence) {
      // The line has to still carry the containers the fence was opened in.
      const quotesHold = fence.quotes.every((column) => expanded[column] === '>');
      const itemsHold = fence.items.every((column) => firstNonSpace >= column);
      if (quotesHold && itemsHold) {
        // The closing marker sits at most 3 columns inside the container the
        // fence was opened in; deeper is code, not a marker.
        const base = fence.items.length ? fence.items[fence.items.length - 1] : 0;
        const text = firstNonSpace - base <= 3 ? expanded.slice(firstNonSpace) : '';
        const close = /^(`+|~+)$/.exec(text);
        if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
        return '';
      }
      // The container that held the fence ended, so the fence did too; this
      // line is read as content rather than as the fence's last line.
      fence = null;
    }

    if (comment) {
      const end = expanded.indexOf('-->');
      if (comment === 'annotation') {
        if (end !== -1) comment = null;
        return expanded;
      }
      if (end === -1) return '';
      comment = null;
      // Another comment may open on the same line; its backticks are text too.
      const suffix = expanded.slice(end + 3).trim();
      const opened = suffix.lastIndexOf('<!--');
      if (opened !== -1 && opened > suffix.lastIndexOf('-->')) {
        comment = /<!--\s*competency:/.test(suffix.slice(opened)) ? 'annotation' : 'other';
      }
      return suffix;
    }

    // Containers this line opens, in the order they are written: a list marker
    // may hold a quote (`- > ``` `), and a quote may hold a list. A container
    // marker sits at most 3 columns inside its parent; deeper is content, which
    // is what keeps a 4-column-indented fence from opening one.
    const quotes = [];
    let i = 0;
    for (;;) {
      // Depth is measured from the list item the line is in, so a fence four
      // columns in is valid inside an item whose content starts at column 2.
      const base = items.length ? items[items.length - 1] : 0;
      const indent = /^[ \t]*/.exec(expanded.slice(i))[0].length;
      const at = i + indent;
      if (at - base > 3) break;
      if (expanded[at] === '>') {
        quotes.push(at);
        i = expanded[at + 1] === ' ' ? at + 2 : at + 1;
        continue;
      }
      // "* * *" is a horizontal rule, not three list items.
      const item = ruleColumn(expanded) !== at
        ? /^([-*+]|\d{1,9}[.)])( +|$)/.exec(expanded.slice(at))
        : null;
      if (item) {
        items.push(at + item[0].length);
        i = at + item[0].length;
        continue;
      }
      i = at;
      break;
    }
    const content = expanded.slice(i);
    const marker = /^(`{3,}(?!.*`)|~{3,})/.exec(content);
    if (marker) {
      fence = { char: marker[1][0], length: marker[1].length, quotes, items: [...items] };
      return '';
    }
    // Backticks inside an HTML comment are text, not a fence opener. A line may
    // close one comment and open another, so what matters is the last opener.
    const opened = content.lastIndexOf('<!--');
    if (opened !== -1 && opened > content.lastIndexOf('-->')) {
      comment = /<!--\s*competency:/.test(content.slice(opened)) ? 'annotation' : 'other';
    }
    return expanded;
  };
}

/**
 * Best-effort scan of question-bank.md for 🔴-tagged lines, associated with
 * a company by nearest preceding markdown heading. question-bank.md has no
 * fixed schema (candidate-edited free text seeded by `interview/debrief`),
 * so this is intentionally loose: any line with 🔴 outside a code block is a
 * gap entry, labelled with the line's own text (bullet/status markers
 * stripped), and attributed to the innermost enclosing heading that names one
 * of `companyNames` (case-insensitive, whole name). Returns a Map of company
 * name -> array of gap-entry strings.
 *
 * @param {string} content - Raw question-bank.md text.
 * @param {string[]} companyNames - Company names to attribute gaps to (from
 *   in-range sessions only — gaps for companies outside the digest window
 *   are irrelevant to this report).
 */
export function extractGapsByCompany(content, companyNames) {
  const byCompany = new Map();
  if (!content || !Array.isArray(companyNames) || companyNames.length === 0) return byCompany;
  // Longest name first, so "Acme Labs" wins over "Acme" in a heading that names it.
  const lookup = [...companyNames]
    .sort((a, b) => b.length - a.length)
    .map((name) => ({ name, pattern: wholeNamePattern(name) }));
  // The headings the current line sits under, outermost first.
  const open = [];
  let currentCompany = null;
  const visibleOf = lineVisibility();
  for (const rawLine of String(content).replace(/\r\n/g, '\n').split('\n')) {
    // "## install" inside a code block is a comment, not a heading, and a 🔴
    // there is part of an example, not a gap; an ordinary HTML comment reads the
    // same way, and only what follows its terminator counts.
    const line = visibleOf(rawLine).trim();
    if (!line) continue;
    const heading = line.match(/^(#{1,6})(?:\s+(.*))?$/);
    if (heading) {
      const level = heading[1].length;
      while (open.length && open[open.length - 1].level >= level) open.pop();
      const found = lookup.find((c) => c.pattern.test((heading[2] ?? '').toLowerCase()));
      // A sub-heading that names no in-range company ("### System design") is
      // still inside the section above it. One at the same or a higher level
      // closed that section, so an old company's gaps don't leak past it.
      const company = found ? found.name : open[open.length - 1]?.company ?? null;
      open.push({ level, company });
      currentCompany = company;
      continue;
    }
    if (line.includes('🔴') && currentCompany) {
      const label = line.replace(/^[-*]\s*/, '').replace(/\*\*/g, '').trim();
      if (!byCompany.has(currentCompany)) byCompany.set(currentCompany, []);
      byCompany.get(currentCompany).push(label);
    }
  }
  return byCompany;
}

// ── Core rollup ─────────────────────────────────────────────────────

/**
 * Build the digest for sessions already filtered to a date range.
 *
 * @param {Array} sessionsInRange - Result of loadSessions(), pre-filtered.
 * @param {Map<string,string[]>} gapsByCompany - Result of extractGapsByCompany().
 */
export function buildDigest(sessionsInRange, gapsByCompany = new Map()) {
  const byCompany = new Map();
  const tagCounts = new Map();

  for (const s of sessionsInRange) {
    const key = `${s.company.toLowerCase()}::${s.role.toLowerCase()}`;
    if (!byCompany.has(key)) {
      byCompany.set(key, { company: s.company, role: s.role, rounds: [] });
    }
    byCompany.get(key).rounds.push({ round: s.round, date: s.date, source: s.source, competencyTags: s.competencyTags });
    // Counted per session, not per mention: the tally is how many interviews
    // raised a competency, and "recurring" below means it came up in more than
    // one. A caller that hands in a session's tags with a repeat in it (a
    // hand-built session in a test, a file another writer produced) must not
    // change that, so the set is taken here as well as in parseSessionFile.
    const tags = new Set((s.competencyTags ?? []).map((tag) => String(tag).trim().toLowerCase()).filter(Boolean));
    for (const tag of tags) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
  }

  const companies = [...byCompany.values()]
    .map((c) => ({
      ...c,
      // Chronological order for rounds; a stable comparator (returns 0 on a
      // genuine tie) matters so two rounds logged on the same date always
      // sort the same way across runs/environments instead of drifting with
      // whatever order the underlying sort implementation happens to visit
      // them in. Round-type name is the deterministic tie-breaker.
      rounds: c.rounds.sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return String(a.round || '').localeCompare(String(b.round || ''));
      }),
    }))
    .sort((a, b) => a.company.localeCompare(b.company) || a.role.localeCompare(b.role));

  const recurringCompetencies = [...tagCounts.entries()]
    .filter(([, count]) => count >= 2)
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  const recurringGaps = [...gapsByCompany.entries()]
    .map(([company, gaps]) => ({ company, gaps }))
    .filter((g) => g.gaps.length > 0)
    .sort((a, b) => b.gaps.length - a.gaps.length || a.company.localeCompare(b.company));

  return {
    companies,
    competencyTagCounts: [...tagCounts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
    recurringCompetencies,
    recurringGaps,
  };
}

// ── Assembler ────────────────────────────────────────────────────────

/**
 * Full digest for a date range, reading from disk.
 *
 * @param {{from?: string, to?: string, sessionsDir?: string, questionBankPath?: string}} opts
 */
export function computeWeeklyDigest({
  from,
  to,
  sessionsDir = DEFAULT_SESSIONS_DIR,
  questionBankPath = DEFAULT_QUESTION_BANK_PATH,
} = {}) {
  // Range resolution has three cases, not two:
  //   - neither --from nor --to given -> default current-week range (unchanged)
  //   - exactly one of --from/--to given -> ambiguous, hard error (was:
  //     silently fell back to the default range, which quietly discarded
  //     the one bound the caller did supply)
  //   - both given but from > to -> hard error (was: silently returned an
  //     empty digest, indistinguishable from "no interviews this week")
  let range;
  if (from === undefined && to === undefined) {
    range = computeDefaultRange();
  } else if (from === undefined || to === undefined) {
    throw new Error('--from and --to must both be supplied together (or neither, to use the default current-week range).');
  } else if (from > to) {
    throw new Error(`--from (${from}) must not be after --to (${to}).`);
  } else {
    range = { from, to };
  }

  const allSessions = loadSessions(sessionsDir);
  const sessionsInRange = allSessions.filter((s) => inRange(s.date, range.from, range.to));

  const companyNames = [...new Set(sessionsInRange.map((s) => s.company))];
  // "File exists" and "file has usable content" are independent questions —
  // an existing-but-empty question-bank.md is a different state than a
  // missing one, and the metadata (and printSummary's "present but
  // unmatched" branch) needs to be able to tell them apart.
  const questionBankFound = existsSync(questionBankPath);
  // existsSync() succeeding doesn't guarantee readFileSync() will: the path
  // could be a directory, permissions could block the read, or the file
  // could be deleted between the two calls (TOCTOU). Any of those is an
  // optional-data problem, not a reason to abort the whole digest — degrade
  // to "no usable content" the same way a missing file does, but keep
  // questionBankFound as-is (it reflects existence, not readability).
  let qbContent = null;
  if (questionBankFound) {
    try {
      qbContent = readFileSync(questionBankPath, 'utf-8');
    } catch {
      qbContent = null;
    }
  }
  const gapsByCompany = qbContent ? extractGapsByCompany(qbContent, companyNames) : new Map();

  const digest = buildDigest(sessionsInRange, gapsByCompany);

  // digest.companies is grouped by company+role (a company running two
  // concurrent roles is two rollup rows) — that's correct for the rollup
  // content itself, but the metadata count must dedupe to unique companies
  // or a two-role company double-counts.
  const uniqueCompanyCount = new Set(sessionsInRange.map((s) => s.company.toLowerCase())).size;

  return {
    metadata: {
      range,
      sessionsDirFound: existsSync(sessionsDir),
      questionBankFound,
      totalSessionsFound: allSessions.length,
      sessionsInRange: sessionsInRange.length,
      companiesInRange: uniqueCompanyCount,
    },
    ...digest,
  };
}

// ── Summary mode ─────────────────────────────────────────────────────

function printSummary(result) {
  const line = '━'.repeat(45);
  console.log(`\n${line}`);
  console.log(`Weekly Interview Digest — ${result.metadata.range.from} to ${result.metadata.range.to}`);
  console.log(line);

  if (result.metadata.sessionsInRange === 0) {
    const reason = !result.metadata.sessionsDirFound
      ? '(interview-prep/sessions/ not found)'
      : '(no session files fall inside this range)';
    console.log(`No interviews recorded in this range ${reason}.`);
    console.log('This reads interview notes in interview-prep/sessions, not job-scan results. A scan saves new roles to data/pipeline.md, or to CAREER_OPS_PIPELINE when set.');
    console.log('Example: node scan.mjs');
    console.log('');
    return;
  }

  console.log(`Sessions:    ${result.metadata.sessionsInRange} in range across ${result.metadata.companiesInRange} companies (${result.metadata.totalSessionsFound} total on file)`);
  console.log('');
  for (const c of result.companies) {
    const rounds = c.rounds.map((r) => `${r.round || 'round'} (${r.date})`).join(' → ');
    console.log(`• ${c.company} — ${c.role}`);
    console.log(`    Rounds: ${rounds}`);
  }

  if (result.recurringCompetencies.length > 0) {
    console.log('');
    console.log('Recurring competencies this week:');
    for (const t of result.recurringCompetencies) {
      console.log(`  - ${t.tag} (${t.count}x)`);
    }
  }

  if (result.recurringGaps.length > 0) {
    console.log('');
    console.log('Open gaps by company (from question-bank.md, best-effort):');
    for (const g of result.recurringGaps) {
      console.log(`  - ${g.company}: ${g.gaps.length} 🔴 item(s)`);
      for (const gap of g.gaps) console.log(`      ↳ ${gap}`);
    }
  } else if (result.metadata.questionBankFound) {
    console.log('');
    console.log('Open gaps by company: none matched (question-bank.md present but no 🔴 items tied to this week\'s companies)');
  }
  console.log('');
}

// ── Self-test ────────────────────────────────────────────────────────

async function runSelfTest() {
  let pass = 0;
  let fail = 0;
  const check = (cond, label) => {
    if (cond) { pass += 1; } else { fail += 1; console.error(`  FAIL: ${label}`); }
  };

  // computeDefaultRange: a known Wednesday (2026-07-22) should yield Mon
  // 2026-07-20 .. Sun 2026-07-26.
  //
  // Built with the LOCAL Date constructor, not a Z instant. The range is the
  // week containing the caller's own calendar day, so `new Date('...T00:00:00Z')`
  // names a different day depending on where the suite runs and these three
  // assertions would pass or fail by timezone rather than by behaviour. Local
  // noon on a named date is that date everywhere.
  const localNoon = (y, m, d) => new Date(y, m - 1, d, 12, 0, 0);
  const wed = computeDefaultRange(localNoon(2026, 7, 22));
  check(wed.from === '2026-07-20' && wed.to === '2026-07-26', 'computeDefaultRange resolves the containing Mon-Sun week');
  const mon = computeDefaultRange(localNoon(2026, 7, 20));
  check(mon.from === '2026-07-20' && mon.to === '2026-07-26', 'computeDefaultRange handles Monday itself as the range start');
  const sun = computeDefaultRange(localNoon(2026, 7, 26));
  check(sun.from === '2026-07-20' && sun.to === '2026-07-26', 'computeDefaultRange handles Sunday itself as the range end');
  // The two instants where reading getUTCDate() moves the answer a whole WEEK,
  // rather than just a day: late on the local Sunday (west of Greenwich the UTC
  // day is already Monday) and early on the local Monday (east of Greenwich it
  // is still Sunday). One of the two fires in every non-UTC zone; in UTC both
  // are no-ops, which is why tests/local-today-gates.test.mjs pins the same
  // property under an explicit TZ.
  for (const [now, label] of [
    [new Date(2026, 6, 26, 23, 30, 0), 'Sunday 23:30 local'],
    [new Date(2026, 6, 20, 0, 30, 0), 'Monday 00:30 local'],
  ]) {
    const r = computeDefaultRange(now);
    check(r.from <= localToday(now) && localToday(now) <= r.to,
      `computeDefaultRange contains the caller's own day (${label})`);
  }

  // flagValue: both CLI spellings must reach the same value. The `=` form used
  // to be invisible to indexOf(), so `--from=2020-01-01` silently produced the
  // CURRENT week's digest instead of the requested one.
  check(flagValue(['--from', '2020-01-01'], '--from') === '2020-01-01', 'flagValue reads the space-separated form');
  check(flagValue(['--from=2020-01-01'], '--from') === '2020-01-01', 'flagValue reads the --flag=value form');
  check(flagValue(['--summary'], '--from') === undefined, 'flagValue returns undefined for an absent flag');
  check(flagValue(['--from='], '--from') === '', 'flagValue reports an explicitly empty value as empty, not absent');
  check(flagValue(['--dir=/tmp/x=y'], '--dir') === '/tmp/x=y', 'flagValue keeps later "=" characters in the value');
  check(flagValue(['--to=2020-01-07', '--from=2020-01-01'], '--from') === '2020-01-01', 'flagValue matches its own flag, not a similarly-shaped neighbour');

  // parseSessionFile: well-formed session with two competency tags.
  const goodSession = [
    '---',
    'company: Acme Corp',
    'role: Instructional Designer',
    'round: behavioral',
    'date: 2026-07-21',
    'interviewer_role: Senior HR Partner',
    'source: debrief',
    'format: panel',
    'people_on_call: 3',
    'tone: structured-formal',
    'candidate_comfort: "3/5, a bit stiff"',
    '---',
    '',
    '## Q1',
    '**Interviewer:** Tell me about a time you led a project.',
    '<!-- competency: stakeholder-management -->',
    '**Candidate:** ...answer...',
    '',
    '## Q2',
    '**Interviewer:** How do you handle ambiguous scope?',
    '<!-- competency: stakeholder-management, scope-management -->',
    '**Candidate:** ...answer...',
  ].join('\n');
  const parsed = parseSessionFile(goodSession);
  check(!!parsed, 'well-formed session file parses');
  if (parsed) {
    check(parsed.company === 'Acme Corp', 'company extracted');
    check(parsed.role === 'Instructional Designer', 'role extracted');
    check(parsed.round === 'behavioral' && ROUND_ENUM.includes(parsed.round), 'round extracted and in enum');
    check(parsed.date === '2026-07-21', 'date extracted');
    check(parsed.company === 'Acme Corp', 'optional format/tone front-matter keys do not break parsing');
    check(parsed.competencyTags.length === 2, 'each competency of the interview is collected once, across Q&A pairs');
    check(parsed.competencyTags.filter((t) => t === 'stakeholder-management').length === 1, 'a tag named in two answers is one competency of the interview');
  }

  // Malformed / missing front matter must not crash.
  check(parseSessionFile('no front matter here') === null, 'missing front matter returns null, not a crash');
  check(parseSessionFile('---\ncompany: Acme\n---\nbody') === null, 'front matter missing required fields (role/date) returns null');
  check(parseSessionFile(null) === null, 'null input returns null, not a crash');

  // loadSessions: missing directory -> empty array, no throw.
  check(loadSessions('/definitely/does/not/exist/anywhere') .length === 0, 'missing sessions directory returns empty array');

  // buildDigest: two companies, one shared competency tag appearing twice.
  const sessionsInRange = [
    { company: 'Acme Corp', role: 'Instructional Designer', date: '2026-07-21', round: 'behavioral', source: 'debrief', competencyTags: ['stakeholder-management'] },
    { company: 'Acme Corp', role: 'Instructional Designer', date: '2026-07-23', round: 'technical', source: 'debrief', competencyTags: ['curriculum-design'] },
    { company: 'Beta Learning', role: 'LXD', date: '2026-07-22', round: 'screen', source: 'practice', competencyTags: ['stakeholder-management'] },
  ];
  const digest = buildDigest(sessionsInRange);
  check(digest.companies.length === 2, 'two distinct companies grouped');
  const acme = digest.companies.find((c) => c.company === 'Acme Corp');
  check(!!acme && acme.rounds.length === 2, 'Acme Corp rolls up both of its rounds');
  check(acme.rounds[0].date === '2026-07-21' && acme.rounds[1].date === '2026-07-23', 'rounds sorted chronologically');
  check(digest.recurringCompetencies.some((t) => t.tag === 'stakeholder-management' && t.count === 2), 'competency tag recurring across two different companies is surfaced');
  check(!digest.recurringCompetencies.some((t) => t.tag === 'curriculum-design'), 'a tag seen only once is not flagged as recurring');

  // Empty input -> empty digest, no crash.
  const emptyDigest = buildDigest([]);
  check(emptyDigest.companies.length === 0 && emptyDigest.recurringCompetencies.length === 0, 'empty session list returns an empty, non-crashing digest');

  // extractGapsByCompany: heading-based attribution, unrelated headings excluded.
  const qb = [
    '# Question Bank',
    '',
    '## Acme Corp — Instructional Designer',
    '- **Q:** Explain backward design. Status: 🔴 Gap',
    '- **Q:** What is a rubric? Status: ✅ Strong',
    '',
    '## Some Unrelated Company',
    '- **Q:** Off-topic question. Status: 🔴 Gap',
    '',
    '## Beta Learning — LXD',
    '- **Q:** Describe your LMS migration experience. Status: 🔴 Gap',
  ].join('\n');
  const gaps = extractGapsByCompany(qb, ['Acme Corp', 'Beta Learning']);
  check(gaps.get('Acme Corp')?.length === 1, 'gap attributed to Acme Corp under its own heading');
  check(!gaps.has('Some Unrelated Company'), 'gap under an unrelated heading is not attributed to any in-range company');
  check(gaps.get('Beta Learning')?.length === 1, 'gap attributed to Beta Learning under its own heading');
  check(extractGapsByCompany('', ['Acme Corp']).size === 0, 'empty question-bank content returns an empty map');
  check(extractGapsByCompany(qb, []).size === 0, 'no company names to match against returns an empty map');

  // computeWeeklyDigest end-to-end against a synthetic fixture directory —
  // never real personal session data, which is gitignored and typically
  // absent/empty on a fresh checkout.
  const tmpBase = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const tmpDir = mkdtempSync(join(tmpBase, 'weekly-digest-selftest-'));
  try {
    writeFileSync(join(tmpDir, 'acme-corp-instructional-designer-behavioral-2026-07-21.md'), goodSession);
    writeFileSync(join(tmpDir, 'README.md'), 'not a session');
    const result = computeWeeklyDigest({ from: '2026-07-20', to: '2026-07-26', sessionsDir: tmpDir, questionBankPath: '/definitely/does/not/exist/question-bank.md' });
    check(result.metadata.sessionsInRange === 1, 'end-to-end: one in-range session found in the fixture dir, README.md ignored');
    check(result.metadata.questionBankFound === false, 'end-to-end: missing question-bank.md is reported, not an error');
    check(result.companies.length === 1 && result.companies[0].company === 'Acme Corp', 'end-to-end: company rollup present');

    const outOfRange = computeWeeklyDigest({ from: '2020-01-01', to: '2020-01-07', sessionsDir: tmpDir, questionBankPath: '/definitely/does/not/exist/question-bank.md' });
    check(outOfRange.metadata.sessionsInRange === 0, 'end-to-end: a range with no matching sessions reports zero, not an error');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // Missing sessions directory entirely -> graceful zero-result contract.
  const missingDirResult = computeWeeklyDigest({ from: '2026-07-20', to: '2026-07-26', sessionsDir: '/definitely/does/not/exist/sessions', questionBankPath: '/definitely/does/not/exist/question-bank.md' });
  check(missingDirResult.metadata.sessionsDirFound === false, 'missing sessions directory is reported, not an error');
  check(missingDirResult.metadata.sessionsInRange === 0, 'missing sessions directory yields zero sessions, exit 0 contract');

  // Finding 1: companiesInRange counts unique companies, not company+role
  // groups — a company running two concurrent roles must not double-count.
  const twoRoleSessions = [
    { company: 'Acme Corp', role: 'Instructional Designer', date: '2026-07-21', round: 'behavioral', source: 'debrief', competencyTags: [] },
    { company: 'Acme Corp', role: 'LXD', date: '2026-07-22', round: 'screen', source: 'debrief', competencyTags: [] },
  ];
  const twoRoleDigest = buildDigest(twoRoleSessions);
  check(twoRoleDigest.companies.length === 2, 'buildDigest still groups by company+role (two rollup rows for one company)');
  const uniqueCompanyCount = new Set(twoRoleSessions.map((s) => s.company.toLowerCase())).size;
  check(uniqueCompanyCount === 1, 'unique-company count collapses a two-role company to one');

  // Same check, but through the real production code path — computeWeeklyDigest
  // reads sessions from disk, so re-derive the fixture as on-disk files and
  // assert against the actual returned metadata.companiesInRange, not a
  // locally-reimplemented Set expression that could drift from production
  // logic without this test ever catching it.
  const tmpTwoRoleDir = mkdtempSync(join(tmpBase, 'weekly-digest-selftest-tworole-'));
  try {
    writeFileSync(
      join(tmpTwoRoleDir, 'acme-corp-instructional-designer-behavioral-2026-07-21.md'),
      ['---', 'company: Acme Corp', 'role: Instructional Designer', 'round: behavioral', 'date: 2026-07-21', 'source: debrief', '---', ''].join('\n'),
    );
    writeFileSync(
      join(tmpTwoRoleDir, 'acme-corp-lxd-screen-2026-07-22.md'),
      ['---', 'company: Acme Corp', 'role: LXD', 'round: screen', 'date: 2026-07-22', 'source: debrief', '---', ''].join('\n'),
    );
    const twoRoleResult = computeWeeklyDigest({
      from: '2026-07-20',
      to: '2026-07-26',
      sessionsDir: tmpTwoRoleDir,
      questionBankPath: '/definitely/does/not/exist/question-bank.md',
    });
    check(twoRoleResult.metadata.companiesInRange === 1, 'computeWeeklyDigest end-to-end: metadata.companiesInRange collapses a two-role company to one');
    check(twoRoleResult.companies.length === 2, 'computeWeeklyDigest end-to-end: rollup still has two rows (company+role grouping preserved)');
  } finally {
    rmSync(tmpTwoRoleDir, { recursive: true, force: true });
  }

  // Finding 4: same-date rounds sort deterministically (comparator returns
  // 0 on a genuine tie, with round-name as tie-breaker) instead of both
  // orderings being "valid" under an unstable comparator.
  const sameDateSessions = [
    { company: 'Gamma Inc', role: 'EdTech Specialist', date: '2026-07-21', round: 'technical', source: 'debrief', competencyTags: [] },
    { company: 'Gamma Inc', role: 'EdTech Specialist', date: '2026-07-21', round: 'behavioral', source: 'debrief', competencyTags: [] },
  ];
  const sameDateDigest = buildDigest(sameDateSessions);
  const gamma = sameDateDigest.companies.find((c) => c.company === 'Gamma Inc');
  check(!!gamma && gamma.rounds.length === 2, 'Gamma Inc rolls up both same-date rounds');
  check(!!gamma && gamma.rounds[0].round === 'behavioral' && gamma.rounds[1].round === 'technical', 'same-date rounds break ties alphabetically by round name, deterministically');

  // Finding 2: question-bank.md that exists but is empty is a distinct
  // state from "file doesn't exist at all" — questionBankFound must track
  // existsSync(), not content truthiness.
  const tmpQbDir = mkdtempSync(join(tmpBase, 'weekly-digest-selftest-qb-'));
  try {
    writeFileSync(join(tmpQbDir, 'acme-corp-instructional-designer-behavioral-2026-07-21.md'), goodSession);
    const emptyQbPath = join(tmpQbDir, 'question-bank.md');
    writeFileSync(emptyQbPath, '');
    const emptyQbResult = computeWeeklyDigest({ from: '2026-07-20', to: '2026-07-26', sessionsDir: tmpQbDir, questionBankPath: emptyQbPath });
    check(emptyQbResult.metadata.questionBankFound === true, 'existing-but-empty question-bank.md is reported as found');
    check(emptyQbResult.recurringGaps.length === 0, 'existing-but-empty question-bank.md yields no gaps, no crash');

    const missingQbResult = computeWeeklyDigest({ from: '2026-07-20', to: '2026-07-26', sessionsDir: tmpQbDir, questionBankPath: join(tmpQbDir, 'does-not-exist.md') });
    check(missingQbResult.metadata.questionBankFound === false, 'a genuinely missing question-bank.md is still reported as not found');
  } finally {
    rmSync(tmpQbDir, { recursive: true, force: true });
  }

  // CodeRabbit follow-up: a question-bank path that exists() but fails to
  // read() (unreadable file, TOCTOU delete race, or — as reproduced here —
  // a directory instead of a file, which makes readFileSync() throw EISDIR)
  // must degrade the same way a missing file does: no thrown exception, no
  // gaps, but questionBankFound stays true because existsSync() is true.
  const tmpQbDirAsPath = mkdtempSync(join(tmpBase, 'weekly-digest-selftest-qbdir-'));
  try {
    const unreadableQbDir = mkdtempSync(join(tmpQbDirAsPath, 'question-bank-'));
    writeFileSync(join(tmpQbDirAsPath, 'acme-corp-instructional-designer-behavioral-2026-07-21.md'), goodSession);
    const dirAsQbResult = computeWeeklyDigest({ from: '2026-07-20', to: '2026-07-26', sessionsDir: tmpQbDirAsPath, questionBankPath: unreadableQbDir });
    check(dirAsQbResult.metadata.questionBankFound === true, 'a question-bank path that is a directory is still reported as found (existsSync is true)');
    check(dirAsQbResult.recurringGaps.length === 0, 'a question-bank path that fails to read (EISDIR) yields no gaps, no thrown exception');
  } finally {
    rmSync(tmpQbDirAsPath, { recursive: true, force: true });
  }

  // Finding 3: exactly one of --from/--to supplied, or from > to, must be a
  // hard error — not a silent fallback to the default range or an empty
  // digest indistinguishable from "no interviews this week."
  let threwFromOnly = false;
  try {
    computeWeeklyDigest({ from: '2026-07-20', sessionsDir: '/definitely/does/not/exist/sessions' });
  } catch {
    threwFromOnly = true;
  }
  check(threwFromOnly, '--from without --to throws instead of silently using the default range');

  let threwToOnly = false;
  try {
    computeWeeklyDigest({ to: '2026-07-26', sessionsDir: '/definitely/does/not/exist/sessions' });
  } catch {
    threwToOnly = true;
  }
  check(threwToOnly, '--to without --from throws instead of silently using the default range');

  let threwReversed = false;
  try {
    computeWeeklyDigest({ from: '2026-07-26', to: '2026-07-20', sessionsDir: '/definitely/does/not/exist/sessions' });
  } catch {
    threwReversed = true;
  }
  check(threwReversed, 'from > to throws instead of silently returning an empty digest');

  let validRangeOk = true;
  try {
    computeWeeklyDigest({ from: '2026-07-20', to: '2026-07-26', sessionsDir: '/definitely/does/not/exist/sessions' });
  } catch {
    validRangeOk = false;
  }
  check(validRangeOk, 'both --from and --to supplied with from <= to computes the digest without error');

  console.log(`\n  weekly-digest self-test: ${pass} passed, ${fail} failed\n`);
  process.exit(fail > 0 ? 1 : 0);
}

// ── CLI ──────────────────────────────────────────────────────────────

const KNOWN_FLAGS = ['--from', '--to', '--dir', '--summary', '--self-test', '--help', '-h'];
const VALUE_FLAGS = ['--from', '--to', '--dir'];

const USAGE = `Usage:
  node weekly-digest.mjs                        # JSON digest for the current ISO week
  node weekly-digest.mjs --summary              # human-readable roll-up
  node weekly-digest.mjs --from <YYYY-MM-DD>    # start of the window
  node weekly-digest.mjs --to <YYYY-MM-DD>      # end of the window
  node weekly-digest.mjs --dir <path>           # a different interview-prep/sessions dir
  node weekly-digest.mjs --self-test            # run the built-in fixtures
  node weekly-digest.mjs --help                 # show this message

Reads interview notes in interview-prep/sessions. It does not list jobs from a scan.
node scan.mjs saves new roles to data/pipeline.md (or CAREER_OPS_PIPELINE).
node scan.mjs --dry-run previews them and saves nothing.

Both bounds are optional; supplying one without the other is rejected rather
than silently widened.`;

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);

  // The script had no --help and no unrecognized-flag check at all, so a
  // mistyped --dir was ignored and the digest silently rolled up
  // interview-prep/sessions instead of the directory that was asked for —
  // the same silent discard #2402 already fixed here for the `--from=` form
  // (#2919). Inside the main-module guard so importers are unaffected.
  // requireOperand: --from/--to already reject a swallowed flag indirectly
  // (isValidDateStr fails on e.g. "--dir" below), but --dir has no validation
  // at all — `--dir --from 2020-01-01` would silently scan a directory
  // literally named "--from" at exit 0 (#3087). Opting in here closes that
  // gap; it only changes the --from/--to message in the same edge case, from
  // "Invalid --from/--to date" to "requires a value" — still a clear, non-zero
  // exit either way.
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true, rejectPositionals: true });

  // `--dir ""` (a shell variable that expanded to nothing) passes
  // requireOperand, which catches only `--dir=` and a swallowed flag. Read as
  // absent, it digested the default folder instead of the one asked for.
  // Checked before --self-test, as requireOperand is, so `--self-test --dir ""`
  // fails the same way `--self-test --dir=` does.
  const dirValue = flagValue(args, '--dir');
  if (dirValue === '') {
    console.error('Error: --dir requires a value');
    process.exit(1);
  }

  // An explicit --dir names the sessions to digest, so a folder that does not
  // exist is an error. Read as empty, it printed "No interviews recorded in
  // this range (interview-prep/sessions/ not found)", naming the default folder
  // rather than the one given. Only the default may be absent (no sessions yet).
  // Same rule as rejection-latency (#7840) and process-quality (#7781).
  // Checked here, beside the empty-value guard, so `--self-test --dir <missing>`
  // names the folder instead of running the fixtures and exiting 0 (#8104).
  if (dirValue) {
    try {
      const info = statSync(dirValue, { throwIfNoEntry: false });
      if (!info?.isDirectory()) {
        console.error(info ? `  --dir is not a directory: ${dirValue}` : `  --dir not found: ${dirValue}`);
        process.exit(1);
      }
    } catch (err) {
      console.error(`  Cannot access --dir ${dirValue} (${err.code || err.message}).`);
      process.exit(1);
    }
  }

  if (args.includes('--self-test')) {
    await runSelfTest();
  }

  const summaryMode = args.includes('--summary');
  const from = flagValue(args, '--from');
  const to = flagValue(args, '--to');
  const sessionsDir = dirValue ? dirValue : DEFAULT_SESSIONS_DIR;

  // `!== undefined`, not truthiness: an explicitly EMPTY bound (`--from=`) is a
  // malformed date the caller typed, not an absent flag. Treating it as absent
  // let '' through as a range bound, and `dateStr >= ''` is true for every
  // session — silently widening the window instead of reporting the mistake.
  if ((from !== undefined && !isValidDateStr(from)) || (to !== undefined && !isValidDateStr(to))) {
    console.error('  Invalid --from/--to date — expected YYYY-MM-DD');
    console.error('  Example: node weekly-digest.mjs --summary --from 2026-07-20 --to 2026-07-26');
    process.exit(1);
  }

  let result;
  try {
    result = computeWeeklyDigest({ from, to, sessionsDir });
  } catch (err) {
    console.error(`  ${err.message}`);
    process.exit(1);
  }

  if (summaryMode) {
    printSummary(result);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}
