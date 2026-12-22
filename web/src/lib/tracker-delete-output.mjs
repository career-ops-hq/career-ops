/**
 * Read the report a `tracker.mjs delete` run leaves behind out of its stderr.
 *
 * The script names the removed row's report in one of two lines:
 *
 *   dry-run  (report file would be orphaned: [42](../reports/042-beta.md))
 *   real     Note: report file may now be orphaned — [42](../reports/042-beta.md)
 *
 * The value is the tracker's Report CELL, a markdown link, so it ends in `)`.
 * The pattern this replaces stopped its capture at the first `)` and required
 * the dash to follow "orphaned" with no space, so it matched neither line and
 * the confirm dialog's "report file is left on disk" notice never showed.
 *
 * Each line is matched whole and by its own shape, so the trailing `)` of the
 * dry-run line is never confused with the one that closes the link.
 *
 * @param {string | undefined | null} stderr - Everything the script wrote to stderr.
 * @returns {string | null} The report's path as the tracker links it, without
 *   leading `../`; the raw cell when it is not a link; null when no report is named.
 */
export function parseOrphanReport(stderr) {
  for (const line of String(stderr ?? "").split(/\r?\n/)) {
    const cell =
      line.match(/^\(report file would be orphaned: (.*)\)\s*$/)?.[1] ??
      line.match(/^Note: report file may now be orphaned — (.*)$/)?.[1];
    if (cell === undefined) continue;
    const text = cell.trim();
    if (!text) return null;
    const link = text.match(/^\[[^\]]*\]\((.+)\)$/);
    return link ? link[1].trim().replace(/^(?:\.\.\/)+/, "") : text;
  }
  return null;
}

/**
 * Read a `tracker.mjs delete` run that refused to remove anything because the
 * number is on more than one row (#49). The script exits 3 and says so on its
 * first stderr line, naming the tracker it read:
 *
 *   Application #42 is on 2 rows in /home/u/career-ops/data/applications.md; nothing was removed.
 *
 * With --expect-row, rows that differ only in Status share the hash, and the
 * line reads instead:
 *
 *   2 rows numbered 42 in /home/u/career-ops/data/applications.md match --expect-row (they differ only in Status); nothing was removed.
 *
 * @param {string | undefined | null} stderr - Everything the script wrote to stderr.
 * @returns {{ matches: number, tracker: string } | null} The row count and the
 *   tracker path, or null when the run was not refused for that.
 */
export function parseAmbiguousMatches(stderr) {
  const text = String(stderr ?? "");
  const m =
    text.match(/^Application #\d+ is on (\d+) rows in (.+); nothing was removed\.\s*$/m) ??
    text.match(/^(\d+) rows numbered \d+ in (.+) match --expect-row \(they differ only in Status\); nothing was removed\.\s*$/m);
  return m ? { matches: Number(m[1]), tracker: m[2] } : null;
}

/**
 * Read the hash of the row a `tracker.mjs delete --dry-run` would remove, from
 * its `(row identity: <sha256>)` line. Sent back as `--expect-row` on the real
 * delete, it binds the write to the row the preview showed.
 *
 * @param {string | undefined | null} stderr - Everything the script wrote to stderr.
 * @returns {string | null} The lowercase SHA-256 hex digest, or null when absent.
 */
export function parseRowIdentity(stderr) {
  return String(stderr ?? "").match(/^\(row identity: ([a-f0-9]{64})\)\s*$/m)?.[1] ?? null;
}
