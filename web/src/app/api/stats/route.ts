import { coreProfileEnv, getProfilePath } from "@/lib/core/profile-path.mjs";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { createStatsRouteCache, localImportClosure, statsDepsToken } from "@/lib/stats-cache.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Caching lives in lib/stats-cache.mjs (#8396): the payload is kept in
// memory, keyed on the stamps of every file stats.mjs reads; a spawn or
// parse failure is never cached. The tracker (and status-log.tsv beside it)
// resolves through the core's path-resolver, the same way stats.mjs resolves
// it; without it caching is bypassed rather than keyed on a guessed path.
type PathResolver = { resolveTrackerPath: (root: string) => string };
let pathResolver: PathResolver | null = null;
async function loadPathResolver(): Promise<PathResolver | null> {
  if (pathResolver) return pathResolver;
  const file = path.join(
    /* turbopackIgnore: true */ resolveCodeRoot(process.cwd(), process.env),
    "path-resolver.mjs",
  );
  try {
    const mod = (await import(/* webpackIgnore: true */ pathToFileURL(file).href)) as Partial<PathResolver>;
    if (typeof mod.resolveTrackerPath !== "function") return null;
    pathResolver = mod as PathResolver;
    return pathResolver;
  } catch {
    return null;
  }
}

const statsCache = createStatsRouteCache();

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

  const resolver = await loadPathResolver();
  const token = resolver ? statsDepsToken(careerOpsRoot(), resolver.resolveTrackerPath(careerOpsRoot()), {
    profileFile: getProfilePath(careerOpsRoot()),
    codeFiles: [...localImportClosure(script), path.join(/* turbopackIgnore: true */ resolveCodeRoot(process.cwd(), process.env), "templates", "states.yml")],
  }) : null;

  const body = await statsCache.get(token, async () => {
    const stdout = await new Promise<string>((resolve) => {
    // process.execPath + windowsHide: see api/doctor/route.ts — a stale inherited
    // console kills every child with 0xC0000142 on Windows; never inherit one.
    execFile(process.execPath, [script], { cwd: resolveCodeRoot(process.cwd(), process.env), env: coreProfileEnv(careerOpsRoot()), timeout: 20_000, maxBuffer: 8 << 20, windowsHide: true }, (err, out) =>
      resolve(err ? "" : out || ""),
    );
  });

    try {
      // dotenv and friends can print a banner before the payload, so the JSON
      // starts at the first brace rather than at byte 0 (the same slice
      // /api/followups uses).
      const start = stdout.indexOf("{");
      // A spawn or parse failure returns null: never cached, answered as
      // unavailable below.
      if (start < 0) return null;
      return { available: true, stats: JSON.parse(stdout.slice(start)) };
    } catch {
      return null;
    }
  });

  return Response.json(body ?? { available: false, stats: null });
}
