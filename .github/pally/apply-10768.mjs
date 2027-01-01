// Temp workflow helper for PR #10768: apply the merge-tracker changes that keep
// a dealbreaker SKIP row's posting identity on a tracker with no URL column,
// and match pasted-JD evaluations by their JD reference. Removed by the workflow
// after the tests pass and the commit is pushed.
import { readFileSync, writeFileSync } from "node:fs";

const FILE = "merge-tracker.mjs";
let text = readFileSync(FILE, "utf8");
const line = (...parts) => parts.join("\n");

function apply(name, from, to) {
  const at = text.indexOf(from);
  if (at < 0) throw new Error(`${name}: anchor not found`);
  if (text.indexOf(from, at + 1) >= 0) throw new Error(`${name}: anchor not unique`);
  text = text.slice(0, at) + to + text.slice(at + from.length);
}

// 1. postingNoteUrl(): read the Posting: clause back out of a row's Notes.
apply("postingNoteUrl",
  line(
    "  return m ? m[1] : null;",
    "}",
    "",
    "/**",
    " * Render the tracker's URL cell (#3516).",
  ),
  line(
    "  return m ? m[1] : null;",
    "}",
    "",
    "/**",
    " * The posting URL a report-less row keeps in its Notes when the tracker has",
    " * no URL column (a dealbreaker SKIP row: report `-`, score `N/A`). buildRow()",
    " * writes the `Posting: …` clause; postingUrl() reads it so a later evaluation",
    " * of the same posting finds that row by its URL, like a URL-column row.",
    " *",
    " * @param {string} notes",
    " * @returns {string} The URL, or '' when there is no clause.",
    " */",
    "function postingNoteUrl(notes) {",
    "  const m = String(notes ?? \"\").match(/(?:^|[;\\s])Posting:\\s*(https?:\\/\\/[^\\s;|]+?)(?=\\.?(?:[\\s;|]|$))/);",
    "  return m ? m[1] : \"\";",
    "}",
    "",
    "/**",
    " * Render the tracker's URL cell (#3516).",
  ),
);

// 2. postingUrl(): fall back to that clause when neither a URL cell nor a report names one.
apply("postingUrl",
  line(
    "  function postingUrl(app) {",
    "    if (!isUnsetUrlCell(app.url)) return app.url;",
    "    const reportField = reportFieldForMetadata(app);",
    "    if (!reportUrls.has(reportField)) reportUrls.set(reportField, resolveReportUrl(reportField).url);",
    "    return reportUrls.get(reportField);",
    "  }",
  ),
  line(
    "  function postingUrl(app) {",
    "    if (!isUnsetUrlCell(app.url)) return app.url;",
    "    const reportField = reportFieldForMetadata(app);",
    "    if (!reportUrls.has(reportField)) reportUrls.set(reportField, resolveReportUrl(reportField).url);",
    "    return reportUrls.get(reportField) || postingNoteUrl(app.notes);",
    "  }",
  ),
);

// 3. Pass 0.6: the same pasted-JD reference is the same posting.
apply("jd-tier",
  line(
    "          duplicate = existingApps.find(app => resolveReportTarget(app.report) === addPath && !urlDiffers(app));",
    "          if (duplicate) { dupReason = 'report-file'; reportNumMatched = true; }",
    "        }",
    "      }",
    "",
    "      if (!csvImport && !duplicate && reportNum) {",
  ),
  line(
    "          duplicate = existingApps.find(app => resolveReportTarget(app.report) === addPath && !urlDiffers(app));",
    "          if (duplicate) { dupReason = 'report-file'; reportNumMatched = true; }",
    "        }",
    "      }",
    "",
    "      // Pass 0.6 — the same pasted-JD reference names the same posting (#7854). A",
    "      // pasted job description has no posting URL; its `JD: local:jds/…` note is",
    "      // the posting's identity, so an evaluation of that JD finds the row the",
    "      // dealbreaker stop wrote even when the re-run names the company or role",
    "      // differently. Two different references stay two postings (jdRefDiffers),",
    "      // and a row with no reference is not matched here.",
    "      if (!csvImport && !duplicate && additionJdRef) {",
    "        duplicate = existingApps.find(app =>",
    "          jdReferenceNote(app.notes) === additionJdRef",
    "          && !urlDiffers(app) && !declaredEmployerConflict(app, addition));",
    "        if (duplicate) { dupReason = 'jd-ref'; reportNumMatched = true; }",
    "      }",
    "",
    "      if (!csvImport && !duplicate && reportNum) {",
  ),
);

// 4. buildRow(): remember whether the URL column took the key.
apply("buildRow-url",
  line(
    "    const prevUrlCell = COLMAP.url != null ? (cells[COLMAP.url - 1] ?? '') : '';",
    "    put('url', formatUrlCell(o.url, prevUrlCell));",
  ),
  line(
    "    const prevUrlCell = COLMAP.url != null ? (cells[COLMAP.url - 1] ?? '') : '';",
    "    const urlWritten = put('url', formatUrlCell(o.url, prevUrlCell));",
  ),
);

// 5. buildRow(): keep a SKIP row's posting URL in Notes when there is no URL column.
apply("buildRow-notes",
  line(
    "    put('notes', notes);",
    "",
    "    return `| ${cells.join(' | ')} |`;",
    "  }",
  ),
  line(
    "    // A tracker with no URL column has nowhere to key a report-less row. A",
    "    // dealbreaker SKIP row (report `-`, score `N/A`) is that row, so its",
    "    // posting URL is kept in Notes: a later evaluation of the same posting",
    "    // reads it back through postingUrl() like a URL cell, and updates the row",
    "    // instead of adding a second one. Written once.",
    "    if (!urlWritten && normalizeUrl(o.url) && !postingNoteUrl(notes)",
    "        && ['skip', 'discarded'].includes(resolveCanonicalStateId(o.status, _canonicalStates))) {",
    "      const key = cell(o.url);",
    "      if (!/\\s/.test(key)) notes = notes ? `${notes.replace(/[\\s;]*$/, '')}; Posting: ${key}` : `Posting: ${key}`;",
    "    }",
    "    put('notes', notes);",
    "",
    "    return `| ${cells.join(' | ')} |`;",
    "  }",
  ),
);

writeFileSync(FILE, text);
console.log("merge-tracker.mjs patched (5 edits)");
