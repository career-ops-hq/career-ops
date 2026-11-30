import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { coreRunCache, dataRootDeps } from "@/lib/core-run-cache.mjs";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The weighted skill-gap map from the core's upskill.mjs: which skills keep
// costing you roles, weighted so a 2.1/5 report counts for more than a 4.5/5 one.
//
// No flags. upskill.mjs prints JSON by default and rejects a --json flag, the
// same as stats.mjs and company-history.mjs — three of the analysis scripts
// share that convention while the follow-up routes pass the flag, so the shape
// is worth checking per script rather than copying.
//
// Never writes. upskill.mjs's own header is explicit that it never adds a claim
// to cv.md, and this route only reads its verdict.
export async function GET() {
  const script = rootScript("upskill");
  if (!fs.existsSync(script)) return Response.json({ available: false, reason: "no-script", data: null });

  // Reused while the script and the user-layer files are unchanged (lib/core-run-cache.mjs);
  // empty output (a failed run) is not cached.
  const stdout = await coreRunCache.get(
    "upskill",
    [script, ...dataRootDeps(careerOpsRoot())],
    () =>
      new Promise<string>((resolve) => {
        // process.execPath + windowsHide: see api/doctor/route.ts — a stale inherited
        // console kills every child with 0xC0000142 on Windows; never inherit one.
        execFile(process.execPath, [script], { cwd: resolveCodeRoot(process.cwd(), process.env), env: coreProfileEnv(careerOpsRoot()), timeout: 30_000, maxBuffer: 8 << 20, windowsHide: true }, (_err, out) =>
          resolve(out || ""),
        );
      }),
    { cacheIf: (out) => out.includes("{") },
  );

  try {
    const start = stdout.indexOf("{");
    if (start < 0) throw new Error("no JSON");
    return Response.json({ available: true, reason: null, data: JSON.parse(stdout.slice(start)) });
  } catch {
    return Response.json({ available: false, reason: "unparseable", data: null });
  }
}
