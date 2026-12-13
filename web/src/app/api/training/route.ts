import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";
import {
  formatTrainingTsvRow,
  normalizeTrainingStatus,
  parseTrainingTsv,
  sanitizeCell,
  TRAINING_TSV_HEADER,
} from "@/lib/training-tsv.mjs";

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

export async function GET() {
  const assessPath = path.join(careerOpsRoot(), "data", "assessments.tsv");

  let content: string;
  try {
    content = fs.readFileSync(assessPath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return Response.json({ assessments: [] });
    }
    console.error("GET /api/training failed", err);
    return Response.json({ error: "Failed to read data/assessments.tsv" }, { status: 500 });
  }

  return Response.json({ assessments: parseTrainingTsv(content) });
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
  const sStatus = normalizeTrainingStatus(body.status);
  const sNotes = sanitizeCell(body.notes);

  if (!sPlatform || !sSubject) {
    return Response.json({ error: "Platform and Subject are required" }, { status: 400 });
  }

  try {
    const targetPath = resolveUserFileWriteTarget(path.join(careerOpsRoot(), "data", "assessments.tsv"));
    let current = `${TRAINING_TSV_HEADER}\n`;
    try {
      current = fs.readFileSync(targetPath, "utf8");
      if (current.length > 0 && !current.endsWith("\n")) {
        current += "\n";
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    const row = formatTrainingTsvRow({
      date: today,
      platform: sPlatform,
      subject: sSubject,
      score: sScore,
      status: sStatus,
      notes: sNotes,
    });
    atomicWrite(targetPath, current + row);

    return Response.json({ success: true });
  } catch (err) {
    console.error("POST /api/training failed", err);
    return Response.json({ error: "Failed to save assessment" }, { status: 500 });
  }
}
