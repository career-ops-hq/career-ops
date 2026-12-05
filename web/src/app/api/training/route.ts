import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type AssessmentItem = {
  id: string;
  date: string;
  platform: string;
  subject: string;
  score: string;
  status: "Passed" | "Completed" | "In Progress";
  notes?: string;
};

const VALID_STATUSES = new Set<AssessmentItem["status"]>(["Passed", "Completed", "In Progress"]);

const sanitizeCell = (val: unknown, def = ""): string => {
  if (typeof val !== "string") return def;
  return val.replace(/[\t\r\n]+/g, " ").trim() || def;
};

export async function GET() {
  const assessPath = path.join(careerOpsRoot(), "data", "assessments.tsv");
  const assessments: AssessmentItem[] = [];

  if (fs.existsSync(assessPath)) {
    try {
      const content = fs.readFileSync(assessPath, "utf8");
      const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
      for (let i = 1; i < lines.length; i++) {
        const parts = lines[i].split("\t");
        if (parts.length >= 3) {
          const rawStatus = parts[4]?.trim() as AssessmentItem["status"];
          assessments.push({
            id: `ass-${i}`,
            date: parts[0]?.trim() || "",
            platform: parts[1]?.trim() || "",
            subject: parts[2]?.trim() || "",
            score: parts[3]?.trim() || "N/A",
            status: VALID_STATUSES.has(rawStatus) ? rawStatus : "Completed",
            notes: parts[5]?.trim() || "",
          });
        }
      }
    } catch (err) {
      console.error("GET /api/training failed", err);
      return Response.json({ error: "Failed to read data/assessments.tsv" }, { status: 500 });
    }
  }

  return Response.json({ assessments });
}

export async function POST(req: Request) {
  const body = await readJsonObject<{
    platform?: unknown;
    subject?: unknown;
    score?: unknown;
    status?: unknown;
    notes?: unknown;
  }>(req);
  if (!body) {
    return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  }

  const sPlatform = sanitizeCell(body.platform);
  const sSubject = sanitizeCell(body.subject);
  const sScore = sanitizeCell(body.score, "N/A");
  const rawStatus = sanitizeCell(body.status, "Completed");
  const sStatus = VALID_STATUSES.has(rawStatus as AssessmentItem["status"]) ? rawStatus : "Completed";
  const sNotes = sanitizeCell(body.notes);

  if (!sPlatform || !sSubject) {
    return Response.json({ error: "Platform and Subject are required" }, { status: 400 });
  }

  try {
    const targetPath = resolveUserFileWriteTarget(path.join(careerOpsRoot(), "data", "assessments.tsv"));
    let current = "Date\tPlatform\tSubject\tScore\tStatus\tNotes\n";
    if (fs.existsSync(targetPath)) {
      current = fs.readFileSync(targetPath, "utf8");
      if (current.length > 0 && !current.endsWith("\n")) {
        current += "\n";
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    const row = `${today}\t${sPlatform}\t${sSubject}\t${sScore}\t${sStatus}\t${sNotes}\n`;
    atomicWrite(targetPath, current + row);

    return Response.json({ success: true });
  } catch (err) {
    console.error("POST /api/training failed", err);
    return Response.json({ error: "Failed to save assessment" }, { status: 500 });
  }
}
