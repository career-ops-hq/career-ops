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
 * Where the displayed job is now: "here" when a row numbered `n` still is that
 * job (one of several is enough), "moved" when the number belongs to another
 * row, "gone" when no row the app can read carries it. "gone" is a refusal too:
 * tracker.mjs matches the number cell alone, so it would still delete a row that
 * is too short to be read here, and nobody has seen which job that is. The
 * number is compared as text, as tracker.mjs does: "05" is not row "5".
 */
export function findDisplayedJob(applications, n, job) {
  const rows = applications.filter((app) => app.n === n);
  if (!rows.length) return "gone";
  return rows.some((app) => CELLS.every((cell) => (app[cell] ?? "") === job[cell])) ? "here" : "moved";
}
