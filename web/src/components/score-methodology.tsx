import { ChevronDown, ExternalLink } from "lucide-react";
import { ignoredByScore, scoreBandSummary, scoringDimensions } from "@/lib/score-claims.mjs";
import { getT } from "@/lib/i18n/server";
import { rich } from "@/lib/i18n/rich";

// Native <details>, no client JS. The dimension list is the rubric in
// modes/_shared.md. Bands come from lib/score-action.mjs.

export async function ScoreMethodology() {
  const t = await getT();
  const blocks: [string, string][] = [
    ["A", t("Plain-English summary of the role")],
    ["B", t("A table of how your CV matches each requirement, how much each requirement matters for this posting, and the gaps. Importance does not change the 1 to 5 score.")],
    ["C", t("Strategy. How to position yourself for this role.")],
    ["D", t("Compensation. Unknown when the posting states no pay.")],
    ["E", t("Personalization notes for your application")],
    ["F", t("Interview prep. STAR stories tailored to this job.")],
    ["G", t("Posting legitimacy. A check that the listing is real. It does not change the 1 to 5 score.")],
  ];

  return (
    <details className="group mt-10 overflow-hidden rounded-2xl border border-border bg-surface/30">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-3.5 text-sm font-medium transition-colors hover:bg-surface-hover">
        {rich(t("How career-ops scored this, and why it is for <b>you</b>"), {
          b: (c) => <span className="text-landing">{c}</span>,
        })}
        <ChevronDown className="ml-auto size-4 text-faint transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-5 border-t border-border px-5 py-4 text-sm">
        <p className="text-muted">
          {rich(t("Every role is scored <b>1.0 to 5.0</b> from five dimensions. The global score is that judgment. It is not a sixth input."), {
            b: (c) => <strong className="text-foreground">{c}</strong>,
          })}
        </p>
        <ul className="space-y-1 text-muted">
          {scoreBandSummary().map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-faint">{t("The five dimensions")}</div>
          <ul className="space-y-1.5">
            {scoringDimensions().map((row) => (
              <li key={row.name}>
                <span className="font-medium text-foreground">{row.name}.</span> <span className="text-muted">{row.detail}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-muted">
          {t("These do not move the score: {items}.", { items: ignoredByScore().join(", ") })}
        </p>
        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-faint">{t("What each report block means")}</div>
          <ul className="space-y-2">
            {blocks.map(([k, v]) => (
              <li key={k} className="flex items-start gap-2.5">
                <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded bg-brand-soft text-xs font-semibold text-brand-text">
                  {k}
                </span>
                <span className="text-muted">{v}</span>
              </li>
            ))}
          </ul>
        </div>
        <a
          href="https://career-ops.org/methodology"
          target="_blank"
          rel="noreferrer"
          aria-label={t("Full methodology (opens in a new tab)")}
          className="inline-flex min-h-[24px] items-center gap-1 text-xs text-brand-text transition-colors hover:underline max-sm:min-h-[44px]"
        >
          {t("Full methodology")} <ExternalLink className="size-3" aria-hidden="true" />
        </a>
      </div>
    </details>
  );
}
