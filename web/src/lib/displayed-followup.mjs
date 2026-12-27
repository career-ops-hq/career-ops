// The follow-up a page is showing, so a removal can be refused when its number
// has moved on. A new entry gets the highest number + 1, so removing the last
// entry frees its number for the next one while an older page is still open.

const TEXT = ["date", "company", "role", "channel", "contact", "notes"];

/** The part of a logged follow-up a page sends back as the one it displays. */
export function displayedFollowup(entry) {
  return { appNum: entry.appNum, ...Object.fromEntries(TEXT.map((cell) => [cell, entry[cell] ?? ""])) };
}

/** Is this untrusted value a complete displayedFollowup()? */
export function isDisplayedFollowup(value) {
  return value !== null && typeof value === "object" && Number.isInteger(value.appNum)
    && TEXT.every((cell) => typeof value[cell] === "string");
}

/**
 * The line to remove, as an index into `lines`: the row numbered `num` that
 * still is the displayed follow-up. "moved" when that number belongs to another
 * entry, "gone" when no row carries it. Cells are read by position, the way
 * parseFollowups in followup-cadence.mjs reads them for the page. Without
 * `shown` the first row with that number is taken.
 */
export function findFollowupLine(lines, num, shown) {
  let taken = false;
  for (const [i, line] of lines.entries()) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    if (!/^\d+$/.test(cells[1] ?? "") || Number.parseInt(cells[1], 10) !== num) continue;
    if (!shown) return i;
    const [, , appNum, date, company, role, channel, contact, notes] = cells;
    const row = { date, company, role, channel, contact, notes };
    // No radix, like parseFollowups: the page got this number from it.
    if (Number.parseInt(appNum) === shown.appNum && TEXT.every((cell) => (row[cell] ?? "") === shown[cell])) return i;
    taken = true;
  }
  return taken ? "moved" : "gone";
}
