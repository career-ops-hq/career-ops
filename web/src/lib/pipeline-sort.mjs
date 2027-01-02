/**
 * Compare tracker row identifiers as numbers. They arrive from the Markdown
 * tracker as strings, so a plain localeCompare would put #10 before #2.
 *
 * A row with no usable identifier (missing, blank or non-numeric) yields NaN,
 * so sortRows() keeps it out of the numbered ordering instead of sorting it as
 * row 0.
 *
 * @param {{ n?: string }} a
 * @param {{ n?: string }} b
 */
export function compareTrackerNumbers(a, b) {
  return rowNumber(a) - rowNumber(b);
}

function rowNumber(row) {
  const raw = row?.n;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw !== "string" || raw.trim() === "") return NaN;
  const value = Number(raw);
  return Number.isFinite(value) ? value : NaN;
}

/**
 * Order tracker rows by row number, leaving rows with no usable number in the
 * slots they already occupy. The numbered rows are sorted among themselves
 * with compareTrackerNumbers, so a blank row between two numbered rows neither
 * splits the ordering nor moves.
 *
 * @param {Array<{ n?: string }>} rows
 * @param {1 | -1} [dir]
 * @returns {Array<{ n?: string }>} A new array; the input is not mutated.
 */
export function sortTrackerRows(rows, dir = -1) {
  const out = [...rows];
  const slots = [];
  for (let i = 0; i < out.length; i++) {
    if (!Number.isNaN(compareTrackerNumbers(out[i], out[i]))) slots.push(i);
  }
  const ordered = slots.map((i) => out[i]).sort((a, b) => compareTrackerNumbers(a, b) * dir);
  slots.forEach((slot, index) => {
    out[slot] = ordered[index];
  });
  return out;
}

export const DEFAULT_SORT = { key: "score", dir: -1 };

// Tabs whose rows were sent: the date that matters there is the application date.
const APPLIED_DATE_TABS = new Set(["APPLIED", "RESPONDED", "ASSESSMENT", "INTERVIEW", "OFFER", "HIRED"]);

/**
 * The sort a tab opens with when the URL carries none.
 *
 * @param {string | null | undefined} tab
 * @returns {{ key: string, dir: -1 }}
 */
export function defaultSortForTab(tab) {
  return APPLIED_DATE_TABS.has(String(tab ?? "").toUpperCase()) ? { key: "applied", dir: -1 } : { ...DEFAULT_SORT };
}

/**
 * The Pipeline sort from the URL. No sort param means the default (score,
 * best fit first); an explicit param, including one a saved view writes, wins.
 *
 * @param {string | null | undefined} sortParam
 * @param {string | null | undefined} dirParam
 * @param {readonly string[]} keys
 * @param {string | null | undefined} [tab] the active tab, which picks the default key
 * @returns {{ key: string, dir: 1 | -1 }}
 */
export function resolveSort(sortParam, dirParam, keys, tab) {
  if (sortParam == null) {
    return { key: defaultSortForTab(tab).key, dir: dirParam === "1" ? 1 : -1 };
  }
  return { key: keys.includes(sortParam) ? sortParam : "score", dir: dirParam === "1" ? 1 : -1 };
}

/** True when the role was listed again under a new URL, or the newest repost
 *  date is later than the first posted date. */
export function isReposted(row) {
  if (row?.relisted) return true;
  const reposted = row?.repostedAt;
  if (!reposted) return false;
  return !row.postedAt || reposted > row.postedAt;
}
