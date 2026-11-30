"use client";

import { useEffect, useState } from "react";
import { Gauge } from "lucide-react";
import { cn } from "@/lib/cn";

type PlanRow = { label: string; percent: number; resets: string | null };
type Usage = { window5h: { tokens: number }; window7d: { tokens: number }; plan?: { rows: PlanRow[] } | null };

// "Current session" -> "Session", "Current week (all models)" -> "Week",
// "Current week (Fable)" -> "Week · Fable".
function planLabel(label: string): string {
  const m = label.replace(/^Current\s+/i, "").match(/^(\w+)\s*(?:\((.*)\))?$/);
  if (!m) return label;
  const head = m[1][0].toUpperCase() + m[1].slice(1);
  return m[2] && !/^all models$/i.test(m[2]) ? `${head} · ${m[2]}` : head;
}

// Soft total-activity budgets, including Claude cache reads. Persisted
// `career-ops:usage-budget` values remain authoritative, so users who calibrated
// this brake signal to their plan keep their own ceilings.
const DEFAULT_BUDGET = { w5: 140_000_000, w7: 1_000_000_000 };

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return `${n}`;
}
function tone(pct: number): string {
  if (pct >= 85) return "bg-red-400";
  if (pct >= 60) return "bg-amber-400";
  return "bg-emerald-400";
}

// One poll for every mounted meter (the sidebar and the mobile drawer both
// render one), paused while the tab is hidden and refreshed when it returns.
const POLL_MS = 60_000;
const listeners = new Set<(u: Usage) => void>();
let last: Usage | null = null;
let lastAt = 0;
let inFlight = false;
let timer: ReturnType<typeof setInterval> | null = null;

function loadUsage() {
  if (inFlight) return;
  inFlight = true;
  fetch("/api/usage")
    .then((r) => r.json())
    .then((d: Usage) => {
      last = d;
      lastAt = Date.now();
      listeners.forEach((l) => l(d));
    })
    .catch(() => {})
    .finally(() => {
      inFlight = false;
    });
}

function onVisibility() {
  if (document.visibilityState === "visible" && Date.now() - lastAt >= POLL_MS) loadUsage();
}

function subscribeUsage(listener: (u: Usage) => void): () => void {
  listeners.add(listener);
  if (last) listener(last);
  if (listeners.size === 1) {
    if (Date.now() - lastAt >= POLL_MS) loadUsage();
    timer = setInterval(() => {
      if (document.visibilityState === "visible") loadUsage();
    }, POLL_MS);
    document.addEventListener("visibilitychange", onVisibility);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      if (timer) clearInterval(timer);
      timer = null;
      document.removeEventListener("visibilitychange", onVisibility);
    }
  };
}

export function UsageMeter() {
  const [data, setData] = useState<Usage | null>(null);
  const [cli, setCli] = useState<string | null>(null);
  const [budget, setBudget] = useState(DEFAULT_BUDGET);

  useEffect(() => {
    try {
      const cfg = localStorage.getItem("career-ops:config");
      setCli(cfg ? JSON.parse(cfg).cliId || null : null);
      const b = localStorage.getItem("career-ops:usage-budget");
      if (b) setBudget({ ...DEFAULT_BUDGET, ...JSON.parse(b) });
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => subscribeUsage(setData), []);

  // The usage source is Claude's local logs; only meaningful when Claude is the CLI.
  if (cli && cli !== "claude") return null;
  if (!data) return null;

  // Real plan limits when the Claude CLI answered; otherwise the token estimate.
  const planRows = data.plan?.rows ?? [];
  const tokens5h = data.window5h?.tokens ?? 0;
  const tokens7d = data.window7d?.tokens ?? 0;
  // A zero estimate still paints a 2% bar. Hide it until a plan or any tokens exist.
  if (planRows.length === 0 && tokens5h === 0 && tokens7d === 0) return null;
  const rows = planRows.length
    ? planRows.map((r) => ({
        label: planLabel(r.label),
        pct: Math.min(100, Math.round(r.percent)),
        text: `${Math.round(r.percent)}%`,
        title: `${r.percent}% of your plan limit used${r.resets ? `, resets ${r.resets}` : ""}`,
      }))
    : [
        { label: "5h", tokens: data.window5h?.tokens ?? 0, budget: budget.w5 },
        { label: "7d", tokens: data.window7d?.tokens ?? 0, budget: budget.w7 },
      ].map((r) => {
        const pct = Math.min(100, Math.round((r.tokens / r.budget) * 100));
        return {
          label: r.label,
          pct,
          text: `${fmt(r.tokens)} · ${pct}%`,
          title: `${r.tokens.toLocaleString()} tokens in the last ${r.label} (estimate; plan limits are unavailable)`,
        };
      });

  return (
    <div className="border-t border-border pt-3">
      <div className="mb-1.5 flex items-center gap-1.5 px-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-faint">
        <Gauge className="size-3" /> Usage
      </div>
      <div className="space-y-2 px-1">
        {rows.map((r) => (
          <div key={r.label} title={r.title}>
            <div className="flex items-center justify-between text-[10px] text-faint">
              <span>{r.label}</span>
              <span className="tabular-nums">{r.text}</span>
            </div>
            <div className="mt-0.5 h-1 w-full overflow-hidden rounded-full bg-surface-hover">
              <div
                className={cn("h-full rounded-full transition-[width,background-color] duration-200 ease-out", tone(r.pct))}
                style={{ width: `${Math.max(r.pct, 2)}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
