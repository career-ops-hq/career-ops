import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { careerOpsRoot, readApplications } from "@/lib/career-ops";
import { runCoreCli } from "@/lib/core-cli";
import { readJsonObject } from "@/lib/json-body";
import { parseStoredReplyCandidate, toReplyCandidateDto } from "@/lib/replies-domain.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type ReplyCandidate = {
  id: string;
  date?: string;
  sender?: string;
  subject?: string;
  snippet: string;
  classification: "interview" | "rejection" | "questionnaire" | "offer" | "other";
  matchedCompany?: string;
  matchedAppNumber?: string;
  matchedAppReport?: string;
  matchedAppStatus?: string;
  suggestedStatus?: string;
  confidence: number;
};

function getRepliesPath(root: string): string {
  const override = process.env.CAREER_OPS_REPLY_CANDIDATES?.trim();
  return override ? path.resolve(root, override) : path.join(root, "data", "reply-candidates.json");
}

function readStoredCandidates(repliesPath: string) {
  let raw: string;
  try {
    raw = fs.readFileSync(repliesPath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { exists: false, entries: [] };
    }
    throw err;
  }

  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("reply-candidates.json must be a JSON array");
  }
  const entries = parsed.map((item, idx) => parseStoredReplyCandidate(item, idx));
  return { exists: true, entries };
}

export async function GET() {
  const root = careerOpsRoot();
  const repliesPath = getRepliesPath(root);

  try {
    const { entries } = readStoredCandidates(repliesPath);
    const apps = readApplications();
    const candidates: ReplyCandidate[] = entries
      .map((entry) => toReplyCandidateDto(entry, apps) as ReplyCandidate)
      .reverse();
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
    const sender =
      typeof body.sender === "string" && body.sender.trim()
        ? body.sender.replace(/[\r\n]+/g, " ").trim()
        : undefined;
    const subject =
      typeof body.subject === "string" && body.subject.trim()
        ? body.subject.replace(/[\r\n]+/g, " ").trim()
        : undefined;

    if (!message.trim()) {
      return Response.json({ error: "Message content is required" }, { status: 400 });
    }

    const root = careerOpsRoot();
    const repliesPath = getRepliesPath(root);
    const apps = readApplications();

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-reply-"));
    const tempEmailFile = path.join(tempDir, "reply.txt");
    let cliResult;
    try {
      const payloadText = `Subject: ${subject ?? ""}\nFrom: ${sender ?? ""}\n\n${message}`;
      fs.writeFileSync(tempEmailFile, payloadText, "utf8");
      cliResult = await runCoreCli("paste-reply", ["--file", tempEmailFile], {
        env: { CAREER_OPS_REPLY_CANDIDATES: repliesPath },
      });
    } finally {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (cleanupErr) {
        console.warn("Failed to remove temporary reply directory:", cleanupErr);
      }
    }

    if (cliResult.timedOut) {
      return Response.json({ error: "Timed out saving reply candidate" }, { status: 504 });
    }
    if (cliResult.code !== 0) {
      if (
        cliResult.stderr.includes("Could not parse existing candidates file") ||
        cliResult.stderr.includes("not a JSON array")
      ) {
        return Response.json({ error: "Failed to parse data/reply-candidates.json" }, { status: 500 });
      }
      console.error("paste-reply CLI failed:", cliResult.stderr || `exit ${cliResult.code}`);
      return Response.json({ error: "Failed to save reply candidate" }, { status: 500 });
    }

    const idMatch = /^\s*message_id:\s*(\S+)/m.exec(cliResult.stdout);
    const id = idMatch ? idMatch[1] : `pasted-${randomUUID()}`;
    const newCandidate = toReplyCandidateDto(
      {
        message_id: id,
        from: sender,
        subject,
        body_snippet: message.trim(),
        signal: null,
      },
      apps,
    ) as ReplyCandidate;

    return Response.json({ success: true, candidate: newCandidate });
  } catch (err) {
    console.error("Failed to process reply candidate:", err);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
