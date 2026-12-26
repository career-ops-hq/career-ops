"use client";

import { useCallback, useMemo, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { CompRow } from "@/lib/comp-server";
import type { profileComp } from "@/lib/comp.mjs";
import {
  SALARY_GROUPS,
  SOURCE_FILTERS,
  formatMoney,
  sourceFilterKey,
  formatPayRange,
  formatPosted,
  salaryView,
} from "@/lib/comp.mjs";
import { PaySourceBadge } from "@/components/pay-range";
import { cn } from "@/lib/cn";

type SourceKey = keyof typeof SOURCE_FILTERS;
const SOURCE_KEYS = (Object.keys(SOURCE_FILTERS) as SourceKey[]).filter((k) => k !== "none");
const GROUP_LABEL: Record<string, string> = { role: "Role", company: "Company", location: "Location" };
const ROW_LIMIT = 100;

const selectCls =
  "rounded-md border border-border bg-surface/60 px-2 py-1 text-xs text-foreground outline-none focus:border-brand/50";

export function SalaryView({ rows, profile }: { rows: CompRow[]; profile: ReturnType<typeof profileComp> }) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  // The URL is the single source of truth, like /pipeline.
  const group = SALARY_GROUPS.includes(params.get("group") ?? "") ? (params.get("group") as string) : "role";
  const srcKey = sourceFilterKey(params.get("src")) as SourceKey | null;
  const src: SourceKey | null = srcKey && (SOURCE_KEYS as string[]).includes(srcKey) ? srcKey : null;
  const status = params.get("status") ?? "";
  const q = params.get("q") ?? "";
  const loc = params.get("loc") ?? "";

  const setParams = useCallback(
    (updates: Record<string, string | number | null>) => {
      const sp = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(updates)) {
        if (v == null || v === "") sp.delete(k);
        else sp.set(k, String(v));
      }
      const qs = sp.toString();
      router.replace(`${pathname}${qs ? `?${qs}` : ""}`, { scroll: false });
    },
    [params, router, pathname],
  );

  const qInput = useRef<HTMLInputElement>(null);
  const locInput = useRef<HTMLInputElement>(null);
  const statuses = useMemo(
    () => [...new Set(rows.map((r) => r.status).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [rows],
  );

  const view = useMemo(
    () =>
      salaryView(rows, profile, {
        groupBy: group,
        source: src ? [...SOURCE_FILTERS[src]] : null,
        status: status || null,
        q,
        location: loc,
      }),
    [rows, profile, group, src, status, q, loc],
  );

  const money = (n: number | null | undefined) => formatMoney(n ?? null, view.currency);
  const lo = view.scaleMin ?? 0;
  const hi = Math.max(view.scaleMax ?? 0, view.targetMax ?? 0, lo + 1);
  const scaleLo = Math.min(lo, view.floor ?? lo);
  const pct = (n: number) => ((n - scaleLo) / (hi - scaleLo)) * 100;
  const target =
    view.targetMin != null
      ? formatPayRange({ min: view.targetMin, max: view.targetMax ?? view.targetMin, currency: view.currency })
      : "—";
  const hasFilters = Boolean(src || status || q || loc);

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8 max-sm:pb-24">
      <h1 className="font-display text-2xl tracking-tight text-landing">Salary</h1>
      <p className="mt-1 text-sm text-muted">
        Annual pay in {view.currency} for {view.counts.withPay} of {view.counts.total} tracked roles
        {view.counts.noPay > 0 && ` · ${view.counts.noPay} not posted`}
        {view.counts.notCompared > 0 && ` · ${view.counts.notCompared} posted without a period or currency, not compared`}
        {view.counts.otherCurrency > 0 && ` · ${view.counts.otherCurrency} in a currency that could not be converted`}.
        {" "}Only pay ranges stated in the posting are used. A role with no posted range shows as not posted and is left out of every pay figure; pay is never estimated. Hourly x 2080 h; OTE reduced to base where the posting states the split.
      </p>

      <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat value={view.shown} label={hasFilters ? "roles matching the filters" : "roles with pay"} />
        <Stat value={money(view.median)} label="median midpoint" />
        <Stat value={target} label="target range (profile)" />
        <Stat
          value={view.floor != null && view.shown ? `${Math.round(((view.reachFloor ?? 0) / view.shown) * 100)}%` : "—"}
          label={view.floor != null ? `can reach the ${money(view.floor)} floor` : "no floor in config/profile.yml"}
        />
      </div>

      {/* group-by tabs */}
      <div className="mt-6 flex flex-wrap gap-1 border-b border-border">
        {SALARY_GROUPS.map((g) => (
          <button
            key={g}
            onClick={() => setParams({ group: g === "role" ? null : g })}
            className={cn(
              "-mb-px inline-flex items-center border-b-2 px-3 py-2 text-xs font-medium transition-colors max-sm:min-h-[44px]",
              group === g ? "border-brand text-foreground" : "border-transparent text-muted hover:text-foreground",
            )}
          >
            By {GROUP_LABEL[g].toLowerCase()}
          </button>
        ))}
      </div>

      {/* filters */}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <input
          ref={qInput}
          defaultValue={q}
          onChange={(e) => setParams({ q: e.target.value })}
          placeholder="Company or role…"
          className="w-44 rounded-md border border-border bg-surface/60 px-2 py-1 text-xs outline-none placeholder:text-faint focus:border-brand/50"
        />
        <input
          ref={locInput}
          defaultValue={loc}
          onChange={(e) => setParams({ loc: e.target.value })}
          placeholder="Location…"
          className="w-36 rounded-md border border-border bg-surface/60 px-2 py-1 text-xs outline-none placeholder:text-faint focus:border-brand/50"
        />
        <label className="inline-flex items-center gap-1.5 text-faint">
          Source
          <select value={src ?? ""} onChange={(e) => setParams({ src: e.target.value || null })} className={selectCls}>
            <option value="">any</option>
            {SOURCE_KEYS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-flex items-center gap-1.5 text-faint">
          Status
          <select value={status} onChange={(e) => setParams({ status: e.target.value || null })} className={selectCls}>
            <option value="">any</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        {hasFilters && (
          <button
            type="button"
            onClick={() => {
              // Uncontrolled inputs: the URL change alone leaves their text.
              if (qInput.current) qInput.current.value = "";
              if (locInput.current) locInput.current.value = "";
              setParams({ src: null, status: null, q: null, loc: null });
            }}
            className="text-faint transition-colors hover:text-brand-text"
          >
            Clear filters
          </button>
        )}
        <Link href="/analytics#compensation" className="ml-auto text-faint transition-colors hover:text-brand-text">
          Compensation analytics →
        </Link>
      </div>

      {view.shown === 0 ? (
        <p className="mt-6 text-sm text-muted">
          {view.counts.withPay === 0
            ? "No structured pay yet. Scored reports fill it in as the tracker syncs."
            : "No roles match these filters."}
        </p>
      ) : (
        <>
          <h2 className="mt-6 text-xs font-semibold uppercase tracking-[0.2em] text-muted">
            Ranges by {GROUP_LABEL[group].toLowerCase()}
          </h2>
          <div className="mt-3 overflow-x-auto rounded-2xl border border-border">
            <table className="w-full min-w-[46rem] text-sm">
              <thead className="bg-surface/60 text-left text-xs uppercase tracking-wide text-faint">
                <tr>
                  <th className="px-4 py-2 font-medium">{GROUP_LABEL[group].toLowerCase()}</th>
                  <th className="px-4 py-2 text-right font-medium">roles</th>
                  <th className="px-4 py-2 font-medium">range (lowest min to highest max) vs target</th>
                  <th className="px-4 py-2 text-right font-medium">median</th>
                  <th className="px-4 py-2 text-right font-medium">vs target</th>
                  <th className="px-4 py-2 text-right font-medium">reach floor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {view.groups.map((g) => (
                  <tr key={g.key}>
                    <td className="max-w-[16rem] truncate px-4 py-2 text-muted" title={g.key}>
                      {g.key}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">{g.n}</td>
                    <td className="px-4 py-2">
                      <RangeBar
                        lo={pct(g.min)}
                        hi={pct(g.max)}
                        mid={g.median != null ? pct(g.median) : null}
                        targetLo={view.targetMin != null ? pct(view.targetMin) : null}
                        targetHi={view.targetMax != null ? pct(view.targetMax) : null}
                        title={`${money(g.min)}-${money(g.max)}`}
                      />
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">{money(g.median)}</td>
                    <td
                      className={cn(
                        "px-4 py-2 text-right tabular-nums",
                        g.gapToTarget == null ? "text-faint" : g.gapToTarget >= 0 ? "text-emerald-800 dark:text-emerald-400" : "text-red-700 dark:text-red-400",
                      )}
                    >
                      {g.gapToTarget == null ? "—" : `${g.gapToTarget >= 0 ? "+" : "-"}${money(Math.abs(g.gapToTarget))}`}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums text-muted">
                      {g.reachFloor == null ? "—" : `${g.reachFloor}/${g.n}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-faint">
            Bars run from {money(scaleLo)} to {money(hi)}. The shaded band is the profile target range; the tick is the median midpoint.
          </p>

          <h2 className="mt-8 text-xs font-semibold uppercase tracking-[0.2em] text-muted">
            Roles, highest midpoint first{view.rows.length > ROW_LIMIT ? ` (top ${ROW_LIMIT} of ${view.rows.length})` : ""}
          </h2>
          <ul className="mt-3 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface/40">
            {view.rows.slice(0, ROW_LIMIT).map((r) => (
              <li key={r.id}>
                <Link
                  href={`/pipeline/${r.id}`}
                  className="flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-surface-hover"
                >
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium">{r.company}</span>
                    <span className="text-muted"> · {r.role}</span>
                    {r.location && <span className="text-faint"> · {r.location}</span>}
                  </span>
                  <span
                    className="shrink-0 tabular-nums text-muted"
                    title={`Compared as ${formatPayRange(r.range)}/yr${r.range.cited ? ` · posting: ${r.range.cited}` : ""}`}
                  >
                    {r.posted ? formatPosted(r.posted) : formatPayRange(r.range)}
                  </span>
                  <PaySourceBadge source={r.range.source} />
                  <span className="hidden w-28 shrink-0 text-right text-xs text-faint sm:block" title={r.range.paySource ?? undefined}>
                    {r.range.flags.includes("wide_range") ? "wide range" : r.range.basis && r.range.basis !== "base" ? (r.range.basis === "ote" ? "OTE" : "total comp") : ""}
                  </span>
                  <span
                    className={cn(
                      "hidden w-20 shrink-0 text-right text-xs tabular-nums sm:block",
                      r.gapToTarget == null ? "text-faint" : r.gapToTarget >= 0 ? "text-emerald-800 dark:text-emerald-400" : "text-red-700 dark:text-red-400",
                    )}
                  >
                    {r.gapToTarget == null ? "" : `${r.gapToTarget >= 0 ? "+" : "-"}${money(Math.abs(r.gapToTarget))}`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Stat({ value, label }: { value: number | string; label: string }) {
  return (
    <div className="rounded-2xl border border-border bg-surface/50 p-4">
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      <div className="mt-1 text-xs text-faint">{label}</div>
    </div>
  );
}

function RangeBar({
  lo,
  hi,
  mid,
  targetLo,
  targetHi,
  title,
}: {
  lo: number;
  hi: number;
  mid: number | null;
  targetLo: number | null;
  targetHi: number | null;
  title: string;
}) {
  const clamp = (n: number) => Math.min(100, Math.max(0, n));
  return (
    <div className="relative h-4 w-full min-w-[12rem] rounded bg-surface" title={title}>
      {targetLo != null && (
        <div
          className="absolute inset-y-0 rounded bg-emerald-500/15"
          style={{ left: `${clamp(targetLo)}%`, width: `${Math.max(0.5, clamp(targetHi ?? targetLo) - clamp(targetLo))}%` }}
        />
      )}
      <div
        className="absolute inset-y-1 rounded bg-foreground/30"
        style={{ left: `${clamp(lo)}%`, width: `${Math.max(1, clamp(hi) - clamp(lo))}%` }}
      />
      {mid != null && <div className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: `${clamp(mid)}%` }} />}
    </div>
  );
}
