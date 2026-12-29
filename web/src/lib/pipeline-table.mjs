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

/**
 * The row envelope, matching what the core writes (`lib/pipeline-md.mjs`):
 * `- [ ]` pending, `- [x]` processed, and `- [!]` blocked — the JD could not be
 * loaded, so the row is waiting on the user (`AGENTS.md`, LinkedIn JD loading
 * guard, step 4). `[!]` rows are the ones a reader most needs to see, and the
 * web reader dropped every one of them.
 */
const ROW = /^\s*-\s*\[([ xX!])\]\s*(.+)$/;

/** The `~~…~~` wrapper an expired entry is written with, at the start of the
 *  body only: `~` is a legal URL character, so a line-wide search truncates
 *  real URLs. An unclosed wrapper still reads as expired. */
const STRIKETHROUGH = /^~~([\s\S]*?)~~/;

/**
 * A note the core appends after the cells, separated by an em dash:
 * `… | 3.6/5 | PDF ✅ — via LinkedIn https://…`, and on a blocked row
 * `- [!] {url} — JD unavailable; …`.
 *
 * Only two places need it cut away, and both are places where the note is not
 * text the reader can use:
 *
 *  - a **typed** label (`posted:`, `trust:`, `yrs:`) whose value is a date or a
 *    number. `posted: 2026-11-06 — needs_confirmation: agency` fails the date
 *    check, so the row lost its posting date entirely;
 *  - a **blocked or struck-out row whose body is only the URL**, where the note
 *    otherwise becomes the URL's own cell and the address comes back with prose
 *    glued to it.
 *
 * `rank: 4.2/5 — Strong match` keeps its dash: there the text after it is the
 * ranking's own rationale, which the inbox shows.
 */
const TYPED_LABEL = /^(posted|trust|yrs)$/i;

/**
 * The two cells an evaluated row carries after its role: the score
 * (`3.6/5`) and the PDF flag (`PDF ✅`). Neither is a location, and reading
 * them positionally put the score in the location column and the flag in the
 * compensation column on every evaluated row the inbox showed.
 *
 * Only cells after the company and role are read this way, so a company
 * actually named "PDF Solutions" is still a company.
 */
const SCORE_CELL = /^\d(?:\.\d+)?\/5$/;
const PDF_CELL = /^PDF\b/i;

/** The first ` — ` or ` -- ` at or after `from`, as its start and end. */
function firstNoteSeparator(body, from) {
  let best = { start: -1, end: -1 };
  for (const sep of [" — ", " -- "]) {
    const at = body.indexOf(sep, from);
    if (at >= 0 && (best.start < 0 || at < best.start)) best = { start: at, end: at + sep.length };
  }
  return best;
}

function splitTypedLabelValue(value) {
  const dash = firstNoteSeparator(value, 0);
  if (dash.start < 0) return { value, note: "" };
  return { value: value.slice(0, dash.start).trim(), note: value.slice(dash.end).trim() };
}

/** What a row points at: a posting URL, or a job description saved on disk
 *  (`local:jds/…`, the row modes/scan.md writes for a pasted posting). */
const ROW_TARGET = /^(?:https?:\/\/|local:\S)/i;

/** `[posting](https://…)` in the target cell, which the core reads as the
 *  posting too (`entryUrl`). */
const MARKDOWN_LINK = /^\[[^\]]*\]\((https?:\/\/[^)]+)\)$/;

/** The posting a cell names, or null. */
function cellTarget(seg) {
  const link = seg.match(MARKDOWN_LINK);
  if (link) return link[1];
  return ROW_TARGET.test(seg) ? seg : null;
}

/** Parse data/pipeline.md — `- [ ] URL | Company | Role [| Location [| Compensation]] [| label: …]*`.
 *  The http(s) or `local:` cell is the URL, so `#NNN | URL | …` and a bare
 *  checkbox URL both survive. Company and role are the first two cells after that URL and
 *  are never labels: a `word:` there is text. Labels (`posted:`/`trust:`/`yrs:`/`note:`/`rank:`)
 *  start at the third cell after the URL, so they do not occupy location or
 *  compensation. Missing company and role stay empty. A row with neither an
 *  http(s) nor a `local:` cell is skipped. Further trailing columns are ignored.
 *  `url` is the posting's own address: the backslash scan.mjs stores before
 *  `[`, `]` and `\` is dropped, since a browser would open another page with it.
 *  @param {string} md - content of data/pipeline.md.
 *  @returns {{url: string, company: string, role: string, location?: string, compensation?: string, done: boolean, postedAt?: string, rankStamp?: string}[]}
 */
export function parseInbox(md) {
  const jobs = [];
  for (const line of splitLines(md)) {
    const m = line.match(ROW);
    if (!m) continue;
    const raw = m[2];
    let rest = raw;
    let noteText = "";
    const expired = raw.startsWith("~~");
    if (expired) {
      const closed = STRIKETHROUGH.exec(raw);
      if (closed) {
        rest = closed[1];
        // A struck-out entry carries its reason after the wrapper.
        noteText = raw.slice(closed[0].length).replace(/^\s*—\s*/, "").trim();
      } else {
        rest = raw.slice(2);
      }
    }
    // A blocked row carries a note after its cells, and is often only a URL
    // and that note. The note starts at the first separator after the last
    // cell. Both dashes are read: `modes/pipeline.md` writes an em dash, and
    // the localized modes write `- [!] {url} -- Error: login required`, where
    // the ASCII form otherwise stays glued to the URL and the row has no
    // posting address at all.
    //
    // A struck-out entry is NOT cut here: its reason already came from after
    // the wrapper, and a dash inside it may belong to a `rank:` rationale
    // ("rank: 4.2/5 — Strong match") that the inbox shows.
    let body = rest;
    if (m[1] === "!" || !body.includes("|")) {
      const lastPipe = body.lastIndexOf("|");
      const dash = firstNoteSeparator(body, lastPipe + 1);
      if (dash.start >= 0) {
        noteText = noteText || body.slice(dash.end).trim();
        body = body.slice(0, dash.start);
      }
    }
    const all = body.split("|").map((s) => s.trim());
    const urlIndex = all.findIndex((seg) => cellTarget(seg) !== null);
    if (urlIndex < 0) continue;
    const labels = new Map();
    const positional = [];
    let score = "";
    let pdf;
    for (let i = urlIndex + 1; i < all.length; i++) {
      const seg = all[i];
      // An evaluated row's score and PDF flag sit between the role and the
      // labels, and are neither.
      if (i >= urlIndex + 3 && SCORE_CELL.test(seg)) { score = score || seg; continue; }
      if (i >= urlIndex + 3 && PDF_CELL.test(seg)) { pdf = !seg.includes("❌"); continue; }
      // Company and role sit in the two cells after the URL. Reading `word:`
      // there as a tag turned a real company or title into a dropped column.
      const lm = i >= urlIndex + 3 ? seg.match(LABELED_SEGMENT) : null;
      if (lm) {
        const key = lm[1].toLowerCase();
        const raw = lm[2].trim();
        if (TYPED_LABEL.test(key)) {
          const split = splitTypedLabelValue(raw);
          labels.set(key, split.value);
          if (split.note) noteText = noteText || split.note;
        } else {
          labels.set(key, raw);
        }
      } else positional.push(seg);
    }
    const posted = labels.get("posted");
    const rankStamp = labels.get("rank");
    jobs.push({
      // An expired entry is not something to triage: the core keeps `checked`
      // and `expired` apart, but every web reader treats `done` as "leave it
      // out of the pending list", so an open struck-out row sets both.
      done: m[1].toLowerCase() === "x" || expired,
      // Absent unless the row carries the state, so a row that never had it
      // keeps the shape it always had.
      ...(m[1] === "!" ? { failed: true } : {}),
      ...(expired ? { expired: true } : {}),
      ...(noteText ? { note: noteText } : {}),
      url: unescapeMarkdownField(cellTarget(all[urlIndex])),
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
      ...(score ? { score } : {}),
      ...(pdf !== undefined ? { pdf } : {}),
    });
  }
  return jobs;
}
