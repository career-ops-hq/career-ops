// The row a page is showing, so a delete can be refused when the tracker number
// has moved on. A row's number is free again once its row is deleted, and the
// next merged job can take it while an older page is still open.

/** The cells that tell one row from another. Status, score, PDF and notes are
 *  left out: they change on the same row, also from the page itself. A merged
 *  re-evaluation changes the date and the report, and then a reload is asked for. */
const CELLS = ["company", "role", "date", "url", "report"];

/** The part of an application a page sends back as the job it displays. */
export function displayedJob(app) {
  return Object.fromEntries(CELLS.map((cell) => [cell, app[cell] ?? ""]));
}

/** Is this untrusted value a complete displayedJob()? */
export function isDisplayedJob(value) {
  return value !== null && typeof value === "object" && CELLS.every((cell) => typeof value[cell] === "string");
}

/**
 * True when no row numbered `n` is the displayed one any more. False when no row
 * carries the number at all (tracker.mjs reports that itself), and when one of
 * several rows with the number is the displayed one.
 */
export function numberMoved(applications, n, job) {
  const rows = applications.filter((app) => Number(app.n) === Number(n));
  return rows.length > 0 && !rows.some((app) => CELLS.every((cell) => (app[cell] ?? "") === job[cell]));
}
