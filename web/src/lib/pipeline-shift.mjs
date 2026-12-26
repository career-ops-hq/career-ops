// The Pipeline's filter on the shift a posting states (#8451). Filter and URL
// rules only; shift.mjs holds the values and how they read.

import { EMPLOYMENT_TYPES, NOT_STATED, SHIFT_CLASSES, WEEKEND_WORK } from "./shift.mjs";

/** @typedef {import("./shift.mjs").ShiftFields} ShiftFields */
/** @typedef {{ shift: string | null, weekend: string | null, employment: string | null }} ShiftFilter */

/** One select per entry. `param` is its key in the URL, `field` the value it tests. */
export const SHIFT_FILTERS = /** @type {const} */ ([
  { param: "shift", field: "shiftClass", values: [...SHIFT_CLASSES, NOT_STATED] },
  { param: "weekend", field: "weekend", values: [...WEEKEND_WORK, NOT_STATED] },
  { param: "employment", field: "employment", values: EMPLOYMENT_TYPES },
]);

/**
 * The filter in the URL. A value the select does not offer is no filter.
 * @param {{ get(name: string): string | null }} params
 * @returns {ShiftFilter}
 */
export function shiftFilterFromParams(params) {
  /** @type {ShiftFilter} */
  const filter = { shift: null, weekend: null, employment: null };
  for (const { param, values } of SHIFT_FILTERS) {
    const value = params.get(param);
    if (value !== null && values.includes(value)) filter[param] = value;
  }
  return filter;
}

/** @param {ShiftFilter} filter */
export function shiftFilterOn(filter) {
  return SHIFT_FILTERS.some(({ param }) => filter[param] !== null);
}

/**
 * Whether a row passes. With nothing picked every row does, so a posting that
 * says nothing is never hidden by a guess. A row whose report has no shift
 * fields counts as not stated.
 * @param {ShiftFields | null | undefined} shift
 * @param {ShiftFilter} filter
 */
export function shiftPasses(shift, filter) {
  return SHIFT_FILTERS.every(({ param, field }) => filter[param] === null || (shift?.[field] ?? NOT_STATED) === filter[param]);
}
