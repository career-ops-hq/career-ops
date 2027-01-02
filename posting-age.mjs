#!/usr/bin/env node
// Reads the posting date a job description carries and how many days old it is.
// batch-runner.sh uses it to treat a requisition posted long ago as stale.
//
//   node posting-age.mjs <jd-file> [--today YYYY-MM-DD]
//
// Prints "<days>\t<YYYY-MM-DD>" when the text has a labelled posting date, and
// nothing otherwise. A closing date, a copyright year, or a bare date is never
// read as the posting date.
import { readFileSync } from 'node:fs';
import { localToday } from './lib/local-today.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { flagValue, validateFlags } from './lib/cli-flags.mjs';
import { getCareerOpsRoot, resolveUserPath } from './path-resolver.mjs';

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const LABEL = '(?:date\\s*posted|datePosted|posting\\s*date|posted(?:\\s+on|\\s+date)?|date\\s*opened|open\\s*date)';
const SEP = '["\']?\\s*[:=]?\\s*["\']?\\s*';

const FORMS = [
  { re: new RegExp(`${LABEL}${SEP}(\\d{4})-(\\d{2})-(\\d{2})`, 'gi'), pick: (m) => [m[1], m[2], m[3]] },
  { re: new RegExp(`${LABEL}${SEP}${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})`, 'gi'), pick: (m) => [m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], m[2]] },
  { re: new RegExp(`${LABEL}${SEP}(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\.?,?\\s+(\\d{4})`, 'gi'), pick: (m) => [m[3], MONTHS[m[2].slice(0, 3).toLowerCase()], m[1]] },
  { re: new RegExp(`${LABEL}${SEP}(\\d{1,2})/(\\d{1,2})/(\\d{4})`, 'gi'), pick: (m) => [m[3], m[1], m[2]], dayFirstFallback: true },
];

const iso = (y, mo, d) => {
  const t = Date.UTC(Number(y), Number(mo) - 1, Number(d));
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== Number(mo) - 1 || dt.getUTCDate() !== Number(d)) return null;
  return dt.toISOString().slice(0, 10);
};

/**
 * The newest labelled posting date in `text` as YYYY-MM-DD, or null. Prose can
 * hold an older labelled date ("results posted 2020-01-02"), so a posting is
 * only as old as its most recent one.
 */
export function postingDate(text) {
  const body = String(text ?? '');
  let newest = null;
  for (const { re, pick, dayFirstFallback } of FORMS) {
    for (const m of body.matchAll(re)) {
      const [y, mo, d] = pick(m);
      const date = iso(y, mo, d) ?? (dayFirstFallback ? iso(y, d, mo) : null);
      if (date && (!newest || date > newest)) newest = date;
    }
  }
  return newest;
}

/** Whole days from the posting date to `today` (YYYY-MM-DD), 0 for a future date, null with no date. */
export function postingAgeDays(text, today = localToday()) {
  const date = postingDate(text);
  if (!date) return null;
  const days = Math.floor((Date.parse(today) - Date.parse(date)) / 86400000);
  return Number.isFinite(days) ? Math.max(0, days) : null;
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  validateFlags(args, ['--today', '--help', '-h'], 'Usage: node posting-age.mjs <jd-file> [--today YYYY-MM-DD]', { valueFlags: ['--today'], requireOperand: true });
  const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--today');
  const today = flagValue(args, '--today');
  if (file) {
    let text = '';
    try { text = readFileSync(resolveUserPath(file, getCareerOpsRoot()), 'utf8'); } catch { /* an unreadable file has no date */ }
    const date = postingDate(text);
    if (date) console.log(`${postingAgeDays(text, today)}\t${date}`);
  }
}
