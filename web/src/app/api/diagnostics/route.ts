import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { getProfilePath } from "@/lib/core/profile-path.mjs";
import { resolveTrackerPath } from "@/lib/core/tracker-files.mjs";
import { isNodeVersionSupported, NODE_SUPPORT_RANGE } from "@/lib/diagnostics-domain.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const root = careerOpsRoot();
    const profilePath = getProfilePath(root);
    const trackerPath = resolveTrackerPath(root);

    const isNodeSupported = isNodeVersionSupported(process.version);

    const hasCv = fs.existsSync(path.join(root, "cv.md"));
    const hasProfile = fs.existsSync(profilePath);
    const hasStrategy = fs.existsSync(path.join(root, "modes", "_profile.md"));
    const hasPortals = fs.existsSync(path.join(root, "portals.yml"));
    const hasTracker = fs.existsSync(trackerPath);
    const hasReports = fs.existsSync(path.join(root, "reports"));
    const hasOutput = fs.existsSync(path.join(root, "output"));

    const checks = [
      {
        category: "System",
        name: "Node.js Runtime",
        status: isNodeSupported ? "ok" : "warn",
        details: `${process.version} (${process.platform} ${process.arch}) — ${
          isNodeSupported ? `Supported (${NODE_SUPPORT_RANGE})` : `Node ${NODE_SUPPORT_RANGE} required`
        }`,
      },
      {
        category: "System",
        name: "Data Root Directory",
        status: fs.existsSync(root) ? "ok" : "error",
        details: root,
      },
      {
        category: "Career Profile",
        name: "Master CV (cv.md)",
        status: hasCv ? "ok" : "warn",
        details: hasCv ? "Present" : "Missing (recommended to create)",
        fix: hasCv ? undefined : "Open CV & Resume to create or import cv.md",
      },
      {
        category: "Career Profile",
        name: "Targeting Profile (config/profile.yml)",
        status: hasProfile ? "ok" : "warn",
        details: hasProfile ? "Configured" : "Missing",
        fix: hasProfile ? undefined : "Configure target roles and compensation in Profile & Target",
      },
      {
        category: "Career Profile",
        name: "Profile Strategy (modes/_profile.md)",
        status: hasStrategy ? "ok" : "warn",
        details: hasStrategy ? "Present" : "Missing",
        fix: hasStrategy ? undefined : "Copy modes/_profile.template.md to modes/_profile.md",
      },
      {
        category: "Job Discovery",
        name: "Portals Configuration (portals.yml)",
        status: hasPortals ? "ok" : "warn",
        details: hasPortals ? "Present" : "Missing",
        fix: hasPortals ? undefined : "Copy templates/portals.example.yml to portals.yml",
      },
      {
        category: "Storage",
        name: "Applications Tracker (data/applications.md)",
        status: "ok",
        details: hasTracker ? "Active" : "Will create on first application",
      },
      {
        category: "Storage",
        name: "Reports Directory (reports/)",
        status: "ok",
        details: hasReports ? "Ready" : "Will create on first evaluation",
      },
      {
        category: "Storage",
        name: "Output Artifacts (output/)",
        status: "ok",
        details: hasOutput ? "Ready" : "Will create on first PDF generation",
      },
    ];

    return Response.json({
      timestamp: new Date().toISOString(),
      root,
      checks,
    });
  } catch (err) {
    console.error("GET /api/diagnostics failed", err);
    return Response.json({ error: "Failed to inspect diagnostics" }, { status: 500 });
  }
}
