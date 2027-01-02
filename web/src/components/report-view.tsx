import Link from "next/link";
import { companySlug } from "@/lib/company-slug.mjs";
import { ArrowLeft, FileText, ExternalLink, ChevronDown } from "lucide-react";
import type { Application } from "@/lib/career-ops";
import { Badge } from "@/components/ui/badge";
import { legitimacyTone, parseReport } from "@/lib/format";
import {
  APPLY_LINE,
  applyCtaQuiet,
  applyLineLabel,
  archetypeCaption,
  cleanHeading,
  isLeadSection,
  isVerdictHeading,
  sectionPreview,
  splitSections,
  verdictReason,
} from "@/lib/report-sections.mjs";
import { StatusSelect } from "@/components/status-select";
import { BackLink } from "@/components/back-link";
import { CompanyLogo } from "@/components/company-logo";
import { ScoreMethodology } from "@/components/score-methodology";
import { ScoreLevers } from "@/components/score-levers";
import { PrepPack } from "@/components/prep-pack";
import { GeneratePdfButton } from "@/components/generate-pdf-button";
import { CoverDraftButton } from "@/components/cover-draft-button";
import { RescoreButton } from "@/components/rescore-button";
import { ApplyButton } from "@/components/apply-button";
import { MarkPdfReadyButton } from "@/components/mark-pdf-ready-button";
import { DeleteFromTracker } from "@/components/delete-from-tracker";
import { ReportMarkdown, type MatchNotes } from "@/components/report-markdown";
import { MatchNote } from "@/components/match-note";
import { KeywordCoverage } from "@/components/keyword-coverage";
import { CompanyEvidence } from "@/components/company-evidence";
import { companyPresentation } from "@/lib/company-presentation.mjs";
import { cvDiskState } from "@/lib/cv-disk-state.mjs";
import { reportSpendActions } from "@/lib/report-spend-actions.mjs";
import { applyPostingUrl } from "@/lib/posting-url.mjs";
import { PageFrame } from "@/components/page-frame";
import { RoleChangeRadar } from "@/components/role-change-radar";
import { ApplicationQuestions } from "@/components/answers/application-questions";
import { getT } from "@/lib/i18n/server";
import { reportShift } from "@/lib/report-shift.mjs";
import { shiftLabel } from "@/lib/shift.mjs";
import type { T } from "@/lib/i18n";

function applyLineDisplay(t: T, line: string): string {
  switch (line) {
    case "Recommended":
      return t("Recommended");
    case "Below the apply line":
      return t("Below the apply line");
    default:
      return line;
  }
}

// Progressive disclosure of the report. Current oferta.md writes letter F as
// Interview Plan (STAR+R), not a verdict — never promote by letter (#3416).
// The score + 4.0 apply line + legitimacy live in one Peak-End callout (#4203).
// Block B (CV Match) stays open; everything else, including Role Summary and
// STAR+R, is collapsed (#4205). Machine artifacts stay in the Technical tier.

function isMachine(heading: string): boolean {
  return /machine summary|submitted|submit[-\s]?log/i.test(heading);
}

export async function ReportView({
  id,
  app,
  report,
  file = null,
  canDelete = false,
  rowIdentity = null,
  pdfFileReady = false,
  applyPdfReady = false,
  trackerMarkedPdf = false,
  coverReady = false,
  backHref = "/pipeline",
  applyHref,
  reportNum = null,
  matchNotes,
}: {
  id: string;
  app: Application | null;
  report: string | null;
  /** Not shown: the raw .md filename is a dev artifact, not header content. It
   *  tells apart two jobs that had the same number, for unsaved answers. */
  file?: string | null;
  canDelete?: boolean;
  /** Hash of the tracker row this page shows; the delete dialog only removes that row. */
  rowIdentity?: string | null;
  /** A tailored CV file is on disk (index or a matching cv-* name). Not the tracker mark. */
  pdfFileReady?: boolean;
  applyPdfReady?: boolean;
  /** The tracker cell has a PDF mark. That mark can exist with no file. */
  trackerMarkedPdf?: boolean;
  /** A tailored cover letter for THIS application exists in output/ (resolved by
   *  the page, see resolveTailoredCover). The page drafts letters through the
   *  cover run but does not render them, so this link only finds CLI PDFs. */
  coverReady?: boolean;
  backHref?: string;
  applyHref?: string;
  reportNum?: number | null;
  /** Saved "What I did" notes for this report's CV Match requirements. */
  matchNotes?: MatchNotes;
}) {
  const t = await getT();
  const meta = report ? parseReport(report) : null;
  const field = (label: string) => meta?.fields.find((f) => f.label === label)?.value;
  const score = app?.score || field("Score");
  const date = app?.date || field("Date");
  const archetype = archetypeCaption(field("Archetype"));
  const url = field("URL");
  const shift = report ? reportShift(report) : null;
  const shiftText = shiftLabel(t, shift);
  const decision = field("Decision");
  const line = applyLineLabel(score ?? "", meta?.legitimacy);
  const recommended = line === "Recommended";
  const quietApply = applyCtaQuiet({ score, legitimacy: meta?.legitimacy });
  const applyUrl = applyPostingUrl(url, app?.url, app?.applyLink) || undefined;
  // Never the separate apply link: the tracker row is matched on the posting URL.
  const rescoreUrl = applyPostingUrl(url, app?.url);
  const disk = cvDiskState({ onDisk: pdfFileReady, trackerMarked: trackerMarkedPdf });
  const spend = reportSpendActions(Boolean(report));
  const company = app ? companyPresentation(app) : null;
  const companyName = company?.label ?? app?.company ?? meta?.title ?? id;
  // Shown with or without an evaluation report: preparation files can exist for either.
  const prepLink = (
    <Link
      href={`/output?company=${encodeURIComponent(companySlug(companyName)?.slug ?? "")}`}
      className="inline-flex items-center justify-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]"
    >
      {t("Preparation files")}
    </Link>
  );

  return (
    <PageFrame className="max-w-3xl xl:max-w-5xl 2xl:max-w-[1600px]">
      <BackLink
        href={backHref}
        className="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-brand-text print:hidden"
      >
        <ArrowLeft className="size-4" /> {t("Pipeline")}
      </BackLink>

      <header className="mt-5">
        <p className="font-mono text-xs uppercase tracking-[0.18em] text-faint">#{id}</p>
        <div className="mt-2 flex items-center gap-3">
          <CompanyLogo name={company?.logoName ?? meta?.title ?? t("Report #{id}", { id })} size={40} />
          <h1 className="font-display text-3xl tracking-tight text-landing">
            {company?.label ?? meta?.title ?? t("Report #{id}", { id })}
          </h1>
        </div>
        {app?.role && <p className="mt-1 text-muted">{app.role}</p>}
        {meta?.fields.find((field) => field.label === "Evaluation scope") && (
          <p className="mt-2 text-xs text-muted">{meta.fields.find((field) => field.label === "Evaluation scope")?.value}</p>
        )}

        {(archetype || date || applyUrl) && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            {archetype && <span className="max-w-full truncate">{archetype}</span>}
            {date && <span className="tabular-nums text-faint">{date}</span>}
            {applyUrl && (
              <a
                href={applyUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-center gap-1 text-brand-text hover:underline max-sm:min-h-[44px]"
              >
                {t("posting")} <ExternalLink className="size-3" />
              </a>
            )}
          </div>
        )}
        {shiftText && (
          <p className="mt-2 text-xs text-muted">
            <span className="text-faint">{t("Shift")}</span> {shiftText}
            {shift?.raw && <q className="ml-2 text-faint">{shift.raw}</q>}
          </p>
        )}
      </header>
      {app && <RoleChangeRadar id={id} company={app.company} title={app.role} />}

      {report ? (
        <>
          {(() => {
            const { intro, sections } = splitSections(meta?.body ?? report);
            const verdictSection = sections.find((s) => isVerdictHeading(s.heading));
            const rest = sections.filter((s) => s !== verdictSection);
            const machine = rest.filter((s) => isMachine(s.heading));
            const mainSections = rest.filter((s) => !isMachine(s.heading));
            const cvMatch = mainSections.find(isLeadSection);
            const reason = verdictReason({
              report,
              intro: sections.length ? intro : "",
              verdictContent: verdictSection?.content,
            });
            const verdictClass = recommended
              ? "border-brand/25 bg-brand-soft/50"
              : "border-border bg-surface/50";
            const callout = (
              <div className={`rounded-2xl border px-5 py-5 ${verdictClass}`}>
                <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-faint">{t("Verdict")}</p>
                <div className="mt-2 flex flex-wrap items-end gap-x-3 gap-y-1">
                  {score ? (
                    <p className="font-display text-4xl tabular-nums tracking-tight text-landing">{score}</p>
                  ) : (
                    <p className="text-sm text-muted">{t("No score on this report.")}</p>
                  )}
                  <p className="pb-1 text-xs text-muted">{t("Apply line is {line}", { line: APPLY_LINE.toFixed(1) })}</p>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {line && <Badge tone={recommended ? "good" : line === "Below the apply line" ? "muted" : "warn"}>{applyLineDisplay(t, line)}</Badge>}
                  {decision && <Badge tone="info">{decision}</Badge>}
                  {meta?.legitimacy && <Badge tone={legitimacyTone(meta.legitimacy)}>{meta.legitimacy}</Badge>}
                </div>
                {reason && <p className="mt-4 text-[15px] font-medium leading-relaxed text-foreground">{reason}</p>}
              </div>
            );
            const actions = (
              <div className="mt-4 flex flex-wrap items-center gap-2.5 print:hidden">
                {app && <StatusSelect n={id} current={app.status} />}
                {spend.generateCv && (
                  <GeneratePdfButton n={id} reportNum={reportNum} company={app?.company || meta?.title || id} onDisk={disk.exists} />
                )}
                {app && report && <CoverDraftButton n={id} company={companyName} />}
                {app && report && rescoreUrl && <RescoreButton n={id} url={rescoreUrl} company={companyName} role={app.role} />}
                {spend.checklist && applyHref && (
                  <Link
                    href={applyHref}
                    className="inline-flex items-center justify-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]"
                  >
                    {t("Apply checklist")}
                  </Link>
                )}
                {prepLink}
                <MarkPdfReadyButton reportNum={reportNum} ready={disk.exists} trackerMarked={trackerMarkedPdf} />
                {app?.status !== "Applied" && (
                  <ApplyButton n={id} url={applyUrl} company={companyName} pdfReady={applyPdfReady} quiet={quietApply}/>
                )}
                {coverReady && (
                  <a
                    href={`/api/cover-pdf?application=${encodeURIComponent(id)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-500/15 dark:text-emerald-400 max-sm:min-h-[44px]"
                  >
                    <FileText className="size-3.5" /> {t("View cover")}
                  </a>
                )}
                {disk.note && <p className="basis-full text-sm text-muted">{disk.note}</p>}
              </div>
            );
            if (sections.length === 0) {
              return (
                <div className="mt-8 max-w-4xl">
                  {callout}
                  {actions}
                  {app && canDelete && (
                    <div className="mt-8 border-t border-border pt-4 print:hidden">
                      <DeleteFromTracker n={id} rowIdentity={rowIdentity} />
                    </div>
                  )}
                  <ScoreLevers report={report} />
                  <article className="report-prose mt-6">
                    <ReportMarkdown>{meta?.body ?? report}</ReportMarkdown>
                  </article>
                </div>
              );
            }
            return (
              <div className="mt-8 max-w-4xl">
                {callout}
                {actions}
                {app && canDelete && (
                  <div className="mt-8 border-t border-border pt-4 print:hidden">
                    <DeleteFromTracker n={id} rowIdentity={rowIdentity} />
                  </div>
                )}
                <ScoreLevers report={report} />

                {mainSections.map((s, i) => {
                  const expanded = isLeadSection(s);
                  if (expanded) {
                    return (
                      <article key={i} className="report-prose mt-6">
                        <h2>{cleanHeading(s.heading)}</h2>
                        <ReportMarkdown notes={s === cvMatch ? matchNotes : undefined}>{s.content}</ReportMarkdown>
                        {s === cvMatch && matchNotes && (
                          <div className="mt-3 print:hidden">
                            <MatchNote id={id} requirement="" revision={matchNotes.revision} saved={matchNotes.texts[""] ?? ""} unreadable={matchNotes.unreadable.includes("")} />
                          </div>
                        )}
                      </article>
                    );
                  }
                  return (
                    <details key={i} className="group mt-3 overflow-hidden rounded-xl border border-border bg-surface/30">
                      <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 px-4 py-3 transition-colors hover:bg-surface-hover">
                        <span className="text-sm font-medium">{cleanHeading(s.heading)}</span>
                        <span className="hidden truncate text-xs text-faint sm:inline print:hidden">{sectionPreview(s.content)}</span>
                        <ChevronDown className="ml-auto size-4 shrink-0 text-faint transition-transform group-open:rotate-180 print:hidden" />
                      </summary>
                      <div className="report-prose border-t border-border px-4 py-3">
                        <ReportMarkdown>{s.content}</ReportMarkdown>
                      </div>
                    </details>
                  );
                })}
                <PrepPack report={report} company={companyName} />

                {machine.length > 0 && (
                  <div className="print:hidden">
                    <div className="mt-6 flex items-center gap-3 text-[11px] uppercase tracking-[0.14em] text-faint">
                      <span className="h-px flex-1 bg-border" />
                      {t("Technical details · for developers")}
                      <span className="h-px flex-1 bg-border" />
                    </div>
                    {machine.map((s, i) => (
                      <details key={i} className="group mt-2 overflow-hidden rounded-xl border border-border/60 bg-surface/20">
                        <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 px-4 py-3 font-mono text-xs text-muted transition-colors hover:bg-surface-hover">
                          {cleanHeading(s.heading)}
                          <ChevronDown className="ml-auto size-4 shrink-0 text-faint transition-transform group-open:rotate-180" />
                        </summary>
                        <div className="report-prose border-t border-border/60 px-4 py-3">
                          <ReportMarkdown>{s.content}</ReportMarkdown>
                        </div>
                      </details>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}
          {/* After the report body: the reader has just decided whether the
              offer is worth applying to, and this answers the next question —
              whether the CV they would send reads as a match for it. */}
          <KeywordCoverage reportId={id} />
          {/* Then the company itself. Only with a tracker row: the card is keyed
              on a company name, and a report with no row has none to look up —
              guessing one from the report would surface another company's
              history. */}
          {app?.company && <CompanyEvidence company={app.company} />}
          {/* Follow-up questions the application asks. Deliberately outside the
              report prose: it is an editable working surface, not a rendered
              block, and it must work even when the apply flow cannot open the
              employer's form. */}
          <div className="print:hidden">
            <ApplicationQuestions key={file ?? id} n={id} file={file ?? id} />
          </div>
          <div className="print:hidden">
            <ScoreMethodology />
          </div>
        </>
      ) : (
        <div className="mt-8 rounded-2xl border border-dashed border-border bg-surface/30 p-5 text-sm text-muted">
          <p>{spend.explanation}</p>
          {app && (
            <div className="mt-4 flex flex-wrap items-center gap-2.5 print:hidden">
              <StatusSelect n={id} current={app.status} />
              {prepLink}
            </div>
          )}
          {app && canDelete && (
            <div className="mt-8 border-t border-border pt-4 print:hidden">
              <DeleteFromTracker n={id} rowIdentity={rowIdentity} />
            </div>
          )}
        </div>
      )}
    </PageFrame>
  );
}
