import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, readApplications } from "@/lib/career-ops";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type ReplyCandidate = {
  id: string;
  date: string;
  sender?: string;
  subject?: string;
  snippet: string;
  classification: "interview" | "rejection" | "questionnaire" | "offer" | "other";
  matchedCompany?: string;
  matchedAppNumber?: string;
  suggestedStatus?: string;
  confidence: number;
};

function getRepliesPath(root: string): string {
  const override = process.env.CAREER_OPS_REPLY_CANDIDATES?.trim();
  return override ? path.resolve(override) : path.join(root, "data", "reply-candidates.json");
}

function readReplyCandidates(repliesPath: string): { exists: boolean; candidates: ReplyCandidate[] } {
  let raw: string;
  try {
    raw = fs.readFileSync(repliesPath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { exists: false, candidates: [] };
    }
    throw err;
  }

  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("reply-candidates.json must be a JSON array");
  }
  return { exists: true, candidates: parsed as ReplyCandidate[] };
}

export async function GET() {
  const root = careerOpsRoot();
  const repliesPath = getRepliesPath(root);

  try {
    const { candidates } = readReplyCandidates(repliesPath);
    return Response.json({ candidates });
  } catch (err) {
    console.error("Failed to read data/reply-candidates.json:", err);
    return Response.json({ error: "Failed to read reply candidates" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJsonObject<{
      message?: unknown;
      sender?: unknown;
      subject?: unknown;
    }>(req);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const message = typeof body.message === "string" ? body.message : "";
    const sender = typeof body.sender === "string" && body.sender.trim() ? body.sender.trim() : undefined;
    const subject = typeof body.subject === "string" && body.subject.trim() ? body.subject.trim() : undefined;

    if (!message.trim()) {
      return Response.json({ error: "Message content is required" }, { status: 400 });
    }

    const root = careerOpsRoot();
    const apps = readApplications();
    const lower = `${message} ${subject || ""}`.toLowerCase();

    // Check explicit rejection phrases before offer/interview checks so phrasing
    // like "not moving forward" or "unable to offer you" is never misclassified.
    let classification: ReplyCandidate["classification"] = "other";
    let suggestedStatus = "Applied";
    let confidence = 0.7;

    if (
      lower.includes("pursuing other candidates") ||
      lower.includes("not moving forward") ||
      lower.includes("decided not to proceed") ||
      lower.includes("position has been filled") ||
      lower.includes("other candidates whose") ||
      lower.includes("not to move forward") ||
      lower.includes("will not be moving forward") ||
      lower.includes("unable to offer you") ||
      lower.includes("will not be offering") ||
      lower.includes("offered the position to another") ||
      lower.includes("decided to move forward with other") ||
      lower.includes("decided to pursue other") ||
      lower.includes("unfortunately, we will not") ||
      lower.includes("unfortunately we will not") ||
      lower.includes("unfortunately, we are not") ||
      lower.includes("unfortunately we are not") ||
      lower.includes("unfortunately, we have decided") ||
      lower.includes("unfortunately we have decided") ||
      lower.includes("unfortunately, at this time") ||
      lower.includes("unfortunately at this time") ||
      lower.includes("unfortunately, after careful") ||
      lower.includes("unfortunately after careful") ||
      lower.includes("wish you the best in your job search") ||
      lower.includes("best of luck with your job search")
    ) {
      classification = "rejection";
      suggestedStatus = "Rejected";
      confidence = 0.92;
    } else if (
      lower.includes("pleased to offer") ||
      lower.includes("offer of employment") ||
      lower.includes("formal offer") ||
      lower.includes("extend an offer") ||
      lower.includes("congratulations on your offer") ||
      lower.includes("offer letter") ||
      lower.includes("compensation package")
    ) {
      classification = "offer";
      suggestedStatus = "Offer";
      confidence = 0.95;
    } else if (
      lower.includes("interview") ||
      lower.includes("chat with") ||
      lower.includes("schedule a call") ||
      lower.includes("calendly.com") ||
      lower.includes("availabilities") ||
      lower.includes("phone screen")
    ) {
      classification = "interview";
      suggestedStatus = "Interview";
      confidence = 0.9;
    } else if (
      lower.includes("assessment") ||
      lower.includes("hackerrank") ||
      lower.includes("codesignal") ||
      lower.includes("take-home") ||
      lower.includes("questionnaire")
    ) {
      classification = "questionnaire";
      suggestedStatus = "Screen";
      confidence = 0.85;
    }

    let matchedCompany: string | undefined;
    let matchedAppNumber: string | undefined;
    for (const app of apps) {
      if (app.company && lower.includes(app.company.toLowerCase())) {
        matchedCompany = app.company;
        matchedAppNumber = app.n;
        break;
      }
    }

    const newCandidate: ReplyCandidate = {
      id: `rep-${Date.now()}`,
      date: new Date().toISOString().slice(0, 10),
      sender,
      subject,
      snippet: message.slice(0, 300) + (message.length > 300 ? "..." : ""),
      classification,
      matchedCompany,
      matchedAppNumber,
      suggestedStatus,
      confidence,
    };

    const repliesPath = getRepliesPath(root);
    let current: ReplyCandidate[] = [];
    try {
      current = readReplyCandidates(repliesPath).candidates;
    } catch (err) {
      console.error("Failed to parse data/reply-candidates.json:", err);
      return Response.json({ error: "Failed to parse data/reply-candidates.json" }, { status: 500 });
    }

    current.unshift(newCandidate);
    const target = resolveUserFileWriteTarget(repliesPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    atomicWrite(target, JSON.stringify(current, null, 2));

    return Response.json({ success: true, candidate: newCandidate });
  } catch (err) {
    console.error("Failed to process reply candidate:", err);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
