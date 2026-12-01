import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { careerOpsRoot, readApplications, readStatusLog, rootScript, type Application } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { readJsonObject } from "@/lib/json-body";

export const dynamic = "force-dynamic";

/**
 * The Internship type is a VIEW over Application rows in data/applications.md.
 * Extended fields (track, source, etc.) are encoded in the Notes column as
 * pipe-delimited tags: "track:DS | source:simplify-github | Posted: 3d ago"
 */
export type Internship = {
  id: string;        // maps to Application.n
  company: string;
  role: string;
  location: string;
  status: string;    // canonical states from states.yml
  dateAdded: string; // Application.date
  url?: string;      // Application.applyLink
  notes: string;
  score?: string;
  // Extended fields parsed from Notes tags
  track?: string;
  source?: string;
  requirements?: string;
  deadline?: string;
  workAuth?: string;
  gradEligibility?: string;
  resumeFile?: string;
  statusLog?: { date: string; from: string; to: string; note?: string }[];
};

/** Status mapping: internship UI statuses → canonical tracker states */
const STATUS_TO_CANONICAL: Record<string, string> = {
  wishlist: "Evaluated",
  applied: "Applied",
  interviewing: "Interview",
  offered: "Offer",
  rejected: "Rejected",
  accepted: "Hired",
  closed: "Discarded",
  not_posted: "SKIP",
  unknown: "Evaluated",
};

/** Reverse mapping: canonical tracker states → internship UI statuses */
const CANONICAL_TO_STATUS: Record<string, string> = {
  Evaluated: "wishlist",
  Applied: "applied",
  Responded: "applied",
  Interview: "interviewing",
  Offer: "offered",
  Hired: "accepted",
  Rejected: "rejected",
  Discarded: "closed",
  SKIP: "not_posted",
};

/** Parse extended fields from the Notes column. Tags are "key:value" separated by " | ". */
function parseNoteTags(notes: string): Record<string, string> {
  const tags: Record<string, string> = {};
  const parts = notes.split(" | ");
  const plainParts: string[] = [];
  for (const part of parts) {
    const m = part.match(/^(\w+):(.+)$/);
    if (m) {
      tags[m[1]] = m[2].trim();
    } else {
      plainParts.push(part);
    }
  }
  tags._plain = plainParts.join(" | ");
  return tags;
}

/** Encode extended fields back into Notes tags. */
function encodeNoteTags(fields: Record<string, string | undefined>, plainNotes: string): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(fields)) {
    if (val) parts.push(`${key}:${val}`);
  }
  if (plainNotes) parts.push(plainNotes);
  return parts.join(" | ");
}

/** Convert an Application row to an Internship view. */
export function appToInternship(
  app: Application,
  statusLog?: { date: string; from: string; to: string; note?: string }[],
): Internship {
  const tags = parseNoteTags(app.notes);
  return {
    id: app.n,
    company: app.company,
    role: app.role,
    location: app.location,
    status: CANONICAL_TO_STATUS[app.status] ?? "unknown",
    dateAdded: app.date,
    url: app.applyLink || undefined,
    notes: tags._plain || "",
    score: app.score || undefined,
    track: tags.track,
    source: tags.source,
    requirements: tags.requirements,
    deadline: tags.deadline,
    workAuth: tags.workAuth,
    gradEligibility: tags.gradEligibility,
    resumeFile: tags.resumeFile,
    ...(statusLog && statusLog.length > 0 ? { statusLog } : {}),
  };
}

// GET: return all internships (optionally filtered by source)
export async function GET(req: Request) {
  const apps = readApplications();
  const statusLogRows = readStatusLog();
  const logsByNum = new Map<string, { date: string; from: string; to: string; note?: string }[]>();
  for (const row of statusLogRows) {
    const key = String(row.num);
    let list = logsByNum.get(key);
    if (!list) {
      list = [];
      logsByNum.set(key, list);
    }
    list.push({
      date: row.date,
      from: CANONICAL_TO_STATUS[row.from] ?? "unknown",
      to: CANONICAL_TO_STATUS[row.to] ?? "unknown",
      ...(row.note ? { note: row.note } : {}),
    });
  }

  const { searchParams } = new URL(req.url);
  const sourceFilter = searchParams.get("source");

  let internships = apps.map((app) => {
    const key = /^\d+$/.test(app.n) ? String(Number(app.n)) : app.n;
    return appToInternship(app, logsByNum.get(key));
  });
  if (sourceFilter) {
    internships = internships.filter((i) => i.source === sourceFilter);
  }
  return Response.json(internships);
}

// POST: add a new internship by writing a TSV and running merge-tracker
export async function POST(req: Request) {
  const body = await readJsonObject<Record<string, string | undefined>>(req);
  if (!body) {
    return Response.json({ error: "bad json" }, { status: 400 });
  }

  const company = body.company ?? "";
  const role = body.role ?? "";
  if (!company || !role) {
    return Response.json({ error: "company and role required" }, { status: 400 });
  }

  // Dedup: check if company+role already exists
  const apps = readApplications();
  const normC = company.toLowerCase();
  const normR = role.toLowerCase();
  const existing = apps.find(
    (a) => a.company.toLowerCase() === normC && a.role.toLowerCase() === normR,
  );
  if (existing) {
    return Response.json(appToInternship(existing), { status: 200 });
  }

  const status = STATUS_TO_CANONICAL[body.status ?? "wishlist"] ?? "Evaluated";
  const date = body.dateAdded ?? new Date().toISOString().slice(0, 10);

  // Encode extended fields in notes
  const noteTags = encodeNoteTags(
    {
      track: body.track,
      source: body.source,
      requirements: body.requirements,
      deadline: body.deadline,
      workAuth: body.workAuth,
      gradEligibility: body.gradEligibility,
      resumeFile: body.resumeFile,
    },
    body.notes ?? "",
  );

  // Reserve a report number for the new row
  const root = careerOpsRoot();
  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  let num: string;
  try {
    num = execFileSync(process.execPath, [rootScript("reserve-report-num"), "--count", "1"], {
      cwd: codeRoot,
      encoding: "utf8",
      timeout: 10000,
      windowsHide: true,
    }).trim().split("-")[0];
  } catch {
    // Fallback: find max # from existing apps + 1
    const maxN = apps.reduce((m, a) => Math.max(m, parseInt(a.n) || 0), 0);
    num = String(maxN + 1);
  }

  // Write TSV with header
  const tsvDir = path.join(root, "batch", "tracker-additions");
  fs.mkdirSync(tsvDir, { recursive: true });
  const slug = company.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30);
  const tsvName = `${num.padStart(3, "0")}-${slug}.tsv`;
  const tsvFile = path.join(tsvDir, tsvName);
  // Guard: ensure the resolved path stays inside the target directory
  if (!tsvFile.startsWith(tsvDir + path.sep)) {
    return Response.json({ error: "invalid company name" }, { status: 400 });
  }
  const header = "num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl";
  const row = [
    num,
    date,
    company,
    role,
    status,
    body.score ?? "N/A",
    "❌",
    "—",
    noteTags,
    body.url ?? "",
  ].join("\t");
  fs.writeFileSync(tsvFile, `${header}\n${row}\n`);

  // Run merge-tracker
  try {
    execFileSync(process.execPath, [rootScript("merge-tracker")], {
      cwd: codeRoot,
      encoding: "utf8",
      timeout: 30000,
      windowsHide: true,
    });
  } catch (err) {
    // Clean up TSV on merge failure
    try { fs.unlinkSync(tsvFile); } catch { /* ignore */ }
    return Response.json(
      { error: `merge failed: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }

  // Read back the merged result
  const updated = readApplications();
  const added = updated.find(
    (a) => a.company.toLowerCase() === normC && a.role.toLowerCase() === normR,
  );
  return Response.json(added ? appToInternship(added) : { id: num, company, role, status: body.status ?? "wishlist" }, { status: 201 });
}

// PUT: update status and/or resumeFile via set-status.mjs
export async function PUT(req: Request) {
  const body = await readJsonObject<Record<string, string>>(req);
  if (!body) {
    return Response.json({ error: "bad json" }, { status: 400 });
  }

  const id = body.id; // tracker row #
  const newStatus = body.status;
  const resumeFile = "resumeFile" in body ? body.resumeFile : undefined;
  if (!id) return Response.json({ error: "id required" }, { status: 400 });

  const codeRoot = resolveCodeRoot(process.cwd(), process.env);

  // If resumeFile is being updated, rebuild the Notes column tags
  if (resumeFile !== undefined) {
    const apps = readApplications();
    const app = apps.find((a) => a.n === id);
    if (!app) return Response.json({ error: "not found" }, { status: 404 });

    const tags = parseNoteTags(app.notes);
    const oldNotes = app.notes;

    // Rebuild tags with updated resumeFile
    const newNotes = encodeNoteTags(
      {
        track: tags.track,
        source: tags.source,
        requirements: tags.requirements,
        deadline: tags.deadline,
        workAuth: tags.workAuth,
        gradEligibility: tags.gradEligibility,
        resumeFile: resumeFile || undefined, // empty string → remove tag
      },
      tags._plain || "",
    );

    if (newNotes !== oldNotes) {
      const canonStatus = newStatus
        ? (STATUS_TO_CANONICAL[newStatus] ?? newStatus)
        : app.status;
      const args = [
        rootScript("set-status"),
        "--row", id,
        canonStatus,
        "--source", "web",
        "--json",
      ];
      // Use --replace-note when there are existing notes, --note when empty
      const isEmptyNotes = !oldNotes || oldNotes === "—" || oldNotes === "-";
      if (isEmptyNotes) {
        if (newNotes) args.push("--note", newNotes);
      } else {
        args.push("--replace-note", oldNotes, "--note", newNotes || "—");
      }
      try {
        execFileSync(process.execPath, args, {
          cwd: codeRoot,
          encoding: "utf8",
          timeout: 30000,
          windowsHide: true,
        });
      } catch (err) {
        return Response.json(
          { error: `update failed: ${err instanceof Error ? err.message : String(err)}` },
          { status: 500 },
        );
      }
      // Status was already handled in the same set-status call
      const updated = readApplications();
      const updatedApp = updated.find((a) => a.n === id);
      if (!updatedApp) return Response.json({ error: "not found" }, { status: 404 });
      return Response.json(appToInternship(updatedApp));
    }
  }

  // Status-only update (no resumeFile change)
  if (newStatus) {
    const canonStatus = STATUS_TO_CANONICAL[newStatus] ?? newStatus;
    try {
      execFileSync(process.execPath, [
        rootScript("set-status"),
        "--row", id,
        canonStatus,
        "--source", "web",
        "--json",
      ], {
        cwd: codeRoot,
        encoding: "utf8",
        timeout: 30000,
        windowsHide: true,
      });
    } catch (err) {
      return Response.json(
        { error: `status update failed: ${err instanceof Error ? err.message : String(err)}` },
        { status: 500 },
      );
    }
  }

  // Read back updated row
  const apps = readApplications();
  const app = apps.find((a) => a.n === id);
  if (!app) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json(appToInternship(app));
}

// DELETE: delegate to tracker.mjs delete
export async function DELETE(req: Request) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) return Response.json({ error: "id required" }, { status: 400 });

  try {
    execFileSync(process.execPath, [
      rootScript("tracker"),
      "delete",
      "--num", id,
    ], {
      cwd: resolveCodeRoot(process.cwd(), process.env),
      encoding: "utf8",
      timeout: 30000,
      windowsHide: true,
    });
  } catch (err) {
    return Response.json(
      { error: `delete failed: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }

  return Response.json({ ok: true });
}
