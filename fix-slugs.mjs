#!/usr/bin/env node

/**
 * fix-slugs.mjs — write verify-portals.mjs's suggested ATS slug fixes back
 * into portals.yml.
 *
 * verify-portals.mjs already probes every tracked company's ATS slug. Its
 * "tier 1" fast path is hardcoded to the three ATSes whose board URL carries a
 * parseable slug — Greenhouse, Ashby, Lever — and for a failing entry it
 * cross-probes slug variants across those three, attaching
 * `suggested: { ats, slug }` when one resolves (see discoverAlternates() in
 * verify-portals.mjs). Any other host is a provider-plugin (tier 2) entry and
 * never gets a `suggested`, so this script only ever rewrites Greenhouse / Ashby
 * / Lever slugs. That tool is read-only — this is the write side: it reuses the
 * SAME probe/suggestion logic (no re-implementation, no HTML scraping, no
 * hardcoded company list) and patches the matching `tracked_companies` or
 * `job_boards` entry in portals.yml.
 *
 * Only entries verify-portals classifies as `missing` AND carries a
 * `suggested` alternate for are touched. Live/empty entries and genuinely
 * unresolved entries (no suggestion found) are left completely alone.
 *
 * The file is edited as text (line-level surgery inside the matching
 * company's block), not via full YAML parse+dump — portals.yml is full of
 * hand-written comments and documentation blocks that a `yaml.dump()`
 * round-trip would silently discard. The edited text is parsed before it is
 * kept: an edit that did more, or less, than give that one entry its new board
 * is dropped, and the entry is named so it can be changed by hand.
 *
 * Usage:
 *   node fix-slugs.mjs               # dry run (default, safe) — prints the diff, writes nothing
 *   node fix-slugs.mjs --dry-run     # preview, even with --fix or --apply
 *   node fix-slugs.mjs --fix         # write the resolved slugs back to portals.yml
 *   node fix-slugs.mjs --apply       # alias for --fix
 *   node fix-slugs.mjs --file <path> # use a specific portals file
 *   node fix-slugs.mjs --help        # show this message (-h is an alias)
 */

import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { isDeepStrictEqual } from 'util';

import { portalsEntries, verifyPortalsFile } from './verify-portals.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { replaceUserFile } from './tracker-utils.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { localToday } from './lib/local-today.mjs';
import { loadYaml } from './lib/yaml-document.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';

// The data root's portals.yml, the same default verify-portals.mjs sweeps
// (#4254). A bare 'portals.yml' resolved against the cwd, so under an external
// data root (CAREER_OPS_ROOT / CAREER_OPS_DATA_DIR / .career-ops-data) this
// reported "nothing to fix" for the file verify-portals had just flagged, or
// with --fix rewrote a stale copy in whatever directory it was run from.
const DEFAULT_PORTALS_PATH = process.env.CAREER_OPS_PORTALS || join(getCareerOpsRoot(), 'portals.yml');

const KNOWN_FLAGS = ['--apply', '--dry-run', '--file', '--fix', '--help', '-h'];
const VALUE_FLAGS = ['--file'];

const USAGE = `Usage:
  node fix-slugs.mjs               # dry run (default, safe) — prints the diff, writes nothing
  node fix-slugs.mjs --dry-run     # preview, even with --fix or --apply
  node fix-slugs.mjs --fix         # write the resolved slugs back to portals.yml
  node fix-slugs.mjs --apply       # alias for --fix
  node fix-slugs.mjs --file <path> # use a specific portals file
  node fix-slugs.mjs --help        # show this message (-h is an alias)`;

/** Matches a list-item start line: `  - name: Foo`. The first group ends where `name` starts. */
const NAME_LINE_RE = /^([ \t]*-\s*)name:\s*(.+?)\s*$/;

/**
 * The value of a `name:` scalar as the YAML parser reads it. verify-portals
 * reports a company under its parsed name, so a block keyed by the raw text
 * (`"Foo Bar"`, `Foo Bar   # London`) never matched its result and the fix was
 * dropped without a word.
 *
 * @param {string} raw - Everything after `name:` on the line.
 * @returns {string}
 */
function nameScalar(raw) {
  const text = raw.trim();
  let m = text.match(/^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/);
  if (m) {
    try { return JSON.parse(`"${m[1]}"`); } catch { return m[1]; }
  }
  m = text.match(/^'((?:[^']|'')*)'\s*(?:#.*)?$/);
  if (m) return m[1].replace(/''/g, "'");
  // Plain scalar: a comment starts at whitespace followed by #.
  const hash = text.search(/\s#/);
  return (hash === -1 ? text : text.slice(0, hash)).trim();
}

/**
 * Split a portals.yml's raw text into per-company blocks, keyed by the exact
 * `name:` value, so a fix can be applied with plain line edits instead of a
 * full YAML re-serialization (which would drop every comment in the file).
 * Commented-out example entries (`# - name: ...`) never match — the regex
 * requires the line to start with `-` after only whitespace.
 *
 * An entry's fields line up with its `name`, however far that is from the dash,
 * so `fieldIndent` is as wide as what comes before `name`.
 *
 * @param {string} text - Raw portals.yml contents.
 * @returns {{lines: string[], blocks: Array<{name: string, fieldIndent: string, startLine: number, endLine: number}>}}
 */
export function splitCompanyBlocks(text) {
  const lines = text.split('\n');
  const blocks = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(NAME_LINE_RE);
    if (m) {
      if (current) {
        current.endLine = i;
        blocks.push(current);
      }
      current = { name: nameScalar(m[2]), fieldIndent: m[1].replace('-', ' '), startLine: i, endLine: null };
    }
  }
  if (current) {
    current.endLine = lines.length;
    blocks.push(current);
  }
  return { lines, blocks };
}

/** Build the replacement careers_url/api pair for a resolved {ats, slug}. */
function resolvedUrls({ ats, slug, eu }) {
  if (ats === 'greenhouse') {
    return {
      careersUrl: `https://job-boards.greenhouse.io/${slug}`,
      api: `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`,
    };
  }
  if (ats === 'ashby') {
    return { careersUrl: `https://jobs.ashbyhq.com/${slug}`, api: null };
  }
  // lever
  return {
    careersUrl: `https://jobs.${eu ? 'eu.' : ''}lever.co/${slug}`,
    api: null,
  };
}

/**
 * Find an existing `field: value` line within a block's line range.
 *
 * @returns {number} Line index, or -1 if the field isn't present in the block.
 */
function findFieldLine(lines, startLine, endLine, fieldIndent, field) {
  const re = new RegExp(`^${fieldIndent}${field}:\\s*(.*)$`);
  for (let i = startLine; i < endLine; i++) {
    if (re.test(lines[i])) return i;
  }
  return -1;
}

/** Escape a plain-scalar string so it's safe to wrap in a double-quoted YAML scalar. */
function escapeForDoubleQuoted(str) {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Append a migration note to an existing `notes:` field, without corrupting
 * the surrounding YAML — handles three shapes:
 *
 *   1. Block scalar (`notes: |` / `notes: >`, with optional chomping
 *      indicator and explicit indentation digit): the header must NOT be
 *      rewritten as a plain scalar (that would silently truncate/garble any
 *      multi-line content). Instead, the note is appended as a new
 *      continuation line at the scalar's own content indentation.
 *   2. Double-quoted plain scalar (`notes: "..."`): the existing escaped
 *      content is reused as-is (already valid inside a `"..."` scalar) and
 *      the note is appended before the closing quote.
 *   3. Single-quoted or unquoted plain scalar: any embedded quote/backslash
 *      characters are escaped before the value is re-wrapped in double
 *      quotes, so an embedded `"` (or a single-quoted `''` YAML escape)
 *      can't break the rewritten line.
 *
 * @param {string[]} lines - Full file, split by line (mutated).
 * @param {{startLine: number, endLine: number}} block - Mutated in place (endLine grows on insert).
 * @param {number} notesLine - Line index of the existing `notes:` field.
 * @param {string} fieldIndent - Indentation of fields inside this block.
 * @param {string} note - The migration note text to append (no quoting needed — built from ats/slug/date).
 */
function appendNote(lines, block, notesLine, fieldIndent, note) {
  const keyIdx = lines[notesLine].indexOf('notes:');
  const afterKey = lines[notesLine].slice(keyIdx + 'notes:'.length).trim();

  const blockScalarMatch = afterKey.match(/^([|>])[-+]?\d*\s*(#.*)?$/);
  if (blockScalarMatch) {
    // Walk the scalar's continuation lines to find their indentation and the
    // insertion point (first line at/under the field's own indent, or the
    // end of the block, ends the scalar).
    let contentIndent = null;
    let insertAt = notesLine + 1;
    for (let i = notesLine + 1; i < block.endLine; i++) {
      const line = lines[i];
      if (line.trim() === '') {
        insertAt = i + 1;
        continue;
      }
      const lineIndent = line.match(/^[ \t]*/)[0];
      if (lineIndent.length <= fieldIndent.length) break; // dedent — scalar ended
      contentIndent = lineIndent;
      insertAt = i + 1;
    }
    const noteIndent = contentIndent || `${fieldIndent}  `;
    lines.splice(insertAt, 0, `${noteIndent}${note}`);
    block.endLine += 1;
    return;
  }

  // A trailing inline comment must be split off BEFORE the quote-type check —
  // otherwise a quoted value followed by `# comment` doesn't end with the
  // closing quote character and falls through to the unquoted branch, which
  // escapes the comment text itself into the value instead of leaving it as
  // a real YAML comment.
  const doubleQuotedRe = /^"((?:[^"\\]|\\.)*)"[ \t]*(#.*)?$/;
  const singleQuotedRe = /^'((?:[^']|'')*)'[ \t]*(#.*)?$/;

  let inner;
  let comment = '';
  const dq = afterKey.match(doubleQuotedRe);
  const sq = !dq && afterKey.match(singleQuotedRe);
  if (dq) {
    // Already double-quoted: the content between the quotes is already valid
    // double-quoted-scalar text (any embedded `"`/`\` is already escaped) —
    // reuse it verbatim rather than re-escaping already-escaped sequences.
    inner = dq[1];
    comment = dq[2] || '';
  } else if (sq) {
    // Single-quoted YAML escapes a literal `'` as `''` — undo that, then
    // escape for the double-quoted scalar we're about to produce.
    inner = escapeForDoubleQuoted(sq[1].replace(/''/g, "'"));
    comment = sq[2] || '';
  } else {
    // Unquoted plain scalar — may itself contain unescaped `"` or `\`
    // characters that would break a naive re-wrap, and may carry its own
    // trailing `# comment` (a YAML comment must start at the line or be
    // preceded by whitespace, so scan for the first such `#`).
    let hashIdx = -1;
    for (let i = 0; i < afterKey.length; i++) {
      if (afterKey[i] === '#' && (i === 0 || /\s/.test(afterKey[i - 1]))) {
        hashIdx = i;
        break;
      }
    }
    const value = hashIdx === -1 ? afterKey : afterKey.slice(0, hashIdx).trimEnd();
    comment = hashIdx === -1 ? '' : afterKey.slice(hashIdx);
    inner = escapeForDoubleQuoted(value);
  }
  lines[notesLine] = `${fieldIndent}notes: "${inner} ${note}"${comment ? ` ${comment}` : ''}`;
}

/**
 * Apply one resolved suggestion to a company's block in-place (mutates `lines`).
 *
 * @param {string[]} lines - Full file, split by line (mutated).
 * @param {{fieldIndent: string, startLine: number, endLine: number}} block - Mutated in place.
 * @param {{careersUrl: string, api: string|null}} urls - The new board.
 * @param {string} note - The migration note.
 * @returns {string} The `careers_url` it replaced, for the diff printout.
 */
function applyFix(lines, block, { careersUrl, api }, note) {
  const { fieldIndent } = block;

  const careersLine = findFieldLine(lines, block.startLine, block.endLine, fieldIndent, 'careers_url');
  const careersUrlOld = careersLine !== -1 ? lines[careersLine].split(':').slice(1).join(':').trim() : '';
  let insertAfter = careersLine;
  if (careersLine !== -1) {
    lines[careersLine] = `${fieldIndent}careers_url: ${careersUrl}`;
  } else {
    lines.splice(block.startLine + 1, 0, `${fieldIndent}careers_url: ${careersUrl}`);
    insertAfter = block.startLine + 1;
    block.endLine += 1;
  }

  const apiLine = findFieldLine(lines, block.startLine, block.endLine, fieldIndent, 'api');
  if (api) {
    if (apiLine !== -1) {
      lines[apiLine] = `${fieldIndent}api: ${api}`;
      insertAfter = Math.max(insertAfter, apiLine);
    } else {
      lines.splice(insertAfter + 1, 0, `${fieldIndent}api: ${api}`);
      block.endLine += 1;
      insertAfter += 1;
    }
  } else if (apiLine !== -1) {
    // Migrating away from Greenhouse — a stale `api:` field would point at a
    // dead boards-api.greenhouse.io endpoint the scanner would still try.
    lines.splice(apiLine, 1);
    block.endLine -= 1;
    if (apiLine < insertAfter) insertAfter -= 1;
  }

  const notesLine = findFieldLine(lines, block.startLine, block.endLine, fieldIndent, 'notes');
  if (notesLine !== -1) {
    appendNote(lines, block, notesLine, fieldIndent, note);
  } else {
    lines.splice(insertAfter + 1, 0, `${fieldIndent}notes: "${note}"`);
    block.endLine += 1;
  }

  return careersUrlOld;
}

/**
 * The place, in portalsEntries(), of the entry a result was checked from: the one
 * that is the same in every field, since two entries can share a name and even
 * their links. One whose other fields changed meanwhile still counts when its links
 * did not, but only if no other checked entry had its name and no other entry has
 * it now.
 *
 * @param {Array<any>} entries - The entries as they are now.
 * @param {string} name
 * @param {Array<any>|undefined} checkedEntries - The entries as they were checked. Without them the name decides.
 * @param {number} i - Which of those the result belongs to.
 * @param {Set<number>} skip - Places not to return again.
 * @returns {number} -1 when no entry can be said to be that one.
 */
function findEntry(entries, name, checkedEntries, i, skip) {
  const named = (list) => list.filter((entry) => entry?.name === name);
  const checked = checkedEntries?.[i];
  const same = entries.findIndex((entry, at) => !skip.has(at)
    && (checked ? isDeepStrictEqual(entry, checked) : entry?.name === name));
  if (same !== -1 || !checked) return same;
  const [only, another] = named(entries);
  const sameLinks = only?.careers_url === checked.careers_url && only?.api === checked.api;
  return sameLinks && !another && named(checkedEntries).length === 1 ? entries.indexOf(only) : -1;
}

/**
 * Whether an edited portals.yml reads as the old one with only this entry's board
 * replaced and the note added. The edit works on lines, so it can hit another
 * entry or leave YAML that no longer parses.
 *
 * @param {string} text - portals.yml before the edit.
 * @param {string} edited - And after it.
 * @param {number} index - The entry's place in portalsEntries().
 * @param {{careersUrl: string, api: string|null}} urls
 * @param {string} note
 * @returns {boolean}
 */
function editedCorrectly(text, edited, index, { careersUrl, api }, note) {
  let actual;
  try { actual = loadYaml(edited); } catch { return false; }
  const expected = loadYaml(text);
  const entry = portalsEntries(expected)[index];
  const notes = portalsEntries(actual)[index]?.notes;
  // The note joins a block scalar as a new line and other text after a space.
  const words = (value) => String(value).split(/\s+/).filter(Boolean).join(' ');
  const keepsNotes = typeof entry.notes === 'string'
    ? words(notes) === words(`${entry.notes} ${note}`)
    : String(notes).endsWith(note);
  if (!keepsNotes) return false;
  Object.assign(entry, { careers_url: careersUrl, notes });
  if (api) entry.api = api;
  else delete entry.api;
  return isDeepStrictEqual(actual, expected);
}

/**
 * Give one entry its new board. Any `- name:` line in the file can carry the
 * entry's name, a search query's too, so each is tried until the edit lands on
 * the entry that was meant.
 *
 * @param {string} text - portals.yml contents, with "\n" line endings.
 * @param {number} index - The entry's place in portalsEntries().
 * @param {string} name
 * @param {{careersUrl: string, api: string|null}} urls
 * @param {string} note
 * @returns {{text: string, careersUrlOld: string}|null} null when no edit gives the file that was meant.
 */
function fixEntry(text, index, name, urls, note) {
  const { lines, blocks } = splitCompanyBlocks(text);
  for (const block of blocks) {
    if (block.name !== name) continue;
    const editedLines = [...lines];
    const careersUrlOld = applyFix(editedLines, block, urls, note);
    const edited = editedLines.join('\n');
    if (editedCorrectly(text, edited, index, urls, note)) return { text: edited, careersUrlOld };
  }
  return null;
}

/**
 * Compute the set of fixes to apply from a verify-portals run. Nothing is written:
 * the caller gets the new text.
 *
 * @param {string} rawText - Current portals.yml contents.
 * @param {Array<object>} results - verifyCompanies()/verifyPortalsFile() rows.
 * @param {{dateStr?: string, checkedEntries?: Array<object>}} [opts] - `checkedEntries[i]`: the entry
 *   `results[i]` was checked from. When its links changed since, or it can't be told from another entry
 *   of its name, nothing is edited and the name is in `changed`. Without it an entry is found by its
 *   name alone.
 * @returns {{text: string, fixes: Array<{name: string, oldAts: string, newAts: string, careersUrlOld: string, careersUrlNew: string}>, changed: string[], failed: Array<{name: string, linkOld: unknown, careersUrl: string, api: string|null}>}}
 *   `failed`: entries written in a way the edit cannot handle. They are as they were in `text`.
 */
export function computeFixes(rawText, results, { dateStr = localToday(), checkedEntries } = {}) {
  // A CRLF file keeps its "\r" on every line after split('\n'), so the field
  // regexes (`.*$`) never match and a fix left the old careers_url/api lines in
  // place beside the new ones. Edit on LF and restore the original line ending.
  const crlf = rawText.includes('\r\n');
  let text = crlf ? rawText.replace(/\r\n/g, '\n') : rawText;

  const fixes = [];
  const changed = [];
  const failed = [];
  const failedAt = new Set();
  for (const [i, r] of results.entries()) {
    // `suggested` must carry a writable ats/slug. A result can now also carry
    // `suggested.rejectedAlternate` — a live board the identity gate refused — and
    // that is reporting only. Without this guard a rejected-only result would pass
    // the truthiness check below and applyFix would write `undefined/undefined`
    // into portals.yml (#4230).
    if (r.status !== 'missing' || !r.suggested) continue;
    if (!r.suggested.ats || !r.suggested.slug) continue;
    const entries = portalsEntries(loadYaml(text));
    const index = findEntry(entries, r.name, checkedEntries, i, failedAt);
    if (index === -1) {
      changed.push(r.name);
      continue;
    }
    const oldAts = r.ats || 'unknown';
    const newAts = r.suggested.ats;
    const urls = resolvedUrls(r.suggested);
    const fixed = fixEntry(text, index, r.name, urls, `(slug migrated ${oldAts}->${newAts} ${dateStr}, verify-portals)`);
    if (!fixed) {
      failedAt.add(index);
      failed.push({ name: r.name, linkOld: entries[index].careers_url || entries[index].api, ...urls });
      continue;
    }
    text = fixed.text;
    fixes.push({ name: r.name, oldAts, newAts, careersUrlOld: fixed.careersUrlOld, careersUrlNew: urls.careersUrl });
  }

  return { text: crlf ? text.replace(/\n/g, '\r\n') : text, fixes, changed, failed };
}

function printDiff({ fixes, changed, failed }, { dryRun }) {
  for (const name of changed) {
    console.log(`Left alone: ${name}. Its entry changed while the boards were being checked; run again to check it.`);
  }
  for (const f of failed) {
    console.log(`Not fixed: ${f.name} (${f.linkOld}). Its entry is written in a way this command cannot change safely. Change it by hand:`);
    console.log(`    careers_url: ${f.careersUrl}`);
    console.log(f.api ? `    api: ${f.api}` : '    and remove its api line, if it has one');
  }
  if (fixes.length === 0) {
    if (changed.length === 0 && failed.length === 0) console.log('No resolvable slug fixes found — nothing to do.');
    return;
  }
  console.log(`${dryRun ? '[dry run] Would fix' : 'Fixed'} ${fixes.length} entr${fixes.length === 1 ? 'y' : 'ies'}:\n`);
  for (const f of fixes) {
    console.log(`  ${f.name}: ${f.oldAts} -> ${f.newAts}`);
    console.log(`    - ${f.careersUrlOld}`);
    console.log(`    + ${f.careersUrlNew}`);
  }
}

async function main() {
  const args = process.argv.slice(2);

  if (hasFlag(args, '--file')) {
    const rawVal = flagValue(args, '--file');
    if (rawVal === undefined || rawVal === '' || rawVal.startsWith('-')) {
      console.error('Error: --file requires a value');
      process.exit(1);
    }
  }

  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS });

  const requestedWrite = args.includes('--fix') || args.includes('--apply');
  const dryRun = args.includes('--dry-run') || !requestedWrite;

  const fileVal = flagValue(args, '--file');
  const filePath = resolve(fileVal || DEFAULT_PORTALS_PATH);

  if (!existsSync(filePath)) {
    console.log(`fix-slugs: no portals file at ${filePath} — nothing to fix.`);
    return;
  }

  const { results, entries: checkedEntries } = await verifyPortalsFile(filePath);
  const plan = () => computeFixes(readFileSync(filePath, 'utf-8'), results, { checkedEntries });
  let planned = plan();

  if (!dryRun && planned.fixes.length > 0) {
    // The board checks above take a while and stay outside the lock. The read and
    // the write go inside the one employers-pick, discover-ats and the web app's
    // save hold on portals.yml, so a change one of them makes is not undone.
    planned = await withPipelineLock(filePath, () => {
      const current = plan();
      if (current.fixes.length > 0) replaceUserFile(filePath, current.text);
      return current;
    });
  }

  printDiff(planned, { dryRun });
  const { fixes, failed } = planned;
  if (!dryRun && failed.length > 0) process.exitCode = 1;

  if (!dryRun && fixes.length > 0) {
    console.log(`\nportals.yml updated (${fixes.length} fixed).`);
  } else if (dryRun && fixes.length > 0) {
    console.log('\nRun with --fix to write these changes to portals.yml.');
  }
}

// Only run main() when invoked directly, not when imported by tests.
if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`fix-slugs failed: ${err.message}`);
    process.exit(1);
  });
}
