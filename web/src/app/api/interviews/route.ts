import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, readApplications, withAppliedDates } from "@/lib/career-ops";
import { resolveUserFileWriteTarget, atomicWrite } from "@/lib/core/safe-write";
import {
  debriefHeaderLine,
  debriefHeadingMatches,
  formatDebriefSection,
  nextDebriefRoundNumber,
  parseDebriefConfidence,
  resolveDebriefFileName,
  resolveDisambiguatedDebriefFileName,
} from "@/lib/interview-prep.mjs";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const INTERVIEW_STATUSES = [
  "screen",
  "interview",
  "technical",
  "onsite",
  "final",
  "assessment",
  "round 1",
  "round 2",
];

function daysSinceIsoDate(dateStr: string | undefined, nowMs = Date.now()): number | null {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const parsed = Date.parse(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.floor((nowMs - parsed) / 86_400_000));
}

function evaluateStarResponse(answer: string) {
  const normalized = answer.toLowerCase();
  const hasNumbers = /\b\d+(?:\.\d+)?%|\$\d|\b\d+x\b|\b\d+\s*(?:ms|s|sec|min|hrs?|days?|users?|requests?|engineers?)\b/i.test(answer);
  const hasSituation = /\b(situation|context|when|background|at\s+\w+)\b/.test(normalized);
  const hasAction = /\b(action|built|designed|led|architected|migrated|refactored|implemented|decided|trade-?off)\b/.test(normalized);
  const hasReflection = /\b(learn|learned|lesson|reflect|reflection|next time|differently|improve)\b/.test(normalized);

  const suggestions: string[] = [];
  if (answer.length < 150) {
    suggestions.push("Your response is concise. Expand on the specific technical actions you personally led.");
  }
  if (!hasSituation) {
    suggestions.push("Set up the Situation clearly with team scope and business constraints before diving into the fix.");
  }
  if (!hasAction) {
    suggestions.push("Emphasize the Action choices and architectural trade-offs you evaluated rather than only the outcome.");
  }
  if (!hasNumbers) {
    suggestions.push("Quantify the Result where accurate (e.g. latency change, error reduction, delivery timeline, or user impact).");
  }
  if (!hasReflection) {
    suggestions.push("Close with a brief Reflection (+R): what you would change or repeat next time.");
  }

  const strengths: string[] = [];
  if (answer.length >= 150) strengths.push("Detailed narrative length");
  if (hasSituation) strengths.push("Includes context/situation setup");
  if (hasAction) strengths.push("Highlights concrete actions");
  if (hasNumbers) strengths.push("Includes measurable indicators");
  if (hasReflection) strengths.push("Includes reflection/lessons learned");
  if (strengths.length === 0) strengths.push("Addresses the core prompt directly");

  const score =
    suggestions.length <= 1 && answer.length >= 150
      ? "Strong"
      : suggestions.length <= 2
        ? "Solid"
        : "Needs Detail";

  return {
    score,
    strengths,
    improvements: suggestions.length > 0
      ? suggestions
      : ["Solid STAR+R structure. Keep delivery crisp at around 90–120 seconds."],
    followUpQuestion: "What trade-off in that approach would you revisit first if traffic grew 10x?",
  };
}

export async function GET() {
  try {
    const root = careerOpsRoot();
    const apps = await withAppliedDates(readApplications());
    const interviews = apps.filter((a) =>
      INTERVIEW_STATUSES.some((s) => a.status.toLowerCase().includes(s)),
    );

    const prepDir = path.join(root, "interview-prep");
    let storyBank = "";
    const storyBankPath = path.join(prepDir, "story-bank.md");
    try {
      storyBank = fs.readFileSync(storyBankPath, "utf8");
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
    }

    let prepFiles: string[] = [];
    try {
      prepFiles = fs
        .readdirSync(prepDir)
        .filter((f) => f.endsWith(".md") && f !== "story-bank.md")
        .sort();
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
    }

    const latencyAlerts = interviews
      .map((app) => {
        const refDate = app.lastStatusChange || app.appliedDate || app.date;
        const days = daysSinceIsoDate(refDate);
        return days !== null && days >= 30
          ? { n: app.n, company: app.company, role: app.role, status: app.status, daysSinceUpdate: days, refDate }
          : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    return Response.json({
      interviews,
      storyBank,
      prepFiles,
      latencyAlerts,
    });
  } catch (err) {
    console.error("GET /api/interviews failed", err);
    return Response.json(
      { error: "Failed to load interview workspace data" },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject<{
    action?: unknown;
    company?: unknown;
    role?: unknown;
    question?: unknown;
    answer?: unknown;
    confidence?: unknown;
    notes?: unknown;
    date?: unknown;
    round?: unknown;
  }>(req);
  if (!body) {
    return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action.trim() : "";

  if (action === "debrief") {
    const company = typeof body.company === "string" ? body.company.trim() : "";
    if (!company) {
      return Response.json({ error: "Company is required" }, { status: 400 });
    }

    const role = typeof body.role === "string" ? body.role.trim() : "";
    const round = typeof body.round === "string" ? body.round.trim() : "";
    const question = typeof body.question === "string" ? body.question.trim() : "";
    const answer = typeof body.answer === "string" ? body.answer.trim() : "";
    const notes = typeof body.notes === "string" ? body.notes.trim() : "";
    const rawDate = typeof body.date === "string" ? body.date.trim() : "";
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : new Date().toISOString().slice(0, 10);

    const parsedConfidence = parseDebriefConfidence(body.confidence);
    if (!parsedConfidence.ok) {
      return Response.json({ error: parsedConfidence.error }, { status: 400 });
    }
    const confidence = parsedConfidence.value;

    let fileName = resolveDebriefFileName(company, role);
    if (!fileName) {
      return Response.json({ error: "Company name must include letters or digits" }, { status: 400 });
    }

    try {
      const root = careerOpsRoot();
      let targetPath = resolveUserFileWriteTarget(path.join(root, "interview-prep", fileName));

      let current = `${debriefHeaderLine(company, role)}\n`;
      if (fs.existsSync(targetPath)) {
        const existing = fs.readFileSync(targetPath, "utf8");
        if (debriefHeadingMatches(existing, company, role)) {
          current = existing;
        } else {
          const disambiguated = resolveDisambiguatedDebriefFileName(company, role);
          if (!disambiguated) {
            return Response.json({ error: "Debrief file belongs to a different application" }, { status: 409 });
          }
          fileName = disambiguated;
          targetPath = resolveUserFileWriteTarget(path.join(root, "interview-prep", fileName));
          if (fs.existsSync(targetPath)) {
            const altExisting = fs.readFileSync(targetPath, "utf8");
            if (!debriefHeadingMatches(altExisting, company, role)) {
              return Response.json({ error: "Debrief file belongs to a different application" }, { status: 409 });
            }
            current = altExisting;
          }
        }
      }

      const roundNumber = nextDebriefRoundNumber(current, round);
      const entry = formatDebriefSection({
        roundNumber,
        date,
        role,
        roundType: round || "Interview",
        confidence,
        question,
        answer,
        notes,
      });

      atomicWrite(targetPath, current + entry);
      return Response.json({ success: true, file: fileName, roundNumber });
    } catch (err) {
      console.error("POST /api/interviews debrief write failed", err);
      return Response.json({ error: "Failed to save interview debrief" }, { status: 500 });
    }
  }

  if (action === "practice-feedback") {
    const answer = typeof body.answer === "string" ? body.answer.trim() : "";
    if (!answer) {
      return Response.json({ error: "Practice answer is required" }, { status: 400 });
    }
    return Response.json({ feedback: evaluateStarResponse(answer) });
  }

  return Response.json({ error: "Invalid action" }, { status: 400 });
}
