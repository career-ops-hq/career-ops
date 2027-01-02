"use client";

import { Leaf, Coins, Sparkles } from "lucide-react";
import { useT } from "@/components/i18n-provider";
import type { CostClass } from "@/lib/explore-cost";
import type { T } from "@/lib/i18n";

function costCopy(t: T, kind: CostClass): { label: string; tip: string } {
  switch (kind) {
    case "free-network":
      return {
        label: t("Free"),
        tip: t("Scans the public ATS network over HTTP. No AI, no tokens, nothing sent — and it writes nothing until you choose to add a role."),
      };
    case "free":
      return {
        label: t("Free"),
        tip: t("No tokens. Reads or writes local files only."),
      };
    case "spend":
      return {
        label: t("Uses tokens"),
        tip: t("Runs a real A–F evaluation on your own AI. This is the only thing that spends tokens — and only when you pick a role."),
      };
    case "free-gemini":
      return {
        label: t("Free · Gemini"),
        tip: t("Evaluate with Google's free Gemini tier — no token cost."),
      };
  }
}

// One primitive, four variants — the app's cost color-semantics (career-ops-ux
// lock, for DESIGN_SYSTEM.md): GREEN = free/positive (celebrate); NEUTRAL/muted
// (+ coin icon) = spend ("Uses tokens") — it INFORMS, it must not alarm nor
// celebrate, and crucially it must NOT be brand-orange: orange is reserved for
// the primary action (e.g. "Run your first FREE scan"), so an orange spend badge
// would collide ("go/free" vs "costs") and shout louder than the action itself.
// Muted spend AA-verified in both themes. Styles live in globals.css (.co-cost).

export function CostBadge({ kind, size = "sm", className = "" }: { kind: CostClass; size?: "xs" | "sm"; className?: string }) {
  const tone = kind === "spend" ? "spend" : "free";
  const Icon = kind === "spend" ? Coins : kind === "free-gemini" ? Sparkles : Leaf;
  const t = useT();
  const meta = costCopy(t, kind);
  return (
    <span className={`co-cost ${className}`} data-tone={tone} data-size={size} title={meta.tip}>
      <Icon aria-hidden />
      {meta.label}
    </span>
  );
}
