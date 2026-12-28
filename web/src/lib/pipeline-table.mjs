/**
 * pipeline-table.mjs — line parsing of `data/pipeline.md` for the web read path.
 *
 * Split out of career-ops.ts for the same reason tracker-table.mjs exists: the
 * web reader of a user data file is exactly the kind of code that needs a
 * regression test running the REAL parser, and `node --test` (see
 * web/package.json) can only import plain .mjs — career-ops.ts pulls in `@/`
 * path aliases and Next-only modules.
 *
 * Everything here is pure: text in, rows out. No fs, no Next.
 */

/**
 * Split a career-ops data file into lines, tolerating CRLF.
 *
 * `data/` is gitignored (see .gitignore), so the repo-wide `eol=lf` policy in
 * .gitattributes does NOT reach the user's own pipeline.md / scan-history.tsv:
 * an editor, a sync client or any non-LF writer on Windows can leave CRLF
 * there. A plain `split("\n")` then leaves a trailing "\r" on every line, which
 * silently defeats any `$`-anchored row regex (JS `.` never matches \r) — the
 * file parses to zero rows and the UI just looks empty. Split on the line
 * break, not on "\n".
 *
 * @param {string} text
 * @returns {string[]}
 */
export function splitLines(text) {
  return text.split(/\r?\n/);
}

const LABELED_SEGMENT = /^(posted|trust|yrs|note|rank):\s(.*)$/i;

/** What a row points at: a posting URL, or a job description saved on disk
 *  (`local:jds/…`, the row modes/scan.md writes for a pasted posting). */
const ROW_TARGET = /^(?:https?:\/\/|local:\S)/i;

/**
 * The CLI appends a note to a row after a spaced em dash (`~~…~~ — skipped:
 * triage FAIL`, `… | PDF ✅ — via LinkedIn …`). The note is not a column, and
 * left in place it lands in the last cell: on a labeled row it turns
 * `posted: 2026-11-06` into `2026-11-06 — needs_confirmation: agency`, which
 * then fails the date check and loses the posting date.
 *
 * Only a note-shaped tail is cut, because the dash is also ordinary punctuation
 * inside a value: `rank: 4.2/5 — Strong match` and `USD 80k — 100k` keep it. A
 * tail that opens a label (`word:`) or names a URL is the note.
 */
const NOTE_TAIL = /^(?:[a-z][a-z_]*:|[^|]*?https?:\/\/)/i;
const cutNote = (cell) => {
  const m = cell.match(/\s\u2014\s(.*)$/);
  return m && NOTE_TAIL.test(m[1]) ? cell.slice(0, m.index).trim() : cell;
};

/** A struck-out cell (`~~URL | Co | Role~~`) keeps its text, without the marks. */
const unStrike = (cell) => cell.replace(/^~~+/, "").replace(/~~+$/, "").trim();

/** Parse data/pipeline.md — `- [ ] URL | Company | Role [| Location [| Compensation]] [| label: …]*`.
 *  The http(s) or `local:` cell is the URL, so `#NNN | URL | …` and a bare
 *  checkbox URL both survive. Company and role are the first two cells after that URL and
 *  are never labels: a `word:` there is text. Labels (`posted:`/`trust:`/`yrs:`/`note:`/`rank:`)
 *  start at the third cell after the URL, so they do not occupy location or
 *  compensation. Missing company and role stay empty. A row with neither an
 *  http(s) nor a `local:` cell is skipped. Further trailing columns are ignored.
 *  @param {string} md - content of data/pipeline.md.
 *  @returns {{url: string, company: string, role: string, location?: string, compensation?: string, done: boolean, postedAt?: string, rankStamp?: string}[]}
 */
export function parseInbox(md) {
  const jobs = [];
  for (const line of splitLines(md)) {
    // `- [!]` is a posting the CLI kept in Pending because its JD could not be
    // fetched (AGENTS.md, LinkedIn JD loading guard; modes/pipeline.md). It is
    // exactly the row that needs the user, so it belongs in the inbox.
    const m = line.match(/^\s*-\s*\[([ xX!])\]\s*(.+)$/);
    if (!m) continue;
    const all = m[2].split("|").map((s) => unStrike(cutNote(s.trim())));
    const urlIndex = all.findIndex((seg) => ROW_TARGET.test(seg));
    if (urlIndex < 0) continue;
    const labels = new Map();
    const positional = [];
    for (let i = urlIndex + 1; i < all.length; i++) {
      const seg = all[i];
      // Company and role sit in the two cells after the URL. Reading `word:`
      // there as a tag turned a real company or title into a dropped column.
      const lm = i >= urlIndex + 3 ? seg.match(LABELED_SEGMENT) : null;
      if (lm) labels.set(lm[1].toLowerCase(), lm[2].trim());
      else positional.push(seg);
    }
    // A `posted:` value is a date, so anything after a spaced em dash there is
    // the row's note even when it does not look like one.
    const postedRaw = labels.get("posted");
    const posted = postedRaw && !/^\d{4}-\d{2}-\d{2}$/.test(postedRaw)
      ? postedRaw.split(/\s\u2014\s/)[0].trim()
      : postedRaw;
    const rankStamp = labels.get("rank");
    const blocked = m[1] === "!";
    jobs.push({
      done: m[1].toLowerCase() === "x",
      // Present only on a `- [!]` row, so a row that never carried the mark
      // keeps the same shape it had before.
      ...(blocked ? { blocked: true } : {}),
      url: all[urlIndex],
      company: positional[0] ?? "",
      role: positional[1] ?? "",
      location: positional[2] || undefined, // optional 4th column (#1015)
      compensation: positional[3] || undefined, // optional 5th column (#1017); 6th+ ignored
      // the row's own posting date (scan.mjs `posted:` label) — a more direct
      // freshness signal than the scan-history join, which stays as fallback
      postedAt: posted && /^\d{4}-\d{2}-\d{2}$/.test(posted) ? posted : undefined,
      // Absent unless the row carries a rank label. A present-but-undefined
      // key fails deep equality on rows that were never ranked.
      ...(rankStamp ? { rankStamp } : {}),
    });
  }
  return jobs;
}
