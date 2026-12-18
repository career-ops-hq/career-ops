// The DETERMINISTIC counterpart to /api/run. Where /api/run drives an LLM CLI,
// this route spawns the plain-Node pipeline scripts (build-features / rescore /
// shortlist / archive-posting / comp-report / verify-ats) as ordinary child
// processes — zero tokens, no CLI sandbox, no user-supplied arguments. The op is
// chosen from a fixed allowlist that maps to a fixed script + fixed args, so
// nothing the client sends is ever interpolated into a command line. It streams
// the SAME newline-delimited event shape the job store already parses
// (status/text/done/error), so the worker pills render these runs unchanged.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { readJsonObject } from "@/lib/json-body";
import { resolvePipelineOp } from "@/lib/core/pipeline-op.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 800;

const KILL_MS = 600_000;

type Step = { script: string; args: string[]; label: string };

// Each op resolves to an ORDERED list of plain-node steps. `script` is a bare
// name → rootScript() assembles the .mjs path (kept off a direct spawn arg so the
// bundler does not trace it as an import). Args are literals only.
function stepsForOp(op: string): Step[] | null {
  switch (op) {
    case "refresh":
      return [
        { script: "build-features", args: [], label: "Building features…" },
        { script: "rescore", args: ["--summary"], label: "Rescoring…" },
        { script: "shortlist", args: ["--summary"], label: "Building shortlist…" },
      ];
    case "archive":
      return [{ script: "archive-posting", args: ["--pipeline"], label: "Archiving pending postings…" }];
    case "comp-report":
      return [{ script: "comp-report", args: [], label: "Analyzing compensation market…" }];
    case "cv-ats": {
      // Deterministic ATS structural scan of the MOST RECENT generated CV HTML.
      // The target is resolved server-side (never from the client), so no user
      // input reaches the command line.
      const html = newestGeneratedCv();
      if (!html) return null;
      return [{ script: "verify-ats", args: [html], label: "Scanning CV for ATS-friendliness…" }];
    }
    default:
      return null;
  }
}

/** Absolute path to the newest output/cv-*.html, or null when none exists. */
function newestGeneratedCv(): string | null {
  const dir = path.join(careerOpsRoot(), "output");
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^cv-.*\.html$/i.test(f))
      .map((f) => {
        const full = path.join(dir, f);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    return files[0]?.full ?? null;
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject<{ op?: string; kind?: string }>(req);
  if (!body) return json({ error: "bad json" }, 400);
  const op = resolvePipelineOp(body);
  const steps = stepsForOp(op);
  if (!steps) {
    if (op === "cv-ats") {
      return json({ error: "No generated CV found in output/ yet — generate a tailored CV first, then run the ATS scan." }, 400);
    }
    return json({ error: `Unknown pipeline op: ${op || "(none)"}` }, 400);
  }

  // Fail clearly if the checkout is data-only (no scripts) — same contract as
  // /api/run's needsScript guard.
  for (const s of steps) {
    if (!fs.existsSync(rootScript(s.script))) {
      return json(
        { error: `This needs a complete career-ops checkout (${s.script}.mjs). CAREER_OPS_ROOT has data only — point it at a full checkout.` },
        400,
      );
    }
  }

  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (obj: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(JSON.stringify(obj) + "\n"));
        } catch {
          closed = true;
        }
      };
      const close = () => {
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      };

      // Run steps sequentially; any non-zero exit stops the chain and reports.
      const runStep = (i: number) => {
        if (closed) return;
        if (i >= steps.length) {
          send({ type: "done" });
          return close();
        }
        const step = steps[i];
        send({ type: "status", label: step.label });
        const child = spawn(process.execPath, [rootScript(step.script), ...step.args], {
          cwd: resolveCodeRoot(process.cwd(), process.env),
          windowsHide: true,
          env: process.env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        const killer = setTimeout(() => {
          try {
            child.kill("SIGTERM");
          } catch {
            /* ignore */
          }
        }, KILL_MS);
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => send({ type: "text", text: chunk }));
        // stderr is surfaced as text, not auto-fatal: these scripts print progress
        // and advisory notes there; the exit code is the authoritative verdict.
        child.stderr.on("data", (chunk: string) => send({ type: "text", text: chunk }));
        child.on("error", (e) => {
          clearTimeout(killer);
          send({ type: "error", msg: `Could not start ${step.script}: ${e.message}` });
          close();
        });
        child.on("close", (code) => {
          clearTimeout(killer);
          if (closed) return;
          if (code === 0) {
            runStep(i + 1);
          } else {
            send({ type: "error", msg: `${step.script} exited with code ${code ?? "(signal)"} — see the log above.` });
            close();
          }
        });
      };
      runStep(0);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

function json(obj: unknown, status: number) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}
