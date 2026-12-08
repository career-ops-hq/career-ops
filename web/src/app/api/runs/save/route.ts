import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { readJsonObject } from "@/lib/json-body";
import { EVALUATION_GATE_REASONS } from "@/lib/evaluation-gate.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = {
  id?: string;
  title?: string;
  subtitle?: string;
  page?: string;
  input?: string;
  status?: "done" | "gated";
  gate?: { reason: string; message: string; confirmationRequired: boolean };
  result?: { score: number | null; summary: string };
  steps?: { kind: string; label: string }[];
  output?: string;
};

// The client sends at most the last 8,000 characters of a run's output; the
// caps only bound what an arbitrary local request can make this route hold
// and write.
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_OUTPUT_CHARS = 100_000;

// The log is read back by the CLI assistant, so a field meant for one line
// stays on one line: a newline in it would start a heading of its own.
const oneLine = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v)).replace(/[\r\n\u2028\u2029]+/g, " ").trim();

// Keep the end of an oversized output: that is where the verdict is.
function boundedOutput(v: unknown): string {
  const text = typeof v === "string" ? v : "";
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `[earlier output truncated]\n${text.slice(-MAX_OUTPUT_CHARS)}`;
}

// Persist a finished worker's log as markdown under a web-managed dir so the CLI
// assistant can read past runs ("what did we find on that Anthropic role?").
export async function POST(req: Request) {
  const b = await readJsonObject<Body>(req, { maxBytes: MAX_BODY_BYTES });
  if (!b) return NextResponse.json({ error: "bad json" }, { status: 400 });
  const safeId = String(b.id ?? "").replace(/[^a-z0-9_-]/gi, "");
  if (!safeId) return NextResponse.json({ error: "id required" }, { status: 400 });
  if (b.status !== undefined && b.status !== "done" && b.status !== "gated") return NextResponse.json({ error: "invalid status" }, { status: 400 });
  const gate = b.status === "gated" ? b.gate : undefined;
  if (b.status === "gated" && (!gate || !EVALUATION_GATE_REASONS.some(reason => reason === gate.reason)
    || typeof gate.message !== "string" || !gate.message.trim() || gate.message.trim().length > 1200
    || typeof gate.confirmationRequired !== "boolean" || b.result?.score != null)) {
    return NextResponse.json({ error: "invalid evaluation stop" }, { status: 400 });
  }

  const dir = path.join(careerOpsRoot(), ".career-ops-web", "runs");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    return NextResponse.json({ error: "mkdir failed" }, { status: 500 });
  }
  // A step that is not an object has no kind or label to write: skip it.
  const steps = (Array.isArray(b.steps) ? b.steps : [])
    .filter((s): s is { kind: string; label: string } => s !== null && typeof s === "object" && !Array.isArray(s))
    .map((s) => `- ${s.kind === "tool" ? "🔧 " : ""}${oneLine(s.label)}`)
    .join("\n");
  const verdict = b.result?.score != null ? `${oneLine(b.result.score)}/5 — ${oneLine(b.result.summary)}` : "—";
  const md = `# Web run · ${oneLine(b.title) || safeId}

- id: ${safeId}
- page: ${oneLine(b.page) || "-"}
- input: ${oneLine(b.input) || "-"}
${b.status ? `- status: ${b.status}\n` : ""}- verdict: ${verdict}
${gate ? `
## Evaluation stop
- reason: ${gate.reason}
- confirmation required: ${gate.confirmationRequired ? "yes" : "no"}

${gate.message.trim()}
` : ""}

## Steps
${steps}

## Output
${boundedOutput(b.output)}
`;
  try {
    fs.writeFileSync(path.join(dir, `${safeId}.md`), md);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "write failed" }, { status: 500 });
  }
}
