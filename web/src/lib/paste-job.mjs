/**
 * paste-job.mjs — the rules behind Add job's "Paste text" tab (#7854), kept out
 * of the component so `node --test` can assert them (web/AGENTS.md, Testing).
 *
 * The tab archives a pasted job description through the same capture route as
 * a URL (capture-jd.mjs writes it under jds/), then either leaves it in the
 * inbox (Add to pipeline) or evaluates the `local:jds/…` reference it was saved
 * under (Evaluate). Both buttons send the same request and differ only in
 * whether an inbox row is written.
 *
 * No node builtins: this module is bundled for the browser.
 */
import { isJdRef, validateJdText } from "./jd-source.mjs";

/** The two input tabs, in the order they are shown. */
export const ADD_JOB_TABS = /** @type {const} */ (["link", "paste"]);

/**
 * Which tab a key moves to, following the WAI-ARIA tabs pattern: arrows wrap,
 * Home and End jump to the ends. Any other key moves nowhere (null).
 *
 * @param {"link" | "paste"} current
 * @param {string} key
 * @returns {"link" | "paste" | null}
 */
export function tabForKey(current, key) {
  const i = ADD_JOB_TABS.indexOf(current);
  if (i < 0) return null;
  const n = ADD_JOB_TABS.length;
  if (key === "ArrowRight" || key === "ArrowDown") return ADD_JOB_TABS[(i + 1) % n];
  if (key === "ArrowLeft" || key === "ArrowUp") return ADD_JOB_TABS[(i - 1 + n) % n];
  if (key === "Home") return ADD_JOB_TABS[0];
  if (key === "End") return ADD_JOB_TABS[n - 1];
  return null;
}

/**
 * The capture request for a paste, or the reason it is not sent. Checked here
 * so an empty or one-line paste is answered at once; the server checks again.
 *
 * @param {{ text: string, company?: string, role?: string, evaluate: boolean }} args
 * @returns {{ ok: true, body: { source: "pasted", text: string, company: string, role: string, pipeline: boolean } }
 *   | { ok: false, reason: "empty" | "not-text" | "too-short" | "too-long", error: string }}
 */
export function pasteCaptureRequest({ text, company = "", role = "", evaluate }) {
  const checked = validateJdText(text);
  if (!checked.ok) return checked;
  return {
    ok: true,
    body: {
      source: "pasted",
      text: checked.text,
      company: String(company).trim(),
      role: String(role).trim(),
      // Evaluate only needs the archive: the URL flow's Evaluate writes no
      // inbox row either, and a saved evaluation is what lands in the tracker.
      pipeline: !evaluate,
    },
  };
}

/**
 * Read the capture route's answer to a paste.
 *
 * @param {unknown} data the parsed JSON body (null when it was not JSON)
 * @param {{ evaluate: boolean }} opts
 * @returns {{ ok: true, reference: string, message: string, duplicate: boolean }
 *   | { ok: false, message: string }}
 */
export function readPasteResult(data, { evaluate }) {
  const d = /** @type {Record<string, unknown> | null} */ (data && typeof data === "object" ? data : null);
  if (!d || d.ok !== true) {
    const error = d && typeof d.error === "string" && d.error ? d.error : "Could not save the job description.";
    return { ok: false, message: error };
  }
  // The reference is about to become a run input, so only the strict form is
  // accepted, the same check the server applies before reading it back.
  if (!isJdRef(d.reference)) return { ok: false, message: "Could not save the job description." };
  const reference = /** @type {string} */ (d.reference);
  const duplicate = d.duplicate === true;
  if (evaluate) return { ok: true, reference, duplicate, message: "Evaluating — watch it in the Workers tray." };
  let message = "Added to pipeline — not evaluated, job description saved.";
  if (duplicate) {
    // The row was there but its saved copy was not: the writer saved it again.
    message = d.archived === true
      ? "That job description is already in your pipeline. Its saved copy was missing, so it was saved again; no row was added."
      : "That job description is already in your pipeline — nothing changed.";
  }
  return { ok: true, reference, duplicate, message };
}

/** The worker title and subtitle for an evaluation of a pasted JD. */
export function pasteJobLabels({ company = "", role = "", reference }) {
  const c = String(company).trim();
  const r = String(role).trim();
  return { title: `Evaluate · ${c || "pasted job description"}`, subtitle: r || reference };
}
