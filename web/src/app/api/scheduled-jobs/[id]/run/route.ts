import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { getScheduledJob } from "@/lib/scheduled-jobs";
import { isSafeScheduledId } from "@/lib/scheduled-jobs-store.mjs";
import { stderrCause } from "@/lib/scheduled-scan-error.mjs";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { careerOpsRoot } from "@/lib/career-ops";
import { runNowPlan } from "@/lib/scheduled-pipeline.mjs";
import { MAX_ATTEMPTS, scanTimeoutMs } from "@/lib/scheduled-scan-timeout.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RUNNER_OVERHEAD_MS = 60_000;
const KILL_GRACE_MS = 5_000;
const MAX_OUTPUT = 512 * 1024;

type RouteContext = { params: Promise<{ id: string }> };

function runJob(runner: string, id: string, attemptTimeoutMs: number, { timeoutMs, runnerArgs }: { timeoutMs: number; runnerArgs: string[] }, pipeline: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    let giveUpTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: { code: number | null; stdout: string; stderr: string; timedOut: boolean }) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (giveUpTimer) clearTimeout(giveUpTimer);
      resolve(result);
    };

    let child;
    try {
      child = spawn(process.execPath, [runner, "--job", id, "--scan-timeout-minutes", String(attemptTimeoutMs / 60_000), ...runnerArgs], {
        cwd: resolveCodeRoot(process.cwd(), process.env),
        env: { ...process.env, CAREER_OPS_MANUAL_PIPELINE: pipeline },
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      finish({ code: 1, stdout, stderr: error instanceof Error ? error.message : "Could not start scheduled scan.", timedOut });
      return;
    }

    const append = (current: string, chunk: Buffer) => (current + chunk.toString()).slice(-MAX_OUTPUT);
    child.stdout.on("data", (chunk: Buffer) => { stdout = append(stdout, chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk); });

    const stopWaiting = (code: number | null) => {
      child.stdout.destroy?.();
      child.stderr.destroy?.();
      finish({ code, stdout, stderr, timedOut });
    };
    const signalRunner = (signal: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch { /* the runner may already have exited */ }
    };

    timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      signalRunner("SIGTERM");
      killTimer = setTimeout(() => {
        if (settled) return;
        signalRunner("SIGKILL");
      }, KILL_GRACE_MS);
      // A descendant outside the group can still hold a pipe open.
      giveUpTimer = setTimeout(() => stopWaiting(null), KILL_GRACE_MS + 1_000);
    }, timeoutMs);

    child.once("exit", (code) => {
      if (settled || timedOut) return;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      // Allow buffered output to drain without waiting on inherited pipes.
      giveUpTimer = setTimeout(() => stopWaiting(code), 1_000);
    });
    child.once("error", (error) => {
      finish({ code: 1, stdout, stderr: error.message, timedOut });
    });
    child.once("close", (code) => {
      finish({ code, stdout, stderr, timedOut });
    });
  });
}

export async function POST(_req: Request, { params }: RouteContext) {
  const { id } = await params;
  if (!isSafeScheduledId(id)) return NextResponse.json({ error: "Invalid scheduled job identifier." }, { status: 400 });
  let job;
  try {
    job = getScheduledJob(id);
    if (!job || job.status === "deleted") return NextResponse.json({ error: "Scheduled job not found" }, { status: 404 });
  } catch {
    return NextResponse.json({ error: "Could not read scheduled jobs." }, { status: 500 });
  }

  const runner = path.join(resolveCodeRoot(process.cwd(), process.env), "web", "scripts", "scheduled-jobs-runner.mjs");
  if (!fs.existsSync(runner)) {
    return NextResponse.json({ error: "Scheduled job runner is not installed." }, { status: 404 });
  }

  // Fixed now: each attempt's limit, and a budget that covers every attempt.
  const attemptTimeoutMs = scanTimeoutMs(job, process.env);
  const scanBudgetMs = attemptTimeoutMs * MAX_ATTEMPTS + RUNNER_OVERHEAD_MS;
  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  // Plus the scan lock wait and the follow-up steps, when there are any.
  const plan = runNowPlan(scanBudgetMs, job, codeRoot, careerOpsRoot());
  const result = await runJob(runner, id, attemptTimeoutMs, plan, JSON.stringify(job.pipeline ?? null));
  if (result.timedOut) {
    return NextResponse.json({ error: "Scheduled scan timed out." }, { status: 504 });
  }
  if (result.code !== 0) {
    // The runner's own error is its last stderr line; anything Node printed
    // before it (warnings) is not the cause.
    const message = stderrCause(result.stderr) || "Scan failed.";
    const status = /lock timeout|pipeline changed/i.test(message) ? 409 : 500;
    return NextResponse.json({ error: message }, { status });
  }

  try {
    const summary = JSON.parse(result.stdout.trim()) as { status?: unknown; rolesFound?: unknown };
    const rolesFound = Number.isFinite(Number(summary.rolesFound)) ? Number(summary.rolesFound) : 0;
    return NextResponse.json({ success: summary.status === "success", rolesFound, summary });
  } catch {
    return NextResponse.json({ error: "Scheduled scan returned an invalid result." }, { status: 500 });
  }
}
