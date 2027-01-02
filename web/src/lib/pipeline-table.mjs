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
import { unescapeMarkdownField } from "./core/pipeline-sections.mjs";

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

/** The leading checkbox of an entry. `!` is a blocked row kept in Pending
 *  (`- [!] {url} — JD unavailable; paste text or provide employer URL`). */
const CHECKBOX = /^\s*-\s*\[([ xX!])\]\s*(.+)$/;

/** A trailing note in one cell: what comes after the first spaced em dash is
 *  the note, the rest is the value the cell held. */
const TRAILING_NOTE = /^(.*?)\s+—\s+(.+)$/;

/** The spaced ASCII `--` note separator that modes/es and modes/ko pipeline
 *  docs write on blocked and finished rows. An ordinary open row can carry
 *  ` -- ` inside a field (`Remote -- US only`), so it is only split there on
 *  blocked and finished rows, and on a bare URL row that has no field to
 *  protect. */
const ASCII_TRAILING_NOTE = /^(.*?)\s+--\s+(.+)$/;

/** Parse data/pipeline.md — `- [ ] URL | Company | Role [| Location [| Compensation]] [| label: …]*`.
 *  The http(s) or `local:` cell is the URL, so `#NNN | URL | …` and a bare
 *  checkbox URL both survive. Company and role are the first two cells after that URL and
 *  are never labels: a `word:` there is text. Labels (`posted:`/`trust:`/`yrs:`/`note:`/`rank:`)
 *  start at the third cell after the URL, so they do not occupy location or
 *  compensation. Missing company and role stay empty. A row with neither an
 *  http(s) nor a `local:` cell is skipped. Further trailing columns are ignored.
 *  `url` is the posting's own address: the backslash scan.mjs stores before
 *  `[`, `]` and `\` is dropped, since a browser would open another page with it.
 *  A blocked `- [!]` row is pending and marked `needsUser`. A struck-out
 *  `~~…~~` entry is finished and marked `expired`; its cells come from inside
 *  the wrapper and the reason after it is the row's note (#9162). A trailing
 *  ` — note` is split off the last cell — always on finished and blocked rows,
 *  when the URL itself is the last cell, and on a pending row only when it has
 *  columns beyond URL, company and role, so an em dash inside a three-column
 *  role title stays put — and `posted:` still parses (#9162). The ASCII `--`
 *  note form is split on blocked and finished rows and on a bare URL row, so
 *  an open row keeps a field like `Remote -- US only`; both separators split
 *  at the earliest one. The columns are counted from the URL cell, so a report
 *  prefix (`#143 |`) changes nothing.
 *  @param {string} md - content of data/pipeline.md.
 *  @returns {{url: string, company: string, role: string, location?: string, compensation?: string, done: boolean, postedAt?: string, rankStamp?: string, needsUser?: true, expired?: true, note?: string}[]}
 */
export function parseInbox(md) {
  const jobs = [];
  for (const line of splitLines(md)) {
    const m = line.match(CHECKBOX);
    if (!m) continue;
    const needsUser = m[1] === "!";
    let done = m[1].toLowerCase() === "x";
    let body = m[2].trim();
    let expired = false;
    let note = "";
    if (body.startsWith("~~")) {
      // An expired entry wraps its cells in `~~…~~` and puts the reason after.
      expired = true;
      done = true;
      const close = body.indexOf("~~", 2);
      if (close < 0) {
        body = body.slice(2);
      } else {
        note = body.slice(close + 2).trim().replace(/^[—–-]\s*/, "").trim();
        body = body.slice(2, close);
      }
    }
    const all = body.split("|").map((s) => s.trim());
    const urlIndex = all.findIndex((seg) => ROW_TARGET.test(seg));
    if (urlIndex < 0) continue;
    const last = all.length - 1;
    // `rank: 4.2/5 — Strong match` and `note: …` carry the dash inside their
    // own value, so neither cell is split.
    const lastLabel = all[last]?.match(LABELED_SEGMENT);
    const keepsDash = lastLabel && (lastLabel[1].toLowerCase() === "rank" || lastLabel[1].toLowerCase() === "note");
    // Columns are counted from the URL, not from the start of the row, so a
    // report prefix (`#143 |`) does not look like an extra column. A bare URL
    // row ends on its URL cell and has no role title to protect.
    const bareUrl = last === urlIndex;
    const columnsPastUrl = all.length - 1 - urlIndex;
    // A bare URL row has no role or location cell to protect, so its ASCII
    // note is read whether the row is open or checked — the target stays the
    // same across Skip and Undo.
    const allowAsciiNote = done || needsUser || bareUrl;
    if (!note && !keepsDash && (allowAsciiNote || columnsPastUrl >= 3)) {
      const em = all[last].match(TRAILING_NOTE);
      const ascii = allowAsciiNote ? all[last].match(ASCII_TRAILING_NOTE) : null;
      const split = em && ascii ? (ascii[1].length < em[1].length ? ascii : em) : (em ?? ascii);
      if (split) {
        all[last] = split[1].trim();
        note = split[2].trim();
      }
    }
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
    const posted = labels.get("posted");
    const rankStamp = labels.get("rank");
    jobs.push({
      done,
      url: unescapeMarkdownField(all[urlIndex]),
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
      // Same rule for the three row states below: absent unless the row has it.
      ...(needsUser ? { needsUser: true } : {}),
      ...(expired ? { expired: true } : {}),
      ...(note ? { note } : {}),
    });
  }
  return jobs;
}
