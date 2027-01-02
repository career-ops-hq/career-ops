import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { runCoreCli } from "@/lib/core-cli";
import { readJsonObject } from "@/lib/json-body";
import { parseTrainingTsv, sanitizeCell, validateOptionalPct } from "@/lib/training-tsv.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type AssessmentItem = {
  id: string;
  date: string;
  company: string;
  reportNum: string | null;
  platform: string;
  subject: string;
  threshold: number | null;
  score: number | null;
  status: "Passed" | "Failed" | "Recorded" | "Submitted" | "Take-Home";
  staleNote: string;
  kind: "skills-test" | "take-home";
  deadline: string | null;
  deliverable: string | null;
  requirementsUrl: string | null;
  submittedAt: string | null;
  proof: string | null;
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
    company?: unknown;
    reportNum?: unknown;
    report?: unknown;
    platform?: unknown;
    subject?: unknown;
    threshold?: unknown;
    score?: unknown;
    staleNote?: unknown;
    notes?: unknown;
  }>(req);
  if (!body) {
    return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  }

  const company = sanitizeCell(body.company);
  const platform = sanitizeCell(body.platform);
  const subject = sanitizeCell(body.subject);
  const report = sanitizeCell(body.reportNum ?? body.report);
  const staleNote = sanitizeCell(body.staleNote ?? body.notes);

  if (!company || !platform || !subject) {
    return Response.json({ error: "Company, Platform, and Subject are required" }, { status: 400 });
  }
  for (const [label, value] of [
    ["Company", company],
    ["Platform", platform],
    ["Subject", subject],
    ["Report #", report],
    ["Notes", staleNote],
  ] as const) {
    if (value === "-h" || value.startsWith("--")) {
      return Response.json({ error: `${label} cannot be "-h" or begin with "--"` }, { status: 400 });
    }
  }

  const thresholdCheck = validateOptionalPct(body.threshold, "Threshold");
  if (!thresholdCheck.ok) {
    return Response.json({ error: thresholdCheck.error }, { status: 400 });
  }
  const scoreCheck = validateOptionalPct(body.score, "Score");
  if (!scoreCheck.ok) {
    return Response.json({ error: scoreCheck.error }, { status: 400 });
  }

  const args = [
    "add",
    "--company",
    company,
    "--platform",
    platform,
    "--subject",
    subject,
  ];
  if (report) args.push("--report", report);
  if (thresholdCheck.value) args.push("--threshold", thresholdCheck.value);
  if (scoreCheck.value) args.push("--score", scoreCheck.value);
  if (staleNote) args.push("--stale", staleNote);

  const dataRoot = careerOpsRoot();

  try {
    const cliResult = await runCoreCli("assessment-log", args, {
      env: { CAREER_OPS_ROOT: dataRoot },
    });

    if (cliResult.timedOut) {
      return Response.json({ error: "Timed out saving assessment to data/assessments.tsv" }, { status: 504 });
    }
    if (cliResult.code !== 0) {
      console.error("assessment-log CLI failed:", cliResult.stderr || `exit ${cliResult.code}`);
      return Response.json(
        { error: cliResult.stderr.trim() || "Failed to save assessment" },
        { status: 500 },
      );
    }

    return Response.json({ success: true });
  } catch (err) {
    console.error("POST /api/training failed", err);
    return Response.json({ error: "Failed to save assessment" }, { status: 500 });
  }
}
