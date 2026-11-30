import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

// The WEB build's own version + channel (NOT the user's data checkout) — read from
// the repo's VERSION (parent of the web/ cwd). The channel is derived from a
// pre-release suffix (`-rc`/`-beta`) so the UI can show a beta banner + the bug
// reporter can tag the right release. Invisible to stable installs (the updater
// reads VERSION from `main`, which stays stable while the bundle lives on a branch).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function readVersion(): string {
  const candidates = [path.join(process.cwd(), "..", "VERSION"), path.join(process.cwd(), "VERSION")];
  for (const p of candidates) {
    try {
      // Candidate roots differ between `next dev` and the packaged app. They
      // are runtime probes; asking Turbopack to trace `p` includes the project.
      const v = fs.readFileSync(/* turbopackIgnore: true */ p, "utf8").split(/\s+/)[0].trim();
      if (v) return v;
    } catch {
      /* next candidate */
    }
  }
  return "";
}

// Every page's beta banner asks for this, and the answer changes only when the
// checkout moves: keep the commit for a minute instead of running git each time.
let shaCache: { at: number; sha: Promise<string> } | null = null;
function cachedSha(): Promise<string> {
  if (!shaCache || Date.now() - shaCache.at >= 60_000) shaCache = { at: Date.now(), sha: shortSha() };
  return shaCache.sha;
}

function shortSha(): Promise<string> {
  // execFile with an argv array, never a shell string: the argument list is
  // fixed here, but the web layer does not hand a shell a command line at all
  // (see api/doctor/route.ts). windowsHide: a stale inherited console kills
  // every child with 0xC0000142 on Windows; never inherit one.
  return new Promise((resolve) => {
    execFile("git", ["rev-parse", "--short", "HEAD"], { cwd: process.cwd(), windowsHide: true }, (err, out) =>
      resolve(err ? "" : out.toString().trim()),
    );
  });
}

function webVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"));
    return typeof pkg.version === "string" ? pkg.version : "";
  } catch {
    return "";
  }
}

export async function GET() {
  const coreVersion = readVersion();
  const web = webVersion();
  const m = coreVersion.match(/-(rc|beta|alpha|next)\b/i);
  // Channel precedence: an explicit core pre-release suffix wins (RC installs);
  // otherwise the web component's own maturity decides — pre-1.0 on main IS the
  // alpha (release-please versions web/ independently), and the banner/bug-report
  // stay visible until the web graduates to 1.0.
  const channel = m ? m[1].toLowerCase() : web && /^0\./.test(web) ? "alpha" : "stable";
  const version = web ? `web ${web}` : coreVersion;
  return Response.json({ version, coreVersion, channel, sha: await cachedSha() });
}
