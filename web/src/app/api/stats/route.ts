import { coreProfileEnv, getProfilePath } from "@/lib/core/profile-path.mjs";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { followupsPath, scanHistoryPath } from "@/lib/core/lane-paths.mjs";
import { resolveTrackerPath } from "@/lib/core/tracker-files.mjs";
import { filesToken } from "@/lib/stat-file-cache.mjs";
import { createRunCache, localModulesToken } from "@/lib/stats-cache.mjs";
import { localDay } from "@/lib/home/awaiting.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StatsBody = { available: boolean; stats: unknown };

// stats.mjs reads the whole scan history (100+ MB on a long search) on every
// run, so one run takes seconds. Its answer depends only on the files listed
// below, stats.mjs and the local modules it loads, and today's date (the cold
// follow-up count and generatedAt), so a run is reused until one of those
// changes. Only an available answer is kept: a failed run is tried again on
// the next request. Two requests that arrive while a run is going share it.
const cache = createRunCache<StatsBody>({
  keep: (body) => body.available,
  fallback: () => ({ available: false, stats: null }),
});

function statsToken(script: string, root: string): string {
  const tracker = resolveTrackerPath(root);
  const data = path.join(root, "data");
  const code = path.dirname(script);
  return [
    // No argument: localDay() reads the clock on every call, so the token
    // changes at local midnight.
    localDay(),
    localModulesToken(script, filesToken),
    filesToken([
      tracker,
      path.join(path.dirname(tracker), "status-log.tsv"),
      scanHistoryPath(root),
      followupsPath(root),
      path.join(data, "scan-runs.tsv"),
      path.join(data, "portal-health.tsv"),
      path.join(root, "portals.yml"),
      getProfilePath(root),
      // Shipped files the modules read, which the import walk cannot see. The
      // modules that read them sit beside stats.mjs and resolve these paths
      // from their own directory, so the script's directory is the same root.
      path.join(code, "templates", "states.yml"),
      path.join(code, "tracker-aliases.json"),
    ]),
  ].join("\n");
}

export async function GET() {
  const script = rootScript("stats");
  if (!fs.existsSync(script)) return Response.json({ available: false, stats: null });

  const root = careerOpsRoot();
  return Response.json(await cache(() => statsToken(script, root), () => runStats(script, root)));
}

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
async function runStats(script: string, root: string): Promise<StatsBody> {
  const stdout = await new Promise<string>((resolve) => {
    // process.execPath + windowsHide: see api/doctor/route.ts — a stale inherited
    // console kills every child with 0xC0000142 on Windows; never inherit one.
    execFile(process.execPath, [script], { cwd: resolveCodeRoot(process.cwd(), process.env), env: coreProfileEnv(root), timeout: 20_000, maxBuffer: 8 << 20, windowsHide: true }, (err, out) =>
      resolve(err ? "" : out || ""),
    );
  });

  try {
    // dotenv and friends can print a banner before the payload, so the JSON
    // starts at the first brace rather than at byte 0 (the same slice
    // /api/followups uses).
    const start = stdout.indexOf("{");
    if (start < 0) return { available: false, stats: null };
    return { available: true, stats: JSON.parse(stdout.slice(start)) };
  } catch {
    return { available: false, stats: null };
  }
}
