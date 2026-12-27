/**
 * lib/output-names.mjs — the one filename standard for generated artifacts in
 * `output/` (career-ops-hq/career-ops#6667).
 *
 *   {NNN}-{company-slug}-{kind}-{candidate-slug}-{YYYY-MM-DD}[-{variant}].{ext}
 *   024-zep-cv-david-gitman-2026-11-07.pdf
 *
 * The report number leads, so a directory listing groups every artifact of one
 * application together and sorts in the same order as `reports/`.
 *
 * - `NNN` is the report number, zero-padded to three digits.
 * - `company-slug` is read from `reports/NNN-{slug}-{date}.md`, never derived
 *   again from the company name, so a CV and its cover letter cannot disagree
 *   with each other or with the report.
 * - `kind` is `cv` or `cover`.
 * - `candidate-slug` is the kebab-case name from `config/profile.yml`. A name
 *   with no Latin letter or digit ("张伟") keeps its own script; see nameSlug().
 * - `variant` is optional and comes from a closed list, so an alternate copy
 *   (`ats`, `canva`) never collides with the plain one.
 *
 * Files with no report keep the names they have today: this module only names
 * what has a report number.
 *
 * Pure functions plus one filesystem lookup (`slugFromReport`). No state.
 */

import { existsSync, readdirSync } from 'node:fs';
import { asciiFold } from './ascii-fold.mjs';

export const KINDS = Object.freeze(['cv', 'cover']);
export const VARIANTS = Object.freeze(['ats', 'canva']);

/** Kebab-case a free-text value: lowercase ASCII letters and digits, single dashes. */
export function kebab(value) {
  // asciiFold also maps the Latin letters NFKD leaves whole (ø, ß, ł, đ, æ),
  // so "Ørsted" is "orsted", not "rsted".
  return asciiFold(value).replace(/ /g, '-');
}

/** The most UTF-8 bytes an own-script slug takes on its own. */
const OWN_SCRIPT_MAX_BYTES = 60;
/**
 * Maximum basename length in UTF-8 bytes that leaves headroom for
 * writeFileAtomic()'s `.{basename}.{pid}.{timestamp}.{uuid}.tmp` suffix (~65 B)
 * under the 255-byte POSIX NAME_MAX limit.
 */
const ATOMIC_BASENAME_MAX_BYTES = 185;

/** Cut `value` at a complete Unicode code point so its UTF-8 length stays within `maxBytes`. */
export function truncateUtf8(value, maxBytes) {
  let out = '';
  for (const char of String(value ?? '')) {
    if (Buffer.byteLength(out + char) > maxBytes) break;
    out += char;
  }
  return out.replace(/-+$/, '');
}

/**
 * kebab() for a person's name, or for a label no other reader derives again.
 * Text with no Latin letter or digit folds to '' there; here it keeps its own
 * letters, as fileWords() in lib/upload-name.mjs and captureSlug() in
 * jd-capture.mjs do. Every value kebab() can name is unchanged.
 *
 * Not for the company of a standard name: companySlug() in web/ derives that
 * slug again, and must get the same answer.
 */
export function nameSlug(value) {
  const ascii = kebab(value);
  if (ascii) return ascii;
  const words = String(value ?? '').normalize('NFC').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).join('-');
  return truncateUtf8(words, OWN_SCRIPT_MAX_BYTES);
}

/** True for a YYYY-MM-DD string that is a real calendar date (not 2026-02-30). */
export function isRealDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const when = new Date(`${m[0]}T00:00:00Z`);
  return when.getUTCFullYear() === y && when.getUTCMonth() === mo - 1 && when.getUTCDate() === d;
}

/** Zero-pad a report number to three digits; throws on anything that is not a positive integer. */
export function padReportNum(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text) || Number(text) < 1) {
    throw new Error(`Invalid report number "${value}": expected a positive integer.`);
  }
  return text.padStart(3, '0');
}

/**
 * Build a standard artifact filename.
 *
 * @param {object} p
 * @param {string|number} p.report - Report number (NNN).
 * @param {string} p.company - Company slug, as read from the report filename.
 * @param {'cv'|'cover'} p.kind
 * @param {string} p.candidate - Candidate name or slug; slugged here with nameSlug().
 * @param {string} p.date - YYYY-MM-DD.
 * @param {string} [p.variant] - One of VARIANTS.
 * @param {string} [p.ext='pdf']
 * @returns {string}
 */
export function buildOutputName({ report, company, kind, candidate, date, variant, ext = 'pdf' }) {
  if (!KINDS.includes(kind)) throw new Error(`Invalid kind "${kind}": use ${KINDS.join(' or ')}.`);
  if (variant !== undefined && !VARIANTS.includes(variant)) {
    throw new Error(`Invalid variant "${variant}": use ${VARIANTS.join(' or ')}.`);
  }
  if (!isRealDate(date)) throw new Error(`Invalid date "${date}": expected a real YYYY-MM-DD date.`);
  const companySlug = kebab(company);
  let candidateSlug = nameSlug(candidate);
  if (!companySlug) throw new Error('A company slug is required.');
  if (!candidateSlug) throw new Error('A candidate name is required.');
  const extension = String(ext).replace(/^\./, '');
  if (!/^[a-z0-9]+$/i.test(extension)) throw new Error(`Invalid extension "${ext}".`);
  const num = padReportNum(report);
  const tail = variant ? `-${date}-${variant}.${extension}` : `-${date}.${extension}`;
  const prefix = `${num}-${companySlug}-${kind}-`;
  if (!isSlug(candidateSlug)) {
    const budget = ATOMIC_BASENAME_MAX_BYTES - Buffer.byteLength(prefix) - Buffer.byteLength(tail);
    if (budget > 0 && Buffer.byteLength(candidateSlug) > budget) {
      candidateSlug = truncateUtf8(candidateSlug, budget) || [...candidateSlug][0];
    }
  }
  const name = `${prefix}${candidateSlug}${tail}`;
  // A name this module cannot read back without already knowing the company is
  // not a standard name: `the-cv-centre` + a cover letter would carry both
  // `-cv-` and `-cover-`. Refuse it, so a caller falls back to its legacy name
  // instead of writing a file the readers would have to guess about.
  if (!parseOutputName(name)) {
    throw new Error(`Ambiguous name "${name}": the company or candidate carries a "cv"/"cover" word, so the kind cannot be read back. Use the legacy name.`);
  }
  return name;
}

/** The documented slug syntax: lowercase ASCII letters and digits, single dashes. */
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** True for a slug `kebab()` could have produced. */
export function isSlug(value) {
  return SLUG_RE.test(String(value ?? ''));
}

/**
 * Read a standard name back into its parts, or null when it is not one.
 *
 * Both slugs are free-length and may themselves contain `cv` or `cover`
 * (`acme-cv-tools`, `robin-cover-jones`), so the name alone can be ambiguous.
 * Two ways to read it:
 *
 * - With `company` (the slug read from the report, which is what
 *   `buildOutputName` was given): the name must start with `{company}-`, the
 *   kind token follows it, and everything after that is the candidate. This
 *   resolves any name the builder writes, whatever its slugs contain.
 * - Without `company`: the split anchors on the one `-{kind}-` token in the
 *   name. A name with more than one `-cv-` or `-cover-` is ambiguous and
 *   reads as not standard.
 *
 * Either way the company must be kebab-case (lowercase ASCII, single dashes),
 * the candidate must be a slug nameSlug() could have produced, and the date must
 * be a real calendar date.
 *
 * @param {string} name - A basename.
 * @param {{company?: string}} [opts]
 * @returns {{report: string, company: string, kind: string, candidate: string, date: string, variant: string|null, ext: string}|null}
 */
export function parseOutputName(name, { company: knownCompany } = {}) {
  const m = /^(\d{3,})-(.+)\.([a-z0-9]+)$/i.exec(String(name).normalize('NFC'));
  if (!m) return null;
  const [, report, rest, ext] = m;
  if (/^0+$/.test(report)) return null;
  const variantAlt = VARIANTS.join('|');
  const tail = new RegExp(`-(\\d{4}-\\d{2}-\\d{2})(?:-(${variantAlt}))?$`).exec(rest);
  if (!tail) return null;
  const head = rest.slice(0, tail.index);
  let company;
  let kind;
  let candidate;
  if (knownCompany) {
    const prefix = `${knownCompany}-`;
    if (!head.startsWith(prefix)) return null;
    const after = head.slice(prefix.length);
    kind = KINDS.find((k) => after.startsWith(`${k}-`));
    if (!kind) return null;
    company = knownCompany;
    candidate = after.slice(kind.length + 1);
  } else {
    const hits = KINDS.flatMap((k) => {
      const token = `-${k}-`;
      const found = [];
      for (let i = head.indexOf(token); i !== -1; i = head.indexOf(token, i + 1)) found.push({ k, token, i });
      return found;
    });
    if (hits.length !== 1) return null;
    const { k, token, i } = hits[0];
    kind = k;
    company = head.slice(0, i);
    candidate = head.slice(i + token.length);
  }
  if (!isSlug(company) || !candidate || nameSlug(candidate) !== candidate) return null;
  if (!isRealDate(tail[1])) return null;
  return {
    report,
    company,
    kind,
    candidate,
    date: tail[1],
    variant: tail[2] ?? null,
    ext: ext.toLowerCase(),
  };
}

/**
 * The company slug of a report, read from its filename `reports/NNN-{slug}-{date}.md`.
 *
 * Two reports can carry the same number — verify-pipeline.mjs Check 9 warns
 * about that state — so the slug is only read when exactly one file has it.
 * The number names a file, and a name that fits two of them fits neither:
 * this slug becomes the company in an attached PDF's filename, and the caller
 * falls back to the tracker row's own company when it is null.
 *
 * @param {string|number} report - Report number.
 * @param {string} reportsDir - Absolute path to the `reports/` directory.
 * @returns {string|null} The slug, or null when no report carries that number
 *   or more than one does.
 */
export function slugFromReport(report, reportsDir) {
  const matches = reportSlugs(report, reportsDir);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Every company slug carried by a real report file for `report`, sorted.
 *
 * More than one entry means the number names several reports: the caller needs
 * to say so rather than call the number unknown, which is what a bare
 * slugFromReport() null leaves it able to report.
 *
 * @param {string|number} report - Report number.
 * @param {string} reportsDir - Absolute path to the `reports/` directory.
 * @returns {string[]}
 */
export function reportSlugs(report, reportsDir) {
  let num;
  try { num = padReportNum(report); } catch { return []; }
  if (!existsSync(reportsDir)) return [];
  const reportName = new RegExp(`^${num}-(.+)-(\\d{4}-\\d{2}-\\d{2})\\.md$`);
  return readdirSync(reportsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => reportName.exec(entry.name))
    .filter((match) => match && isRealDate(match[2]))
    .map((m) => kebab(m[1]))
    .filter(Boolean)
    .sort();
}

/**
 * The one report file in `names` that carries `report`'s number, or null.
 *
 * Both spellings of the number are accepted, because a tracker row stores what
 * the reservation printed (`42`) while the file on disk is zero-padded
 * (`042-acme-2026-01-01.md`). A number that two files carry resolves to
 * nothing rather than to whichever name sorts first: a caller that picks one
 * silently tailors, drafts or names a file for the wrong application.
 *
 * @param {string|number} report - Report number, padded or not.
 * @param {string[]} names - Entry names listed from the reports directory.
 * @returns {string|null} The single matching file name, or null.
 */
/**
 * True for a report-number reservation sentinel: `042-RESERVED.md`.
 *
 * reserve-report-num.mjs creates it before the worker runs and removes it on
 * `--release`, so it sits beside the report it reserves for the whole run. It
 * is not a report: counting it makes one report read as two.
 *
 * @param {string} name - A file name from reports/.
 * @returns {boolean}
 */
export function isReservedReportName(name) {
  return /^\d+-RESERVED\.md$/i.test(String(name ?? ''));
}

/**
 * Every real report file in `names` that carries `report`'s number.
 *
 * Reservation sentinels are left out, so a report with its reservation beside
 * it is one match rather than two. More than one entry is the caller's cue that
 * the number is shared and the caller must say so instead of picking one.
 *
 * @param {string|number} report - Report number, padded or not.
 * @param {string[]} names - Entry names listed from the reports directory.
 * @returns {string[]}
 */
export function findReportNames(report, names) {
  let num;
  try { num = padReportNum(report); } catch { return []; }
  const wanted = Number(num);
  return (Array.isArray(names) ? names : []).filter((name) => {
    const text = String(name);
    if (isReservedReportName(text)) return false;
    const parsed = /^(\d+)-.*\.md$/i.exec(text);
    return parsed !== null && Number(parsed[1]) === wanted;
  });
}

export function findReportName(report, names) {
  const matches = findReportNames(report, names);
  return matches.length === 1 ? matches[0] : null;
}
