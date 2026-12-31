"use client";

import Link from "next/link";
import { cn } from "@/lib/cn";
import { useT } from "@/components/i18n-provider";
import type { T } from "@/lib/i18n";

export type HealthFact = { key: string; tone: "ok" | "warn" | "bad" | "idle"; text: string; href: string; at?: string };

const DOT: Record<HealthFact["tone"], string> = {
  ok: "bg-emerald-600 dark:bg-emerald-400",
  warn: "bg-amber-500",
  bad: "bg-red-600 dark:bg-red-400",
  idle: "border border-faint bg-transparent",
};

function toneWord(t: T, tone: HealthFact["tone"]) {
  return { ok: t("OK"), warn: t("Check"), bad: t("Problem"), idle: t("No data") }[tone];
}

/** Scan, portal and scoring state in one line. Each fact links to where it is fixed. */
export function PipelineHealthLine({ facts, className }: { facts: HealthFact[]; className?: string }) {
  const t = useT();
  if (facts.length === 0) return null;
  return (
    <ul aria-label={t("Pipeline health")} className={cn("flex flex-col gap-x-5 gap-y-1 text-[13px] leading-5 sm:flex-row sm:flex-wrap", className)}>
      {facts.map((fact) => (
        <li key={fact.key} className="flex min-w-0">
          <Link
            href={fact.href}
            className="group inline-flex min-w-0 items-baseline gap-2 py-1 text-muted transition-colors hover:text-foreground max-sm:min-h-[44px] max-sm:items-center"
          >
            <span aria-hidden="true" className={cn("size-2 shrink-0 translate-y-[-1px] rounded-full", DOT[fact.tone])} />
            <span className="sr-only">{toneWord(t, fact.tone)}:</span>
            <span className={cn("min-w-0 underline-offset-4 group-hover:underline", fact.tone === "bad" && "font-medium text-foreground")}>
              {fact.at ? <time dateTime={fact.at} title={fact.at}>{fact.text}</time> : fact.text}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
