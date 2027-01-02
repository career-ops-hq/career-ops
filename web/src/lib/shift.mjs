// The stated shift of a posting, as the Pipeline row and the report page show
// it. No I/O and no YAML, so the client bundle can use it; report-shift.mjs
// reads the fields from a report.

/** @typedef {{ shiftClass: string, start: string | null, end: string | null, weekend: string, employment: string, fte: number | null, raw: string }} ShiftFields */

export const NOT_STATED = "not stated";
// The values lib/shift-fields.mjs writes.
export const SHIFT_CLASSES = ["day", "evening", "night", "rotating"];
export const WEEKEND_WORK = ["none", "required", "every other", "every 3rd", "every 4th", "every 5th", "every 6th", "every 7th", "every 8th", "every 9th"];
export const EMPLOYMENT_TYPES = ["FT", "PT", "per diem"];

/** "07:00" -> "7a", "15:30" -> "3:30p". @param {string | null | undefined} hhmm */
export function shortTime(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm ?? "");
  if (!m) return "";
  const h = Number(m[1]);
  return `${h % 12 || 12}${m[2] === "00" ? "" : `:${m[2]}`}${h >= 12 ? "p" : "a"}`;
}

/** @param {(key: string, vars?: Record<string, string | number>) => string} t @param {string} value */
function classLabel(t, value) {
  switch (value) {
    case "day": return t("Days");
    case "evening": return t("Evenings");
    case "night": return t("Nights");
    case "rotating": return t("Rotating shifts");
    default: return "";
  }
}

/** @param {(key: string, vars?: Record<string, string | number>) => string} t @param {string} value */
function weekendLabel(t, value) {
  switch (value) {
    case "none": return t("no weekends");
    case "required": return t("weekends");
    case "every other": return t("every other weekend");
    case "every 3rd": return t("every 3rd weekend");
    default: {
      const nth = /^every (\d+th)$/.exec(value)?.[1];
      return nth ? t("every {nth} weekend", { nth: t(nth) }) : "";
    }
  }
}

/** @param {(key: string, vars?: Record<string, string | number>) => string} t @param {string} value */
function employmentLabel(t, value) {
  switch (value) {
    case "FT": return t("FT");
    case "PT": return t("PT");
    case "per diem": return t("per diem");
    default: return "";
  }
}

/**
 * What the posting states, on one line: "Nights · 11p–7a · every 3rd weekend · FT · 0.9 FTE".
 * "" when it states nothing, so the page never shows a shift it was not given.
 * @param {(key: string, vars?: Record<string, string | number>) => string} t
 * @param {ShiftFields | null | undefined} shift
 */
export function shiftLabel(t, shift) {
  if (!shift) return "";
  return [
    classLabel(t, shift.shiftClass),
    shift.start && shift.end ? `${shortTime(shift.start)}–${shortTime(shift.end)}` : "",
    weekendLabel(t, shift.weekend),
    employmentLabel(t, shift.employment),
    shift.fte != null ? t("{fte} FTE", { fte: shift.fte }) : "",
  ].filter(Boolean).join(" · ");
}

/**
 * One shift, weekend or employment value on its own, for a filter's menu.
 * @param {(key: string, vars?: Record<string, string | number>) => string} t
 * @param {string} value
 */
export function shiftValueLabel(t, value) {
  if (value === NOT_STATED) return t("Not stated");
  return classLabel(t, value) || weekendLabel(t, value) || employmentLabel(t, value);
}
