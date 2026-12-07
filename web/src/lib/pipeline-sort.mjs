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

/**
 * The Pipeline sort from the URL. No sort param means the default (score,
 * best fit first); an explicit param, including one a saved view writes, wins.
 *
 * @param {string | null | undefined} sortParam
 * @param {string | null | undefined} dirParam
 * @param {readonly string[]} keys
 * @returns {{ key: string, dir: 1 | -1 }}
 */
export function resolveSort(sortParam, dirParam, keys) {
  if (sortParam == null) {
    return { key: DEFAULT_SORT.key, dir: dirParam === "1" ? 1 : -1 };
  }
  return { key: keys.includes(sortParam) ? sortParam : "score", dir: dirParam === "1" ? 1 : -1 };
}

/** True when the newest repost date is later than the first posted date. */
export function isReposted(row) {
  const reposted = row?.repostedAt;
  if (!reposted) return false;
  return !row.postedAt || reposted > row.postedAt;
}
