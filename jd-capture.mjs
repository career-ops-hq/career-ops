/**
 * jd-capture.mjs — Look up an archived job posting by report number.
 *
 * Captures in jds/ used to be findable only by reconstructing the filename that
 * wrote them, from today's date plus a freshly scraped company and role. Those
 * inputs change between runs, so a capture became unreachable the day after it
 * was made — exactly when the posting has gone dead and the capture matters.
 *
 * The report number is stable: it keys reports/{###}-{slug}-{date}.md and column
 * one of the tracker. Matching on it finds captures written today, captures
 * written months ago, and the ones users named by hand, without renaming any.
 *
 * Padded and unpadded prefixes both resolve (`064-`, `64-`, `01-`), because both
 * appear in real capture directories. Matching compares the parsed integer, so
 * report 64 never picks up report 640's capture.
 */

import { createHash } from 'crypto';
import { lstatSync, readdirSync, statSync } from 'fs';
import { join, extname } from 'path';
import { asciiFold } from './lib/ascii-fold.mjs';
import { machineSummarySection } from './lib/machine-summary-section.mjs';
import { loadYaml } from './lib/yaml-document.mjs';

const SLUG_MAX = 60;

/** Cut at a character boundary so the result is at most `max` UTF-8 bytes. */
function truncateUtf8(value, max) {
  let bytes = 0;
  let out = '';
  for (const char of value) {
    bytes += Buffer.byteLength(char);
    if (bytes > max) break;
    out += char;
  }
  return out.replace(/-+$/g, '');
}

/** Slug grammar used by archive-posting.mjs for capture name fields. */
export function captureSlug(text) {
  const fold = (value) => value
    .replace(/[\s_]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const lowered = String(text ?? '').toLowerCase();
  const ascii = fold(lowered.replace(/[^\w\s-]/g, '')).slice(0, SLUG_MAX);
  if (ascii !== '') return ascii;
  // A name written entirely in another script (株式会社アクメ, Яндекс, شركة) has no
  // ASCII word character, so the grammar above reduced it to '' and every such
  // capture came out as `{date}__.pdf`: two postings on one day overwrote each
  // other, and companyMatches() treats '' as "attribute nothing", so the capture
  // was never found again. Only that all-empty case falls back to the letters and
  // digits of any script, so every slug that was already non-empty is unchanged
  // and the captures written under it keep resolving. The limit is in bytes
  // (one ASCII character is one byte, a CJK character three), so that company
  // and role together keep the whole capture filename under the 255 bytes most
  // filesystems allow.
  return truncateUtf8(fold(lowered.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')), SLUG_MAX);
}

/** Zero-pad a report number to the 3-digit form used by reports/ filenames. */
export function reportPrefix(num) {
  return String(num).padStart(3, '0');
}

/**
 * Every spelling of `name` a capture field can carry.
 *
 * Two grammars write this company and they disagree about the letters NFKD
 * leaves whole (ø, ß, ł): captureSlug() deletes them, so a capture is named
 * `rsted`, while a report file name folds them through asciiFold and says
 * `orsted`. Both spellings are derived here from the name itself, which is the
 * only thing that knows which letters were dropped: a deleted letter never has
 * to stand in for one that is still there, so Tesla and Tesa stay two companies.
 *
 * @param {unknown} name
 * @returns {string[]} Distinct non-empty spellings.
 */
export function companySpellings(name) {
  const spellings = [captureSlug(name), asciiFold(name).replace(/ /g, '-')];
  return [...new Set(spellings.filter(Boolean))];
}

/**
 * The employer name a report records, or null when it records none. The report
 * format has no frontmatter: it opens with `# Evaluation: {Company} — {Role}`
 * and ends with the Machine Summary YAML fence, which is the schema's own copy
 * of the name (batch/batch-prompt.md). That fence is read first and the title is
 * the fallback, so a report written before the schema or trimmed by hand still
 * resolves. Callers that hold only a report's file name have the folded slug and
 * nothing else, and a folded slug cannot say which letters it replaced, so this
 * is what lets the capture lookup see both spellings of the same employer.
 *
 * @param {unknown} reportText
 * @returns {string | null}
 */
/**
 * A YAML value without its trailing comment: `company: Ørsted # EU entity` names
 * Ørsted, and keeping the comment in the name made a folded `orsted` report miss
 * its own capture (CodeRabbit on #8903). A `#` inside a quoted value stays part
 * of the name.
 */
function companyFromSummary(fenceText) {
  // The block is YAML, so it is read with the parser the rest of the repo uses
  // rather than a hand parser: an escaped quote ('Café d''Or', "Acme \"Labs\""),
  // a trailing comment and a quoted "#" all behave as written. Malformed YAML is
  // no name, which leaves the Evaluation title to answer.
  let document;
  try {
    document = loadYaml(fenceText);
  } catch {
    return null;
  }
  if (!document || typeof document !== 'object') return null;
  const company = document.company;
  if (company == null || typeof company === 'object') return null;
  return String(company);
}

export function companyNameFromReport(reportText) {
  const text = String(reportText ?? '');
  // Placeholders and quoted values are not names: `{company}` in a template and
  // `[company]` in an unfilled report must not become a slug that matches.
  const usable = (value) => {
    const name = String(value ?? '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
    return name === '' || /[\[\]{}]/.test(name) ? null : name;
  };
  // The report's own block, not an example the archived JD pasted in: a posting
  // can carry its own "## Machine Summary" heading and YAML fence, and reading
  // that one returned the example's employer (#8903).
  const section = machineSummarySection(text);
  const heading = /^##[ \t]*Machine Summary[ \t]*\r?$/m.exec(section);
  const fence = heading
    ? /^[ \t]*```[^\n]*\r?\n([\s\S]*?)^[ \t]*```/m.exec(section.slice(heading.index + heading[0].length))
    : null;
  if (fence) {
    const name = usable(companyFromSummary(fence[1]));
    if (name) return name;
  }
  const title = /^#[ \t]+Evaluation:[ \t]*(.+)$/m.exec(text);
  return title ? usable(title[1].split('\u2014')[0]) : null;
}

/**
 * Does `filename` name a capture belonging to `slug`'s company?
 *
 * Both grammars written here put the company first, after the report prefix and
 * an optional capture date:
 *
 *   {NNN}-{YYYY-MM-DD}_{company}_{role}_{sha256(url)[0:16]}[-2, -3, ...].pdf   archive-posting.mjs
 *   {NNN}-{company}-{role}.{ext}              hand-named and plugin captures
 *
 * So the slug is anchored to that position and must end on a field boundary.
 * Testing `includes()` over the whole name let a role word ("marketing", "vp")
 * answer for a company — the same mistake as matching the number alone, one
 * field further in.
 */
function companyMatches(filename, spellings) {
  const rest = filename
    .replace(/^\d+-/, '')                      // report prefix
    .replace(/^\d{4}-\d{2}-\d{2}[_-]/, '')     // capture date, when present
    .toLowerCase();
  return spellings.some((spelling) => {
    const s = spelling.toLowerCase();
    if (!rest.startsWith(s)) return false;
    const next = rest.charAt(s.length);
    return next === '' || next === '-' || next === '_' || next === '.';
  });
}

/**
 * Find the archived capture for a report number.
 *
 * @param {string} jdsDir            Directory holding captures (usually jds/).
 * @param {number|string} reportNum  Tracker/report number.
 * @param {object} [opts]
 * @param {string} [opts.companySlug] Disambiguates when a report has several
 *   captures, and guards against a number that matched the wrong company: if no
 *   candidate carries this slug, the lookup reports nothing found rather than
 *   returning a capture it cannot attribute. Omit it to take the most recent
 *   candidate unconditionally.
 * @returns {{path: string, filename: string, ext: string, candidates: string[]}|null}
 *   null when no capture matches the report, or when companySlug matches none.
 */
export function findCaptureForReport(jdsDir, reportNum, { companySlug, companyName } = {}) {
  const target = Number(reportNum);
  if (!Number.isInteger(target) || target <= 0) return null;

  let entries;
  try {
    entries = readdirSync(jdsDir);
  } catch {
    return null; // No captures directory yet — nothing to resolve, not an error.
  }

  // The trailing hyphen is load-bearing: it stops `64` matching `640-epsilon.txt`
  // and stops a numeric run inside a name (`li-0640-...`) from matching at all.
  // A name that opens with a capture date (`2026-11-27_...`, archive-posting.mjs
  // without --report) carries no report number; its year is not one.
  const matches = entries.filter(name => {
    if (/^\d{4}-\d{2}-\d{2}_/.test(name)) return false;
    const m = /^(\d+)-/.exec(name);
    return m ? parseInt(m[1], 10) === target : false;
  });
  if (matches.length === 0) return null;

  const byRecency = matches
    .map(name => {
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(join(jdsDir, name)).mtimeMs;
      } catch { /* vanished mid-scan — sorts last, still returned as a candidate */ }
      return { name, mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));

  // Recency is a deterministic tie-break, not a quality judgement. An explicit
  // companySlug beats it, and callers get the full candidate list either way.
  //
  // A companySlug that matches nothing means every candidate belongs to some
  // other company: the number matched, the posting did not. Falling back to a
  // mismatch would hand the caller another company's JD, and the caller cannot
  // tell it apart from a real hit — outcome.mjs copies it in as the permanent
  // posting record and, counting the lookup as a success, never archives the
  // real one. Report nothing found instead. The cost of being wrong the other
  // way is only a re-archive from the live URL.
  const supplied = (companySlug !== undefined && companySlug !== null) || Boolean(companyName);
  let chosen = byRecency[0];
  if (supplied) {
    const spellings = [...(companyName ? companySpellings(companyName) : [])];
    if (companySlug) spellings.push(String(companySlug));
    chosen = spellings.length > 0 ? byRecency.find(e => companyMatches(e.name, spellings)) : undefined;
    if (!chosen) return null;
  }

  return {
    path: join(jdsDir, chosen.name),
    filename: chosen.name,
    ext: extname(chosen.name),
    candidates: byRecency.map(e => e.name),
  };
}

const CAPTURE_EXTENSIONS = new Set(['.md', '.txt', '.html', '.pdf']);

/** Shared allow-list for generated names and URL-based capture lookup. */
export function isSupportedCaptureExtension(extension) {
  return CAPTURE_EXTENSIONS.has(extension);
}

/**
 * Validate and return the raw posting URL, trimmed only at its outer edges.
 * URL identity deliberately hashes this value without serializing the URL object.
 *
 * @param {string} value
 * @returns {string}
 */
export function validateCaptureUrl(value) {
  const raw = String(value ?? '').trim();
  if (!/^https?:\/\//i.test(raw) || /[\\|\s\p{Cc}]/u.test(raw) || /%(?![\da-f]{2})/i.test(raw)) {
    throw new TypeError('url must be a valid absolute http(s) URL without internal whitespace, controls, backslashes, pipes, or malformed escapes');
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new TypeError('url must be a valid absolute http(s) URL');
  }
  const authority = /^https?:\/\/([^/?#]*)/i.exec(raw)?.[1] || '';
  if (!['http:', 'https:'].includes(parsed.protocol) || !authority || !parsed.hostname ||
      parsed.username || parsed.password || authority.includes('@')) {
    throw new TypeError('url must be an absolute http(s) URL with a hostname and no credentials');
  }
  return raw;
}

/**
 * The URL identity every capture filename carries.
 *
 * `archive-posting.mjs` writes `{date}_{company}_{role}_{sha256(url)[0:16]}` and
 * `capture-jd.mjs` writes the same identity with a `.md` extension, so a capture
 * can be found from the URL alone — no report number, no date, no re-scraped
 * company or role. Hashing the raw URL string (not a normalized form) is
 * deliberate: it is what the existing captures on disk already contain, and
 * changing it would orphan every one of them.
 *
 * @param {string} url
 * @returns {string} 16 lowercase hex characters.
 */
export function captureIdentity(url) {
  return createHash('sha256').update(String(url ?? '')).digest('hex').slice(0, 16);
}

/**
 * Find the capture written for `url`, if one exists.
 *
 * Used by `auto-pipeline` Step 0 to read a JD the user already captured instead
 * of opening a browser for it. Text captures are preferred over PDFs because
 * they are what the model reads directly; among equals the most recent wins.
 *
 * @param {string} jdsDir            Directory holding captures (usually jds/).
 * @param {string} url               The posting URL as it was captured.
 * @param {object} [opts]
 * @param {string[]} [opts.extensions] Supported extensions to consider, in preference order.
 * @returns {{path: string, filename: string, ext: string, candidates: string[]}|null}
 *   null when the URL is invalid or no regular non-symlink capture carries its identity.
 */
export function findCaptureForUrl(jdsDir, url, { extensions = ['.md', '.txt', '.html', '.pdf'] } = {}) {
  let raw;
  try {
    raw = validateCaptureUrl(url);
  } catch {
    return null;
  }

  const identity = captureIdentity(raw);
  let entries;
  try {
    entries = readdirSync(jdsDir);
  } catch {
    return null; // No captures directory yet — nothing to resolve, not an error.
  }

  const preferredExtensions = extensions
    .map(extension => String(extension).toLowerCase())
    .filter(extension => CAPTURE_EXTENSIONS.has(extension));
  const identitySuffix = new RegExp(`_${identity}(?:-(?:[2-9]|[1-9]\\d+))?$`);
  const matches = entries.filter(name => {
    // On a disk without extended attributes (exFAT), macOS keeps them in a
    // `._<name>` file beside each file. That is metadata, not a capture.
    if (name.startsWith('._')) return false;
    const extension = extname(name).toLowerCase();
    if (!CAPTURE_EXTENSIONS.has(extension) || !preferredExtensions.includes(extension)) return false;
    const stem = name.slice(0, -extname(name).length);
    return identitySuffix.test(stem);
  });
  if (matches.length === 0) return null;

  const rank = (name) => preferredExtensions.indexOf(extname(name).toLowerCase());
  const byPreference = matches
    .map(name => {
      try {
        const fileStat = lstatSync(join(jdsDir, name));
        if (!fileStat.isFile() || fileStat.isSymbolicLink()) return null;
        return { name, mtimeMs: fileStat.mtimeMs };
      } catch { return null; } // Missing or inaccessible files are not candidates.
    })
    .filter(Boolean)
    .sort((a, b) => rank(a.name) - rank(b.name) || b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  if (byPreference.length === 0) return null;

  const chosen = byPreference[0];
  return {
    path: join(jdsDir, chosen.name),
    filename: chosen.name,
    ext: extname(chosen.name),
    candidates: byPreference.map(e => e.name),
  };
}
