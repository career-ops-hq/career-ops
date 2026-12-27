// Drive time per tracker row, read from the commute plugin's data/commute.tsv
// (career-ops-plugin-commute, plugins-registry/commute.json). The plugin does the
// geocoding and routing; the web app only reads what it wrote. No network here.
//
// The plugin's contract (its lib/core.mjs COLS and skill.md):
//   url, location, precision, lat, lon, km, min, checked, factor
// one row per posting URL, `precision` is `remote` for remote postings and
// `unknown` when the place could not be found; `min` is empty when there is no
// route. Columns are found by header name, so a later column order still reads.
//
// Plain .mjs so node --test can import it, and so the client bundle can use the
// filter and URL rules without the server-only reader.

import { canonicalJobKey } from "./core/url-key.mjs";
import { postingHref } from "./posting-url.mjs";

export const COMMUTE_FILE = "data/commute.tsv";

/** Search params for the commute filter. `commute` is the most minutes a row
 *  may take; `noremote=1` and `nounknown=1` stop remote rows and rows without a
 *  drive time from passing it. Both pass by default: the plugin's own rule is
 *  that an unknown drive time is no signal, never a penalty. */
export const COMMUTE_PARAMS = /** @type {const} */ (["commute", "noremote", "nounknown"]);

/** Preset limits for the filter's select, in minutes. */
export const COMMUTE_LIMITS = [15, 30, 45, 60, 90, 120];

/** A limit larger than a working day's round trip is a typo, not a filter. */
const MAX_LIMIT = 24 * 60;

/** @typedef {number | "remote"} CommuteCell  minutes, or remote. A row with no cell is unknown. */
/** @typedef {{ cell: CommuteCell | null, location: string }} CommuteEntry */
/** @typedef {{ byUrl: Map<string, CommuteEntry>, byKey: Map<string, CommuteEntry>, error: string | null }} CommuteIndex */

/** Empty location as the tracker and the plugin both write it. */
function placeText(value) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s === "—" || s === "-" ? "" : s;
}

/** A `min` cell → whole minutes, or null when it is empty or not a number. */
function minutesOf(raw) {
  const s = String(raw ?? "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Math.round(Number(s));
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse data/commute.tsv. A row that cannot be read is unknown, never an error:
 * the plugin rewrites the file on its next run. A file whose header has no `url`
 * column, or neither `min` nor `precision`, is not the plugin's file; `error`
 * says so and the index is empty, so the page can tell the reader instead of
 * showing every row as unknown.
 *
 * Duplicate URLs: the last row wins, the same as the plugin's own reader.
 *
 * @param {string} text
 * @returns {CommuteIndex}
 */
export function parseCommuteTsv(text) {
  /** @type {CommuteIndex} */
  const index = { byUrl: new Map(), byKey: new Map(), error: null };
  const lines = String(text ?? "").replace(/^﻿/, "").split(/\r?\n/);
  const headAt = lines.findIndex((line) => line.trim() !== "");
  if (headAt < 0) return index; // an empty file is a plugin with nothing computed yet
  const head = lines[headAt].split("\t").map((cell) => cell.trim().toLowerCase());
  const col = (name) => head.indexOf(name);
  const iUrl = col("url");
  const iMin = col("min");
  const iPrecision = col("precision");
  const iLocation = col("location");
  if (iUrl < 0 || (iMin < 0 && iPrecision < 0)) {
    index.error = `${COMMUTE_FILE} has no url and min columns, so drive times are not shown.`;
    return index;
  }
  for (const line of lines.slice(headAt + 1)) {
    if (!line.trim()) continue;
    const cells = line.split("\t");
    const url = (cells[iUrl] ?? "").trim();
    if (!url) continue;
    const precision = iPrecision >= 0 ? (cells[iPrecision] ?? "").trim().toLowerCase() : "";
    /** @type {CommuteCell | null} */
    let cell = null;
    if (precision === "remote") cell = "remote";
    else if (precision !== "unknown" && iMin >= 0) cell = minutesOf(cells[iMin]);
    const entry = { cell, location: iLocation >= 0 ? placeText(cells[iLocation]) : "" };
    index.byUrl.set(url, entry);
    const key = canonicalJobKey(url);
    if (key) index.byKey.set(key, entry);
  }
  return index;
}

/**
 * The drive time for one posting.
 * Exact URL first (the plugin keys rows by the tracker's own URL text), then the
 * canonical job key, so a tracking parameter or a trailing slash still matches.
 * A row computed for another location is stale: the posting moved since the
 * plugin last ran, so its time is unknown until the plugin runs again.
 *
 * @param {CommuteIndex} index
 * @param {string} url  the posting URL
 * @param {string} [location]  the tracker's Location cell; "" when there is none
 * @returns {CommuteCell | null}
 */
export function commuteFor(index, url, location = "") {
  const href = String(url ?? "").trim();
  if (!href) return null;
  let entry = index.byUrl.get(href);
  if (!entry) {
    const key = canonicalJobKey(href);
    entry = key ? index.byKey.get(key) : undefined;
  }
  if (!entry) return null;
  const now = placeText(location);
  if (now && entry.location && now.toLowerCase() !== entry.location.toLowerCase()) return null;
  return entry.cell;
}

/**
 * Drive time per tracker row number, for the rows that have one. Rows without a
 * URL cell take the URL the plugin took: the report's `**URL:**` line, asked
 * for only for those rows.
 *
 * @template {{ n: string, url: string, location?: string }} A
 * @param {A[]} applications
 * @param {CommuteIndex} index
 * @param {(app: A) => string} [reportUrl]
 * @returns {Record<string, CommuteCell>}
 */
export function commuteByRow(applications, index, reportUrl = () => "") {
  /** @type {Record<string, CommuteCell>} */
  const out = {};
  if (index.byUrl.size === 0) return out;
  for (const app of applications) {
    const url = postingHref(app.url) || postingHref(reportUrl(app));
    const cell = commuteFor(index, url, app.location ?? "");
    if (cell !== null) out[app.n] = cell;
  }
  return out;
}

/** @typedef {{ max: number | null, remote: boolean, unknown: boolean }} CommuteFilter */

/**
 * The filter in the URL. A limit that is not a whole number of minutes from 0
 * to a day is no limit.
 * @param {{ get(name: string): string | null }} params
 * @returns {CommuteFilter}
 */
export function commuteFilterFromParams(params) {
  const raw = (params.get("commute") ?? "").trim();
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return {
    max: Number.isInteger(n) && n <= MAX_LIMIT ? n : null,
    remote: params.get("noremote") !== "1",
    unknown: params.get("nounknown") !== "1",
  };
}

/**
 * Whether a row passes the filter. No limit passes every row. A drive time
 * passes when it is at most the limit, so the limit itself is in.
 * @param {CommuteCell | null | undefined} cell
 * @param {CommuteFilter} filter
 */
export function commutePasses(cell, filter) {
  if (filter.max == null) return true;
  if (cell === "remote") return filter.remote;
  if (typeof cell === "number") return cell <= filter.max;
  return filter.unknown;
}

/** What the column shows: minutes, "Remote", or nothing when unknown.
 *  @param {CommuteCell | null | undefined} cell */
export function commuteLabel(cell) {
  if (cell === "remote") return "Remote";
  if (typeof cell === "number") return `${cell} min`;
  return "";
}
