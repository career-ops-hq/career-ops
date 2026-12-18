import type { CompFields } from "@/lib/comp-server";
import { Badge } from "@/components/ui/badge";
import { HOURS_PER_YEAR, SOURCE_BADGES, formatMoney, formatPayRange, formatPosted, payRange, postedPay } from "@/lib/comp.mjs";
import { cn } from "@/lib/cn";

type Tone = "good" | "warn" | "bad" | "info" | "muted";

/** "posted" chip for a comp_source. Nothing for none/missing. */
export function PaySourceBadge({ source, className }: { source: string | null | undefined; className?: string }) {
  const b = source ? SOURCE_BADGES[source as keyof typeof SOURCE_BADGES] : undefined;
  if (!b) return null;
  return (
    <Badge tone={b.tone as Tone} title={b.title} className={cn("font-medium", className)}>
      {b.label}
    </Badge>
  );
}

/** How a posted figure was put on the yearly, profile-currency scale; "" when it needed nothing. */
function comparedAs(range: NonNullable<ReturnType<typeof payRange>>) {
  const steps: string[] = [];
  if (range.hourly) steps.push(`annualized at ${HOURS_PER_YEAR} h`);
  if (range.converted && range.fxRate != null) {
    steps.push(`converted at ${range.fxRate} (static table${range.fxDate ? `, ${range.fxDate}` : ""})`);
  }
  return steps.length ? `Compared as ${formatPayRange(range)}/yr: ${steps.join(", ")}` : "";
}

/** The posted pay as posted, or "Not posted". */
export function PayRange({ comp }: { comp: CompFields | null | undefined }) {
  const posted = postedPay(comp);
  if (!comp || !posted) return <span className="text-faint">Not posted</span>;
  const range = payRange(comp);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="tabular-nums" title={range ? comparedAs(range) || undefined : "Not compared: the posting states no period or currency"}>
        {formatPosted(posted)}
      </span>
      {range?.location && (
        <span className="max-w-[9rem] truncate text-[11px] text-faint" title={`Pay band for ${range.location}`}>
          {range.location}
        </span>
      )}
      <PaySourceBadge source={comp.comp_source} />
    </span>
  );
}

const TYPE_LABEL: Record<string, string> = { base: "base", total: "total comp", ote: "OTE" };
const FLAG_LABEL: Record<string, string> = {
  wide_range: "wide range",
  total_comp: "total comp",
  ote: "OTE (no base split posted)",
  base_from_ote_split: "base from the posted OTE split",
  up_to: "\"up to\" figure",
  floor_only: "floor only",
};

export type PayTarget = { currency: string; floor: number | null; targetMin: number | null; targetMax: number | null };

/** "+$12K vs target low end" / "below the $180K floor" for a compared range. */
function targetLine(range: NonNullable<ReturnType<typeof payRange>>, target: PayTarget | null | undefined) {
  if (!target || (range.currency || "USD") !== target.currency) return null;
  const money = (n: number) => formatMoney(n, target.currency);
  if (target.floor != null && range.max < target.floor) {
    return { tone: "bad" as const, text: `top of range ${money(target.floor - range.max)} below the ${money(target.floor)} floor` };
  }
  if (target.targetMin != null) {
    const gap = range.mid - target.targetMin;
    return {
      tone: gap >= 0 ? ("good" as const) : ("warn" as const),
      text: `midpoint ${gap >= 0 ? "+" : "-"}${money(Math.abs(gap))} vs the ${money(target.targetMin)} target low end`,
    };
  }
  if (target.floor != null) return { tone: "good" as const, text: `can reach the ${money(target.floor)} floor` };
  return null;
}

/** Report-page pay block: the posted pay as posted, its source, and the profile comparison. */
export function PayBlock({ comp, target = null }: { comp: CompFields; target?: PayTarget | null }) {
  const posted = postedPay(comp);
  const range = payRange(comp);
  const versus = range ? targetLine(range, target) : null;
  const how = range ? comparedAs(range) : "";
  return (
    <section aria-label="Pay" className="mt-4 rounded-2xl border border-border bg-surface/40 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-faint">Pay</span>
        {posted ? (
          <>
            <span className="text-sm font-semibold tabular-nums">{formatPosted(posted)}</span>
            {posted.type && <span className="text-xs text-muted">{TYPE_LABEL[posted.type] ?? posted.type}</span>}
            {range?.location && <span className="text-xs text-muted">{range.location}</span>}
            <PaySourceBadge source={comp.comp_source} />
          </>
        ) : (
          <span className="text-sm text-muted">Not posted</span>
        )}
      </div>
      {posted?.text && (
        <p className="mt-1.5 text-xs text-muted">
          Posting: <q className="text-foreground/80">{posted.text}</q>
          {posted.source && <span className="text-faint"> ({posted.source})</span>}
        </p>
      )}
      {posted && (range ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          {how && <span>{how}</span>}
          {range.flags
            .filter((f: string) => FLAG_LABEL[f])
            .map((f: string) => (
              <span key={f}>{FLAG_LABEL[f]}</span>
            ))}
          {versus && (
            <Badge tone={versus.tone} className="font-medium">
              {versus.text}
            </Badge>
          )}
        </div>
      ) : (
        <p className="mt-1.5 text-xs text-faint">Not compared with the profile: the posting states no period or currency.</p>
      ))}
      {range && (range.bands?.length ?? 0) > 1 && (
        <ul aria-label="Posted pay by location" className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
          {range.bands!.map((b, i) => (
            <li key={i} className={b.label === range.location ? "font-medium text-foreground/80" : undefined}>
              {b.label ?? "unlabelled"}: <span className="tabular-nums">{formatPayRange({ min: b.min ?? b.max, max: b.max ?? b.min, currency: b.currency })}{b.period === "hour" ? "/h" : ""}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
