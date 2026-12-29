// The web's "Add to pipeline" for a pasted URL: what the request may carry into
// the core's captureJd() (capture-jd.mjs, #7272), and how the short-lived child
// that runs it answers. Kept as plain .mjs so a `node --test` can load it
// without the `@/` alias capture.ts uses.
//
// The web only writes files here. captureJd() also accepts `commit`, `push`
// and `dataRoot`; none of them is forwarded, so a request cannot make the web
// commit, push the inbox to a remote, or write outside the resolved data root.
// No evaluation is started either: that stays the separate Evaluate action.
//
// A pasted job description with no URL (#7854) is the one other shape:
// `source: "pasted"`, the text, optional company and role, and `pipeline:
// false` to archive it under jds/ without an inbox row (what Evaluate needs).
// The core validates the text again and writes the archive; the answer carries
// the `local:jds/…` reference it was saved under.

import { isJdRef, validateJdText } from "../jd-source.mjs";

/** Same ceiling capture-server.mjs puts on a request body. */
export const MAX_CAPTURE_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_LABEL_CHARS = 200;

/**
 * @typedef {{ url: string, text?: string, company?: string, role?: string }} UrlCaptureInput
 * @typedef {{ source: "pasted", text: string, pipeline: boolean, company?: string, role?: string }} PastedCaptureInput
 */

/**
 * @param {unknown} body
 * @returns {{ input: UrlCaptureInput | PastedCaptureInput } | { error: string }}
 */
export function parseCaptureRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "bad request" };
  const { url, text, company, role, source } = /** @type {Record<string, unknown>} */ (body);
  if (source !== undefined && source !== null) {
    if (source !== "pasted") return { error: "bad request" };
    return parsePastedRequest(/** @type {Record<string, unknown>} */ (body));
  }
  if (typeof url !== "string" || !url.trim()) return { error: "Paste a full job-posting URL (https://…)." };

  /** @type {UrlCaptureInput} */
  const input = { url: url.trim() };
  if (text !== undefined && text !== null) {
    if (typeof text !== "string") return { error: "bad request" };
    if (Buffer.byteLength(text, "utf8") > MAX_CAPTURE_TEXT_BYTES) return { error: "The job description is too long (2 MiB max)." };
    if (text.trim()) input.text = text;
  }
  const labels = parseLabels(company, role);
  if ("error" in labels) return labels;
  return { input: { ...input, ...labels.labels } };
}

/** Optional company and role: strings, trimmed and bounded, dropped when empty. */
function parseLabels(company, role) {
  /** @type {{ company?: string, role?: string }} */
  const labels = {};
  for (const [key, value] of /** @type {const} */ ([["company", company], ["role", role]])) {
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") return { error: "bad request" };
    const label = value.trim().slice(0, MAX_LABEL_CHARS);
    if (label) labels[key] = label;
  }
  return { labels };
}

/**
 * A pasted JD: no URL, the text required and checked, `pipeline` a boolean
 * (true by default). A URL alongside is refused rather than dropped, so a
 * client that meant one capture never silently gets the other.
 *
 * @param {Record<string, unknown>} body
 * @returns {{ input: PastedCaptureInput } | { error: string }}
 */
function parsePastedRequest(body) {
  const { url, text, company, role, pipeline } = body;
  if (url !== undefined && url !== null && url !== "") return { error: "bad request" };
  if (pipeline !== undefined && typeof pipeline !== "boolean") return { error: "bad request" };
  if (text !== undefined && text !== null && typeof text !== "string") return { error: "bad request" };
  if (typeof text === "string" && Buffer.byteLength(text, "utf8") > MAX_CAPTURE_TEXT_BYTES) {
    return { error: "That job description is too long to store. Paste the posting itself, not the whole careers page." };
  }
  const checked = validateJdText(text);
  if (!checked.ok) return { error: checked.error };
  const labels = parseLabels(company, role);
  if ("error" in labels) return labels;
  return { input: { source: "pasted", text: checked.text, pipeline: pipeline !== false, ...labels.labels } };
}

/**
 * Reads the one JSON line the capture child prints. A child that dies before
 * answering prints nothing, and that must read as a failure, never as success.
 *
 * @param {string} stdout
 * @param {string} stderr
 * @param {{ code: number | null, signal: string | null }} exit
 * @returns {{ ok: true, appended: boolean, duplicate: boolean, hasText: boolean, company?: string, role?: string, reference?: string, archived?: boolean } | { ok: false, error: string, invalid?: boolean }}
 */
export function captureWriterResult(stdout, stderr, exit) {
  const last = String(stdout ?? "").trim().split("\n").pop()?.trim() ?? "";
  if (last) {
    try {
      const parsed = JSON.parse(last);
      if (parsed && typeof parsed === "object" && parsed.ok === true) {
        return {
          ok: true,
          appended: parsed.appended === true,
          duplicate: parsed.duplicate === true,
          hasText: parsed.hasText === true,
          ...(typeof parsed.company === "string" ? { company: parsed.company } : {}),
          ...(typeof parsed.role === "string" ? { role: parsed.role } : {}),
          ...(typeof parsed.archived === "boolean" ? { archived: parsed.archived } : {}),
          // A pasted capture's reference, only in the one form the run route
          // will read back; anything else from the child is not passed on.
          ...(isJdRef(parsed.reference) ? { reference: parsed.reference } : {}),
        };
      }
      if (parsed && typeof parsed === "object" && parsed.ok === false) {
        return { ok: false, error: String(parsed.error || "capture failed"), ...(parsed.invalid ? { invalid: true } : {}) };
      }
    } catch {
      // Not the writer's answer; fall through to the exit status.
    }
  }
  const said = String(stderr ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^Node\.js v\d/.test(l));
  const why = said.find((l) => /^\w*Error\b/.test(l)) ?? said.pop();
  const how = exit?.signal ? `killed by ${exit.signal}` : exit?.code ? `exit code ${exit.code}` : "no result";
  return { ok: false, error: `capture writer failed (${how})${why ? `: ${why.slice(0, 200)}` : ""}` };
}
