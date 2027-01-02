import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import type { AddResult } from "./pipeline";
import { pipelineWriterResult } from "./pipeline-writer-result.mjs";
import { addUrlMessage, pipelineUrlOffer, type PipelineUrlCore } from "./pipeline-url.mjs";

// "Add a job URL" on the Pipeline page (#8752): one pasted posting URL into
// data/pipeline.md, without evaluating it and without fetching it. The URL rules come from the core
// modules below (see pipeline-url.mjs), loaded from the engine checkout per
// resolved path and cached only on success (#2590), as aggregator-id.ts does.
// The write is the scanner's pipeline writer, so its dedup decides "already here".

const urlCoreCache = new Map<string, PipelineUrlCore>();

async function loadPipelineUrlCore(): Promise<PipelineUrlCore | null> {
  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  const hit = urlCoreCache.get(codeRoot);
  if (hit) return hit;
  const load = (rel: string) =>
    import(/* webpackIgnore: true */ pathToFileURL(path.join(/* turbopackIgnore: true */ codeRoot, rel)).href);
  try {
    const [capture, urlKey, linkedInUrl, linkedInImport] = await Promise.all([
      load("jd-capture.mjs"),
      load("url-key.mjs"),
      load(path.join("lib", "linkedin-url.mjs")),
      load(path.join("lib", "linkedin-import.mjs")),
    ]);
    const core = {
      validateCaptureUrl: capture.validateCaptureUrl,
      stripTrackingParams: urlKey.stripTrackingParams,
      linkedInCanonicalKey: linkedInUrl.linkedInCanonicalKey,
      canonicalLinkedInJobUrl: linkedInImport.canonicalLinkedInJobUrl,
    };
    if (Object.values(core).some((fn) => typeof fn !== "function")) return null;
    urlCoreCache.set(codeRoot, core);
    return core;
  } catch {
    return null;
  }
}

export type AddUrlResult =
  | { ok: true; added: boolean; url: string; linkedIn: boolean; message: string }
  | { ok: false; error: string; invalid?: boolean };

export async function addUrlToPipeline(raw: string): Promise<AddUrlResult> {
  if (!fs.existsSync(rootScript("scan"))) {
    return { ok: false, error: "This checkout is data-only — the pipeline writer (scan.mjs) isn't available." };
  }
  const core = await loadPipelineUrlCore();
  if (!core) {
    return { ok: false, error: "This checkout is missing the URL rules the pipeline writer uses. Update career-ops to add a job URL here." };
  }
  const entry = pipelineUrlOffer(raw, core);
  if (!entry.ok) return { ok: false, error: entry.error, invalid: true };

  const scanUrl = pathToFileURL(rootScript("scan")).href;
  const localTodayUrl = pathToFileURL(path.join(resolveCodeRoot(process.cwd(), process.env), "lib", "local-today.mjs")).href;
  // The writer answers with the rows it wrote: 0 is its dedup saying
  // the posting is already in the pipeline (or released history pins it).
  const code = `
import { appendToPipeline, appendToScanHistory } from ${JSON.stringify(scanUrl)};
import { localToday } from ${JSON.stringify(localTodayUrl)};
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", async () => {
  try {
    const offer = JSON.parse(input);
    const added = await appendToPipeline([offer]);
    let historyError;
    if (added > 0) {
      // The row is saved now: a failed history write is reported beside the count.
      try { await appendToScanHistory([offer], localToday(), "added"); }
      catch (e) { historyError = String((e && e.message) || e); }
    }
    process.stdout.write(JSON.stringify({ added, historyError }));
  } catch (e) {
    process.stdout.write(JSON.stringify({ added: 0, error: String((e && e.message) || e) }));
  }
});
`;

  const written = await new Promise<AddResult>((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
      cwd: resolveCodeRoot(process.cwd(), process.env),
      env: coreProfileEnv(careerOpsRoot()),
      windowsHide: true,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e) => resolve({ added: 0, error: e instanceof Error ? e.message : "spawn failed" }));
    child.on("close", (exit, signal) => resolve(pipelineWriterResult(out, err, { code: exit, signal })));
    child.stdin.on("error", () => {});
    child.stdin.write(JSON.stringify(entry.offer));
    child.stdin.end();
  });
  if (written.error) return { ok: false, error: written.error };
  const added = written.added > 0;
  const message = addUrlMessage({ added, linkedIn: entry.linkedIn, historyFailed: Boolean(written.historyError) });
  return { ok: true, added, url: entry.url, linkedIn: entry.linkedIn, message };
}
