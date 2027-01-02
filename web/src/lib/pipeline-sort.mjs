/**
 * Compare tracker row identifiers as numbers. They arrive from the Markdown
 * tracker as strings, so a plain localeCompare would put #10 before #2.
 *
 * @param {{ n?: string }} a
 * @param {{ n?: string }} b
 */
export function compareTrackerNumbers(a, b) {
  return Number(a?.n) - Number(b?.n);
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
