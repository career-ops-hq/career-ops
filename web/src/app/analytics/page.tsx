import { careerOpsRoot, readApplications, readApplicationStatusLog, readStatusLog, type Application } from "@/lib/career-ops";
import { PipelineSankey } from "@/components/analytics/pipeline-sankey";
import Link from "next/link";
import { readCompRows, readProfileComp } from "@/lib/comp-server";
import { compAnalytics, formatMoney, formatPayRange } from "@/lib/comp.mjs";
import { PaySourceBadge } from "@/components/pay-range";
import { canonStatus } from "@/lib/format";
import { cumulativeProgressWithHistory } from "@/lib/funnel-tiles.mjs";
import { analyticsApplications } from "@/lib/analytics-data";
import { computeProgressMetrics, computeStatsMetrics, generateInsights, resolveAnalyticsView } from "@/lib/analytics-metrics.mjs";
import { readProfileArchetypes } from "@/lib/profile-archetypes.mjs";
import { AnalyticsShell, ProgressPanel, StatsPanel } from "@/components/analytics-view";
import { FunnelRates } from "@/components/analytics/funnel-rates";
import { SearchInsights } from "@/components/analytics/search-insights";

export const dynamic = "force-dynamic";

export default async function Analytics({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  // Not pipelineSummary: besides the tracker it parses all of
  // data/scan-history.tsv (append-only, one row per posting ever seen) to date
  // the inbox, and no analytics view reads the inbox.
  const applications = readApplications();
  // One URL contract for all three views. Each view owns its reads, as on main:
  // an incomplete Progress core install must not take Insights/Search stats down.
  const view = resolveAnalyticsView(params.view);
  return (
    <AnalyticsShell total={applications.length} view={view}>
      {view === "insights" ? <SearchInsights /> : view === "search-stats" ? <SearchStatsView applications={applications} /> : <ProgressView applications={applications} />}
    </AnalyticsShell>
  );
}

async function ProgressView({ applications }: { applications: Application[] }) {
  const achievements = await cumulativeProgressWithHistory(
    applications.map((app) => ({ n: app.n, status: canonStatus(app.status) })),
    readApplicationStatusLog(),
  );
  const profile = readProfileComp();
  const { rows: compRows, failed: compFailed } = await readCompRows();
  const comp = compAnalytics(compRows, profile);
  return (
    <>
      <ProgressPanel metrics={computeProgressMetrics(applications, achievements)} />
      <PipelineSankey applications={applications} statusLog={readStatusLog()} />
      <FunnelRates />
      <div className="mx-auto max-w-5xl px-6">
        <CompensationSection comp={comp} profile={profile} failed={compFailed} />
      </div>
    </>
  );
}

function SearchStatsView({ applications }: { applications: Application[] }) {
  // Grouped by the archetypes in the user's modes/_profile.md. An unreadable
  // profile throws here rather than showing every role as ungrouped.
  const stats = computeStatsMetrics(analyticsApplications(applications), readProfileArchetypes(careerOpsRoot()));
  return <StatsPanel metrics={stats} insights={generateInsights(stats)} />;
}

const SOURCE_ROWS: { key: "all" | "posted"; label: string; badge?: string }[] = [
  { key: "all", label: "All posted ranges" },
  { key: "posted", label: "Posted", badge: "jd_stated" },
];

function CompensationSection({
  comp,
  profile,
  failed,
}: {
  comp: ReturnType<typeof compAnalytics>;
  profile: ReturnType<typeof readProfileComp>;
  failed: boolean;
}) {
  const money = (n: number | null) => formatMoney(n, comp.currency);
  const maxBucket = Math.max(1, ...comp.buckets.map((b) => b.n));
  const floorSrc = profile.floorFrom === "minimum" ? "profile minimum" : "low end of target range";
  const target =
    profile.targetMin != null
      ? formatPayRange({ min: profile.targetMin, max: profile.targetMax ?? profile.targetMin, currency: comp.currency })
      : "—";
  return (
    <section id="compensation" className="mt-10 scroll-mt-8">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">Compensation</h2>
        <Link href="/salary" className="text-xs text-faint transition-colors hover:text-brand-text">
          Ranges by role, company and location →
        </Link>
      </div>
      {profile.error && <p className="mt-2 text-xs text-muted">config/profile.yml could not be read, so no floor or target applies: {profile.error}</p>}
      <p className="mt-2 text-xs text-faint">
        Annualized pay midpoints for {comp.withPay} of {comp.scored} scored roles ({comp.currency}; hourly x 2080 h).
        {" "}Only pay ranges stated in the posting are used; pay is never estimated.
        {comp.noPay > 0 && ` ${comp.noPay} not posted, left out of every pay figure.`}
        {comp.notCompared > 0 && ` ${comp.notCompared} posted without a currency or period, so not compared.`}
        {comp.otherCurrency > 0 && ` ${comp.otherCurrency} in a currency that could not be converted are left out.`}
        {comp.floor != null && ` Floor ${money(comp.floor)} from the ${floorSrc} in config/profile.yml.`}
      </p>

      {failed ? (
        <p className="mt-4 text-sm text-muted">Pay could not be read from the tracker. Reload to try again.</p>
      ) : comp.withPay === 0 ? (
        <p className="mt-4 text-sm text-muted">No structured pay yet. Scored reports fill it in as the tracker syncs.</p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat value={money(comp.bySource.all.median)} label="median midpoint" />
            <Stat value={target} label="target range (profile)" />
            <Stat value={comp.floor != null ? comp.clearsFloor : "—"} label={comp.floor != null ? `can reach the ${money(comp.floor)} floor` : "no floor in profile"} />
            <Stat value={comp.floor != null ? comp.belowFloor : "—"} label={comp.floor != null ? `top of range below ${money(comp.floor)}` : "no floor in profile"} />
          </div>
          {profile.targetMin != null && (
            <p className="mt-2 text-xs text-faint">
              {comp.meetsTarget} of {comp.withPay} have a midpoint at or above the target low end ({money(profile.targetMin)}).
            </p>
          )}

          <h3 className="mt-6 text-xs font-medium text-muted">Midpoint distribution</h3>
          <div className="mt-3 space-y-2.5">
            {comp.buckets.map((b) => (
              <Bar
                key={b.lo}
                label={`${money(b.lo)}-${money(b.hi)}`}
                value={b.n}
                pct={(b.n / maxBucket) * 100}
                total={comp.withPay}
                tone={comp.floor != null && b.lo >= comp.floor ? "positive" : "neutral"}
              />
            ))}
          </div>

          <h3 className="mt-6 text-xs font-medium text-muted">Quartiles by source (midpoints)</h3>
          <div className="mt-3 overflow-x-auto rounded-2xl border border-border">
            <table className="w-full min-w-[28rem] text-sm">
              <thead className="bg-surface/60 text-left text-xs uppercase tracking-wide text-faint">
                <tr>
                  <th className="px-4 py-2 font-medium">source</th>
                  <th className="px-4 py-2 text-right font-medium">roles</th>
                  <th className="px-4 py-2 text-right font-medium">q1</th>
                  <th className="px-4 py-2 text-right font-medium">median</th>
                  <th className="px-4 py-2 text-right font-medium">q3</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {SOURCE_ROWS.map((r) => {
                  const st = comp.bySource[r.key];
                  return (
                    <tr key={r.key}>
                      <td className="px-4 py-2 text-muted">
                        <span className="inline-flex items-center gap-1.5">
                          {r.label}
                          {r.badge && <PaySourceBadge source={r.badge} />}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums">{st.n}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{money(st.q1)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{money(st.median)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{money(st.q3)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {comp.floor != null && (
            <>
              <h3 className="mt-6 text-xs font-medium text-muted">
                Fit yes, pay no: score ≥ {comp.fitThreshold}, top of range below {money(comp.floor)}
              </h3>
              {comp.fitYesPayNo.length === 0 ? (
                <p className="mt-3 text-sm text-muted">No comparable posted ranges at or above the fit bar fall below the floor.</p>
              ) : (
                <ul className="mt-3 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface/40">
                  {comp.fitYesPayNo.map((r) => (
                    <li key={r.id}>
                      <Link
                        href={`/pipeline/${r.id}`}
                        className="flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-surface-hover"
                      >
                        <span className="w-10 shrink-0 tabular-nums text-faint">{r.score.toFixed(1)}</span>
                        <span className="min-w-0 flex-1 truncate">
                          <span className="font-medium">{r.company}</span>
                          <span className="text-muted"> · {r.role}</span>
                        </span>
                        <span className="shrink-0 tabular-nums text-muted">{formatPayRange(r.range)}</span>
                        <PaySourceBadge source={r.range.source} />
                        <span className="hidden w-20 shrink-0 text-right text-xs tabular-nums text-red-700 dark:text-red-400 sm:block">
                          -{money(r.gap)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

function Stat({ value, label, hint }: { value: number | string; label: string; hint?: string }) {
  return (
    <div className="rounded-2xl border border-border bg-surface/50 p-4">
      <div className="text-3xl font-semibold tabular-nums">{value}</div>
      <div className="mt-1 text-xs text-faint">{label}</div>
      {hint && (
        <Link href="/" className="mt-2 block text-xs text-muted transition-colors hover:text-brand-text">
          {hint}
        </Link>
      )}
    </div>
  );
}

function Bar({
  label,
  value,
  pct,
  total,
  tone = "neutral",
}: {
  label: string;
  value: number;
  pct: number;
  total?: number;
  tone?: "neutral" | "positive";
}) {
  const share = total && total > 0 ? Math.round((value / total) * 100) : null;
  const fill =
    tone === "positive"
      ? "bg-gradient-to-r from-emerald-500/60 to-emerald-500/30"
      : "bg-gradient-to-r from-foreground/25 to-foreground/10";
  return (
    <div className="flex items-center gap-3">
      <div className="w-32 shrink-0 truncate text-sm text-muted">{label}</div>
      <div className="relative h-7 flex-1 overflow-hidden rounded-md bg-surface">
        <div
          className={`h-full rounded-md ${fill}`}
          style={{ width: `${Math.max(pct, value > 0 ? 4 : 0)}%` }}
        />
      </div>
      <div className="w-20 shrink-0 text-right text-sm tabular-nums">
        {value}
        {share !== null && <span className="ml-1 text-xs text-faint">{share}%</span>}
      </div>
    </div>
  );
}
