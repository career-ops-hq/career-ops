import { parseDate } from './parse-date.mjs';
import { OBSERVATIONAL_SCAN_HISTORY_STATUSES, parseScanHistoryLine, scanHistoryCell, scanHistoryDataLines } from './scan-history-columns.mjs';
import { canonicalJobKey, normalizeUrl, postingUrlRelation } from '../url-key.mjs';
import { postingLanguageKey } from '../url-key.mjs';

/** First present valid field wins. */
const CLOSE_FIELDS = [
  'validThrough',
  'applicationDeadline',
  'application_deadline',
  'endDate',
  'end_date',
  'closeDate',
  'close_date',
];

// The offset may be written with or without its colon ("+00:00" or "+0000");
// PHP's DATE_ISO8601 and Java formatters write the second form.
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * A posting close date is a calendar day, or absent.
 * A date-only string stays that day. A datetime keeps its date prefix unless
 * the input has an explicit Z or numeric offset, in which case the day is the
 * UTC calendar day. No zone is guessed from the machine.
 *
 * @param {unknown} value
 * @returns {string} `YYYY-MM-DD`, or `''`
 */
export function closesAtIso(value) {
  if (typeof value === 'string') return dayFromString(value);
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return '';
  for (const name of CLOSE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(value, name)) continue;
    const field = value[name];
    if (typeof field !== 'string') continue;
    const day = dayFromString(field);
    if (day) return day;
  }
  return '';
}

function dayFromString(raw) {
  const text = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return parseDate(text) ? text : '';
  const match = DATE_TIME.exec(text);
  if (!match) return '';
  const day = match[1];
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  const seconds = match[4] === undefined ? 0 : Number(match[4]);
  if (hours > 23 || minutes > 59 || seconds > 59) return '';
  if (!parseDate(day)) return '';
  const zone = match[6];
  if (!zone) return day;
  return utcCalendarDay(day, hours, minutes, seconds, match[5], zone);
}

function utcCalendarDay(day, hours, minutes, seconds, fraction, zone) {
  let offsetMinutes = 0;
  if (zone !== 'Z') {
    const match = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    if (!match) return '';
    const sign = match[1] === '+' ? 1 : -1;
    const offsetHours = Number(match[2]);
    const offsetMins = Number(match[3]);
    if (offsetHours > 14 || offsetMins > 59 || (offsetHours === 14 && offsetMins > 0)) return '';
    offsetMinutes = sign * (offsetHours * 60 + offsetMins);
  }
  const fractionMs = fraction ? Number(fraction.slice(1, 4).padEnd(3, '0')) : 0;
  const localAsUtc = Date.parse(
    `${day}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:`
    + `${String(seconds).padStart(2, '0')}.${String(fractionMs).padStart(3, '0')}Z`,
  );
  const utc = new Date(localAsUtc - offsetMinutes * 60 * 1000);
  if (Number.isNaN(utc.getTime())) return '';
  const year = utc.getUTCFullYear();
  if (year < 0 || year > 9999) return '';
  return utc.toISOString().slice(0, 10);
}

/**
 * @param {string} text
 * @returns {Map<string, string>}
 */
const sourcesByIndex = new WeakMap();

export function closeDatesByUrl(text) {
  const index = new Map();
  const sources = new Map();
  const added = new Set();
  for (const line of scanHistoryDataLines(text)) {
    if (!line.trim()) continue;
    const day = closesAtIso(scanHistoryCell(line, 'closes_at'));
    if (!day) continue;
    const row = parseScanHistoryLine(line);
    const key = normalizeUrl(row.url);
    if (!key) continue;
    const group = samePostingGroup(row.url);
    if (!sources.has(group)) sources.set(group, []);
    sources.get(group).push({ url: row.url, status: row.status, day });
    if (row.status === 'added') {
      added.add(key);
      index.set(key, day);
      continue;
    }
    if (added.has(key) && OBSERVATIONAL_SCAN_HISTORY_STATUSES.has(row.status)) continue;
    index.set(key, day);
  }
  sourcesByIndex.set(index, sources);
  return index;
}

/**
 * The group a dated row is filed under, so a lookup compares its URL with
 * usually a few rows and not with every dated row. postingUrlRelation() says 'same' only when
 * the two postingLanguageKey() keys are equal, or canonicalJobKey() reads both
 * keys as one job. Either way this value is equal too, so no 'same' pair is
 * split over two groups. A group can hold more than one posting: the relation
 * still decides.
 */
function samePostingGroup(url) {
  return canonicalJobKey(postingLanguageKey(url).key);
}

function srcParam(raw) {
  try {
    // Keep each value whole. Joining on "&" makes src=a%26b look like src=a&src=b,
    // and it makes a missing src look like an empty one.
    const values = [...new URL(String(raw).trim()).searchParams]
      .filter(([name]) => /^src$/i.test(name))
      .map(([, value]) => value);
    return JSON.stringify(values);
  } catch {
    return '[]';
  }
}

function closeDayFromSamePosting(sources, url) {
  let day = '';
  let pinned = false;
  let found = false;
  const wantedSrc = srcParam(url);
  // Greenhouse and SmartRecruiters fold on the posting id and ignore the
  // query. src is a different posting there, so the fallback must still see
  // it. A posting keyed by its URL needs no such check: postingUrlRelation()
  // already reads its query, and ignores src only on an ATS host that keeps
  // the posting in its path.
  const idKeyed = !canonicalJobKey(String(url ?? '')).includes('://');
  for (const source of sources) {
    if (postingUrlRelation(source.url, url) !== 'same') continue;
    if (idKeyed && srcParam(source.url) !== wantedSrc) continue;
    found = true;
    if (source.status === 'added') {
      pinned = true;
      day = source.day;
      continue;
    }
    if (pinned && OBSERVATIONAL_SCAN_HISTORY_STATUSES.has(source.status)) continue;
    day = source.day;
  }
  return found ? day : '';
}

/**
 * @param {ReadonlyMap<string, string>|null|undefined} index
 * @param {unknown} url
 * @returns {string}
 */
export function closeDateForUrl(index, url) {
  if (!index || typeof url !== 'string' || !url) return '';
  const key = normalizeUrl(url);
  if (key && index.has(key)) return index.get(key);
  const sources = sourcesByIndex.get(index);
  if (!sources) return '';
  return closeDayFromSamePosting(sources.get(samePostingGroup(url)) ?? [], url);
}
