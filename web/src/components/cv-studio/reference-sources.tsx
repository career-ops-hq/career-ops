import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { findApplication } from "@/lib/career-ops";
import { parseReport } from "@/lib/format";
import { applyPostingUrl } from "@/lib/posting-url.mjs";
import { loadStudioReference } from "@/lib/cv-studio/server";
import type { JobDescription } from "@/lib/cv-studio/reference.mjs";
import { ReportMarkdown } from "@/components/report-markdown";
import type { StudioReference } from "./cv-studio";

/**
 * The job description and report the CV Studio shows beside the editor,
 * rendered once on the server. Switching tabs in the Studio only shows and
 * hides these: nothing is fetched or parsed again while the CV is edited.
 */
export async function studioReferenceNodes(n: string): Promise<StudioReference> {
  const loaded = await loadStudioReference(n);
  if ("error" in loaded) {
    const unreadable = <Unavailable title="The reference could not be read">Reload the page to try again. Editing the CV still works.</Unavailable>;
    return { jd: unreadable, report: unreadable };
  }
  let app: ReturnType<typeof findApplication> = null;
  try {
    app = findApplication(n);
  } catch {
    // The tracker only adds the role and posting link. The report still shows.
  }
  const meta = loaded.reportText !== null ? parseReport(loaded.reportText) : null;
  const field = (label: string) => meta?.fields.find((f) => f.label === label)?.value;
  const postingUrl = applyPostingUrl(field("URL"), app?.url, app?.applyLink) || null;
  const heading = [app?.role, app?.company].filter(Boolean).join(" · ") || meta?.title || null;

  return {
    jd: <JobDescriptionView jd={loaded.jd} heading={heading} postingUrl={postingUrl} />,
    report:
      loaded.reportText === null || meta === null ? (
        <Unavailable title="No evaluation report">There is no evaluation report for this application.</Unavailable>
      ) : (
        <div>
          {meta.title && <p className="mb-4 font-display text-lg leading-snug text-landing">{meta.title}</p>}
          <article className="report-prose break-words">
            {/* Links open a new tab: leaving the Studio would drop an open wording draft. */}
            <ReportMarkdown linksInNewTab>{meta.body || loaded.reportText}</ReportMarkdown>
          </article>
        </div>
      ),
  };
}

function JobDescriptionView({ jd, heading, postingUrl }: { jd: JobDescription; heading: string | null; postingUrl: string | null }) {
  const posting = postingUrl && (
    <span>
      <a href={postingUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-brand-text hover:underline">
        Live posting <ExternalLink className="size-3" aria-hidden />
      </a>{" "}
      (the live page may have changed since the evaluation)
    </span>
  );
  if (jd.kind === "missing") {
    return (
      <div>
        {heading && <p className="mb-3 text-sm font-medium text-foreground">{heading}</p>}
        <Unavailable title="No archived job description">
          {MISSING[jd.reason](jd)}
          {posting && <span className="mt-2 block text-xs">{posting}</span>}
        </Unavailable>
      </div>
    );
  }
  return (
    <div>
      {heading && <p className="text-sm font-medium text-foreground">{heading}</p>}
      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span>{jd.source === "report" ? "Archived in the evaluation report" : <>Archived in <span className="font-mono">jds/{jd.file}</span></>}</span>
        {posting}
      </p>
      {/* Plain text, never HTML: the posting is untrusted, and pre-wrap keeps its line and paragraph breaks. */}
      <div data-testid="studio-jd-text" className="mt-4 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">
        {jd.text}
      </div>
    </div>
  );
}

const MISSING: Record<Extract<JobDescription, { kind: "missing" }>["reason"], (jd: Extract<JobDescription, { kind: "missing" }>) => ReactNode> = {
  "no-report": () => "There is no evaluation report for this application, so no job description was archived.",
  none: () => "This report has no archived job description, and jds/ has no capture named for its report number. The Report tab shows the evaluation.",
  "not-verbatim": (jd) => `The report's Job Description section ${jd.detail ?? "is not the verbatim posting"}. The Report tab still shows it.`,
  "capture-not-text": (jd) => (
    <>
      The posting is archived as <span className="font-mono">jds/{jd.file}</span>. The Studio shows .md and .txt captures up to 200 KB, and this one is not.
    </>
  ),
};

function Unavailable({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-border bg-surface/30 px-4 py-4 text-sm text-muted">
      <p className="font-medium text-foreground">{title}</p>
      <p className="mt-1">{children}</p>
    </div>
  );
}
