import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { coreRunCache, dataRootDeps } from "@/lib/core-run-cache.mjs";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Lifetime pipeline stats, read from the core's own stats.mjs — the SAME
// calculator the CLI and the Go dashboard funnel agree on. We never recompute a
// rate here: computeFunnel()'s docstring in stats.mjs is the canonical funnel
// definition ("Hired counts into every stage through everOffer"), and a second
// implementation in TypeScript is how the web's numbers start disagreeing with
// the CLI's. Mirrors /api/followups and /api/doctor.
//
// stats.mjs prints JSON by DEFAULT and rejects a --json flag outright, so this
// passes no flags at all. Worth stating, because every sibling route here spawns
// the script with that flag and copying the shape silently fails.
//
// (The flag is named without quotes on purpose: tests/web-core-argv-contract
// greps this file for quoted --flag literals and requires each to appear in the
// argv it probes, so quoting it here would register a flag this route must
// never pass.)
export async function GET() {
  const script = rootScript("stats");
  if (!fs.existsSync(script)) return Response.json({ available: false, stats: null });

  // Reused while the script and the user-layer files are unchanged (lib/core-run-cache.mjs);
  // empty output (a failed run) is not cached.
  const stdout = await coreRunCache.get(
    "stats",
    [script, ...dataRootDeps(careerOpsRoot())],
    () =>
      new Promise<string>((resolve) => {
        // process.execPath + windowsHide: see api/doctor/route.ts — a stale inherited
        // console kills every child with 0xC0000142 on Windows; never inherit one.
        execFile(process.execPath, [script], { cwd: resolveCodeRoot(process.cwd(), process.env), env: coreProfileEnv(careerOpsRoot()), timeout: 20_000, maxBuffer: 8 << 20, windowsHide: true }, (err, out) =>
          resolve(err ? "" : out || ""),
        );
      }),
    { cacheIf: (out) => out.includes("{") },
  );

  try {
    // dotenv and friends can print a banner before the payload, so the JSON
    // starts at the first brace rather than at byte 0 (the same slice
    // /api/followups uses).
    const start = stdout.indexOf("{");
    if (start < 0) return Response.json({ available: false, stats: null });
    return Response.json({ available: true, stats: JSON.parse(stdout.slice(start)) });
  } catch {
    return Response.json({ available: false, stats: null });
  }
}
