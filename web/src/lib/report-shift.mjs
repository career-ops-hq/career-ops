import { loadMachineSummary } from "./machine-summary.mjs";
import { EMPLOYMENT_TYPES, NOT_STATED, SHIFT_CLASSES, WEEKEND_WORK } from "./shift.mjs";

/** @typedef {import("./shift.mjs").ShiftFields} ShiftFields */

/** @param {unknown} value @param {readonly string[]} known */
const oneOf = (value, known) => (typeof value === "string" && known.includes(value) ? value : NOT_STATED);
/** @param {unknown} value */
const time = (value) => (typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : null);

/**
 * The shift a report's Machine Summary records (the core's lib/shift-fields.mjs
 * writes it, #8281), or null when the report has no shift fields. A value that
 * is not one the core writes reads as not stated.
 * @param {string} markdown
 * @returns {ShiftFields | null}
 */
export function reportShift(markdown) {
  // Most reports have no shift: skip the YAML parse for them.
  if (!markdown.includes("shift_class")) return null;
  const summary = loadMachineSummary(markdown);
  if (summary?.shift_class === undefined) return null;
  const { shift_fte: fte, shift_raw: raw } = summary;
  return {
    shiftClass: oneOf(summary.shift_class, SHIFT_CLASSES),
    start: time(summary.shift_start),
    end: time(summary.shift_end),
    weekend: oneOf(summary.shift_weekend, WEEKEND_WORK),
    employment: oneOf(summary.shift_employment, EMPLOYMENT_TYPES),
    fte: typeof fte === "number" && Number.isFinite(fte) ? fte : null,
    raw: typeof raw === "string" ? raw : "",
  };
}
