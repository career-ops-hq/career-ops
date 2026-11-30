import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { coreRunCache, dataRootDeps } from "@/lib/core-run-cache.mjs";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Companies still in Interview whose silence since the last round has passed a
// courtesy threshold, from the core's rejection-latency.mjs.
//
// SUGGESTION-ONLY, and the script says so in its own header: it "never writes".
// This route is read-only too — in particular it does not touch
// data/blacklist.md, which AGENTS.md describes as opt-in and never
// auto-populated. The script hands back a ready-to-paste blacklist row; pasting
// it stays the user's decision.
//
// No flags: rejection-latency.mjs prints JSON by default, like stats.mjs and
// upskill.mjs. The argv is registered in tests/web-core-argv-contract.test.mjs.
export async function GET() {
  const script = rootScript("rejection-latency");
  if (!fs.existsSync(script)) return Response.json({ available: false, reason: "no-script", data: null });

  // Reused while the script and the user-layer files are unchanged (lib/core-run-cache.mjs);
  // empty output (a failed run) is not cached.
  const stdout = await coreRunCache.get(
    "rejection-latency",
    [script, ...dataRootDeps(careerOpsRoot())],
    () =>
      new Promise<string>((resolve) => {
        // process.execPath + windowsHide: see api/doctor/route.ts — a stale inherited
        // console kills every child with 0xC0000142 on Windows; never inherit one.
        execFile(process.execPath, [script], { cwd: resolveCodeRoot(process.cwd(), process.env), env: coreProfileEnv(careerOpsRoot()), timeout: 20_000, maxBuffer: 8 << 20, windowsHide: true }, (_err, out) =>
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
