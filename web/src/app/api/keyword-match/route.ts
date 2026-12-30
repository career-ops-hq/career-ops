import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { careerOpsRoot, rootScript, findReportFile } from "@/lib/career-ops";
import { resolveTailoredCv } from "@/lib/apply/cv";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { tailoredCvForKeywordMatch } from "@/lib/keyword-match-cv.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ATS keyword coverage for one report, from the core's keyword-match.mjs.
//
// The report is resolved through findReportFile(), never from the query string:
// it parses the id as an integer and containment-checks the result against the
// data root, so `?report=../../etc/passwd` cannot become an argv. The only value
// this route passes to the script is a path the core itself vouched for.
//
// Diagnostic only, like the script — it reads a CV and a report and reports
// coverage. It never edits either, which is the project rule keyword-match.mjs
// states in its own header: "Keywords get reformulated, never fabricated".
export async function GET(req: Request) {
  const id = (new URL(req.url).searchParams.get("report") ?? "").trim();
  if (!id) return Response.json({ available: false, reason: "no-report", result: null });

  const file = findReportFile(id);
  if (!file) return Response.json({ available: false, reason: "no-report", result: null });

  const script = rootScript("keyword-match");
  if (!fs.existsSync(script)) return Response.json({ available: false, reason: "no-script", result: null });

  // The id is a tracker row number, or the report number when the report has no
  // row. The CV index is keyed by report number, so resolveTailoredCv converts a
  // row number first. Looked up by row number, a report could be scored on cv.md
  // or another role's CV instead of its own.
  const cvPath = tailoredCvForKeywordMatch(await resolveTailoredCv(undefined, id));
  const args = [script, file, "--json"];
  if (cvPath) args.push("--cv", cvPath);

  const { stdout, stderr, failed } = await new Promise<{ stdout: string; stderr: string; failed: boolean }>((resolve) => {
    // process.execPath + windowsHide: see api/doctor/route.ts. A stale inherited
    // console kills every child with 0xC0000142 on Windows. Never inherit one.
    execFile(
      process.execPath,
      args,
      { cwd: resolveCodeRoot(process.cwd(), process.env), env: coreProfileEnv(careerOpsRoot()), timeout: 20_000, maxBuffer: 4 << 20, windowsHide: true },
      (err, out, errOut) => resolve({ stdout: out || "", stderr: errOut || "", failed: Boolean(err) }),
    );
  });

  try {
    const start = stdout.indexOf("{");
    if (start < 0) throw new Error("no JSON");
    return Response.json({ available: true, reason: null, result: JSON.parse(stdout.slice(start)) });
  } catch {
    // The common miss is a report with no `## Keywords extracted` block — older
    // reports and any written before that block existed. The script says so on
    // stderr and exits nonzero, and it is a fact about the REPORT rather than a
    // failure, so it gets its own reason instead of a generic error.
    const noKeywords = /keywords extracted/i.test(stderr);
    return Response.json({
      available: false,
      reason: noKeywords ? "no-keywords" : failed ? "failed" : "unparseable",
      result: null,
    });
  }
}
