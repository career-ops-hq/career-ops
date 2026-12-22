// @ts-check
// Incremental board reads: stop a read at postings an earlier scan already
// read and judged, and re-read each board in full on a fixed rotation.
//
// Why: a provider that walks every page of every board on every run asks a
// shared edge (Workday's Cloudflare WAF fronts every tenant) for the whole
// board each day, although almost all of it was read the day before. That
// volume is what the edge challenges, and once it does, every board behind it
// is refused for the rest of the run. A board sorted newest-first holds all of
// its new postings above the first page made only of known ones, so the pages
// past that point carry nothing a scan can add.
//
// That last sentence is only true of a posting set that was read WHOLE and
// judged under the settings still in force. A posting's presence in
// scan-history proves neither: a read cut short saved page 0 and nothing below
// it, and a changed title filter would now keep what an old row rejected. So
// "known" never comes from scan-history. It comes from a coverage record, one
// per portals.yml entry, that only a scan which read the board to its end (or
// down to a standing record) and saved its results may write:
//
//   keys         the postings that read covered
//   read_on      the day of the last whole read
//   since        the lower date bound that read was held to, or null
//   fingerprint  a hash of every setting that decides which postings are kept
//   due          covered postings that were already due again after that read
//   history      scan-history.tsv's size then (it is append-only: smaller now
//                means rows this record relied on were removed)
//
// Every failure mode falls to the safe side by omission. A partial read, a
// crash, a --dry-run or an undecided posting writes no record, so what it did
// not cover stays unknown and the next scan reads on past it.
//
// Not covered: a posting listed below older ones, and a change in this code's
// own filtering. Both wait for the board's next whole read.
//
// Contract with providers (kept pure: no file access, only ctx):
//   ctx.isKnownPosting(job) -> boolean  passed only when the stop is allowed.
//   jobs.boardRead                      'whole' (read to the board's end or the
//                                       --since bound) or 'known-stop'; absent
//                                       when anything went unread.
// A provider that sorts newest-first and declares `incremental: true` stops
// paging at the first non-empty page whose postings are all known. A caller
// that passes no predicate (scan-ats-full.mjs, verify-portals.mjs,
// discover-ats.mjs) gets the full read it always got.

import { createHash } from 'node:crypto';

/** Under the data root, one `<provider id>.json` each (provider-id-cache.mjs). */
export const BOARD_COVERAGE_DIR = 'data/cache/board-coverage';

/** Default for scan_history.full_read_every_days: each board is read in full at least once a week. */
export const DEFAULT_FULL_READ_EVERY_DAYS = 7;

/**
 * Days between full reads of one board, from portals.yml
 * `scan_history.full_read_every_days`. 1 reads every board in full on every
 * run (incremental reads off). Anything else invalid falls back to the default.
 *
 * @param {any} config - Parsed portals.yml.
 * @returns {number}
 */
export function resolveFullReadEveryDays(config) {
  const raw = config?.scan_history?.full_read_every_days;
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_FULL_READ_EVERY_DAYS;
}

/**
 * 32-bit FNV-1a. Stable across runs, platforms and Node versions, which is all
 * the rotation needs: the same board must land on the same day of the cycle.
 *
 * @param {string} s
 * @returns {number}
 */
function fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The identity a board keeps across runs: the endpoint it is read from, not
 * its display name or its position in portals.yml.
 *
 * @param {{ name?: string, api?: string, careers_url?: string }} entry
 * @param {string} providerId
 * @returns {string}
 */
export function boardRotationKey(entry, providerId) {
  const where = (typeof entry?.api === 'string' && entry.api)
    || (typeof entry?.careers_url === 'string' && entry.careers_url)
    || String(entry?.name ?? '');
  return `${providerId}|${where.trim().toLowerCase()}`;
}

/**
 * Whether `date` is this board's full-read day. Each board gets one fixed day
 * in every `everyDays`-day cycle, spread across the cycle by a hash of its
 * key, so a run re-reads about 1/everyDays of the boards in full and every
 * board is read in full once per cycle on consecutive daily runs.
 *
 * @param {string} boardKey - boardRotationKey().
 * @param {string} date - Local day, YYYY-MM-DD.
 * @param {number} everyDays
 * @returns {boolean}
 */
export function isFullReadDay(boardKey, date, everyDays) {
  if (!Number.isInteger(everyDays) || everyDays <= 1) return true;
  const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
  if (!Number.isFinite(day)) return true; // no usable date: never skip coverage
  return fnv1a(boardKey) % everyDays === ((day % everyDays) + everyDays) % everyDays;
}

/**
 * A provider's own stable posting id (`dedupKey`), so a posting whose URL slug
 * changes (a retitled Workday req) is still recognized. null when it has none:
 * such a posting is never known.
 *
 * @param {any} provider
 * @param {unknown} url
 * @returns {string|null}
 */
export function postingKey(provider, url) {
  if (provider?.incremental !== true || typeof provider.dedupKey !== 'function') return null;
  if (typeof url !== 'string' || !url) return null;
  try { return provider.dedupKey({ url }) || null; } catch { return null; }
}

// Records hold thousands of keys per provider: 72 bits each is enough.
const shortHash = (/** @type {string} */ s) => createHash('sha256').update(s).digest('base64url').slice(0, 12);

/**
 * Hash of the settings a board's postings were judged under. Give it whole
 * settings objects, not a list of filters, so a filter added later counts
 * without anyone remembering it here.
 *
 * @param {unknown} settings
 * @returns {string}
 */
export function settingsFingerprint(settings) {
  return shortHash(JSON.stringify(settings, (_k, v) => (v instanceof Map || v instanceof Set ? [...v] : v)));
}

/**
 * The coverage records of one scan run: the only source of ctx.isKnownPosting,
 * and the only writer of the proof behind it.
 *
 * @param {{
 *   store: { forProvider: (id: string) => ({ get: (k: string) => any, set: (k: string, v: any) => void } | undefined), save: () => Promise<void> },
 *   today: string,
 *   everyDays: number,
 *   since: string|null,
 *   historySize: number,
 *   settingsOf: (entry: any) => unknown,
 *   dueUrls: () => Iterable<string>,
 * }} opts
 *   `since` is this run's lower posted-date bound (YYYY-MM-DD). `dueUrls` gives
 *   the scan-history URLs nothing holds back any more, as of the call: a scan
 *   that takes one up again holds it back again.
 */
export function openBoardCoverage({ store, today, everyDays, since, historySize, settingsOf, dueUrls }) {
  const dueAtStart = [...dueUrls()];
  /** @type {Map<any, { provider: any, id: string, record: any, urls: string[] }>} */
  const pending = new Map();
  /** @type {Map<any, any>} */
  const standing = new Map();
  const idOf = (entry, provider) => `${boardRotationKey(entry, provider.id)}|${entry?.name ?? ''}`;
  const fingerprints = new Map();
  const fingerprintOf = (entry) => {
    if (!fingerprints.has(entry)) fingerprints.set(entry, settingsFingerprint(settingsOf(entry)));
    return fingerprints.get(entry);
  };
  const keyOf = (provider, url) => {
    const key = postingKey(provider, url);
    return key && shortHash(key);
  };

  /** The entry's record when it still proves coverage today, else null. */
  const standingRecord = (entry, provider) => {
    const r = store.forProvider(provider.id)?.get(idOf(entry, provider));
    if (!r || typeof r.keys !== 'string' || typeof r.read_on !== 'string') return null;
    const age = (Date.parse(today) - Date.parse(r.read_on)) / 86_400_000;
    if (!(age >= 0 && age < everyDays)) return null;
    if (r.fingerprint !== fingerprintOf(entry)) return null;
    // Postings older than the recorded bound were never judged.
    if (r.since !== null && !(since !== null && since >= r.since)) return null;
    if (!(historySize >= r.history)) return null;
    const keys = new Set(r.keys.split(' '));
    // A covered posting held back then and due again now must be read, wherever
    // on the board it sits. One that was due after that read too was judged by it.
    const judged = new Set(String(r.due ?? '').split(' '));
    for (const url of dueAtStart) {
      const key = keyOf(provider, url);
      if (key && keys.has(key) && !judged.has(key)) return null;
    }
    return { ...r, keys };
  };

  return {
    /**
     * ctx.isKnownPosting for this entry, or null when it must be read in full.
     * @param {any} entry @param {any} provider
     * @returns {((job: { url?: string }) => boolean) | null}
     */
    knownPostings(entry, provider) {
      standing.delete(entry);
      if (provider?.incremental !== true) return null;
      if (isFullReadDay(boardRotationKey(entry, provider.id), today, everyDays)) return null;
      const record = standingRecord(entry, provider);
      if (!record) return null;
      standing.set(entry, record);
      return (job) => record.keys.has(keyOf(provider, job?.url) ?? '');
    },

    /**
     * Note a finished read. Call it once its postings went through the filters;
     * nothing is written until commit().
     * @param {any} entry @param {any} provider @param {any} jobs
     */
    noteRead(entry, provider, jobs) {
      pending.delete(entry);
      if (provider?.incremental !== true) return;
      const base = jobs.boardRead === 'known-stop' ? standing.get(entry) : null;
      if (jobs.boardRead !== 'whole' && !base) return;
      const urls = jobs.map((/** @type {any} */ j) => j?.url);
      const keys = new Set(base ? base.keys : []);
      for (const url of urls) {
        const key = keyOf(provider, url);
        if (key) keys.add(key);
      }
      pending.set(entry, { provider, id: idOf(entry, provider), urls, record: {
        read_on: base ? base.read_on : today,
        since: base ? base.since : since,
        due: base ? base.due : null, // a whole read's is set at commit
        fingerprint: fingerprintOf(entry),
        keys: [...keys].sort().join(' '),
      } });
    },

    /**
     * Write the records of this run's reads. Call it only after every result
     * was saved, so a run that dies earlier leaves the old proof in place.
     * @param {{ historySize: number, undecidedUrls: Iterable<string> }} end
     *   `undecidedUrls`: postings this run neither kept nor rejected, to be
     *   looked at again next scan. Their boards get no record.
     */
    async commit({ historySize: size, undecidedUrls }) {
      const undecided = new Set(undecidedUrls);
      const dueNow = [...dueUrls()];
      for (const { provider, id, urls, record } of pending.values()) {
        if (urls.some((url) => undecided.has(url))) continue;
        const keys = new Set(record.keys.split(' '));
        const due = record.due
          ?? dueNow.map((url) => keyOf(provider, url)).filter((key) => key && keys.has(key)).join(' ');
        store.forProvider(provider.id)?.set(id, { ...record, due, history: size });
      }
      pending.clear();
      await store.save();
    },
  };
}
