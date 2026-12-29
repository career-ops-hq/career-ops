"use client";

import { useId, useRef, useState } from "react";
import { AlertTriangle, Loader2, Plus, Sparkles } from "lucide-react";
import { useJobs } from "@/components/jobs/job-store";
import { CostBadge } from "@/components/cost/cost-badge";
import { EvaluationOptions, useEvaluationOptions } from "@/components/evaluation-options";
import { FULL_EVALUATION } from "@/lib/evaluation-options.mjs";
import { PasteJobForm } from "@/components/paste-job-form";
import { ADD_JOB_TABS, tabForKey } from "@/lib/paste-job.mjs";
import { useT } from "@/components/i18n-provider";
import type { T } from "@/lib/i18n";

type AddJobTab = "link" | "paste";

function tabLabel(t: T, tab: AddJobTab): string {
  switch (tab) {
    case "link":
      return t("Link");
    case "paste":
      return t("Paste text");
  }
}

// Auto-pipeline, one click: paste a job URL → fire a real evaluation worker
// (the same kind:"evaluate" that runs modes/oferta.md + writes the A–F report +
// tracker row). The worker pills + assistant cards show progress.
//
// "Add to pipeline" is the other answer to a pasted URL: record it in the Inbox
// (data/pipeline.md, plus jds/ when a JD is pasted) through the core's
// capture-jd.mjs and do nothing else — no worker, no tokens. It never calls
// startJob; Evaluate stays a separate, deliberate click.
//
// The Paste text tab (#7854) is the same two answers for a job description
// with no URL: see paste-job-form.tsx.
export function QuickEvaluate() {
  const t = useT();
  const { startJob } = useJobs();
  const [url, setUrl] = useState("");
  const [jdText, setJdText] = useState("");
  const [hint, setHint] = useState("");
  const [hintLink, setHintLink] = useState(false);
  const [hintKind, setHintKind] = useState<"info" | "error">("info");
  const [capturing, setCapturing] = useState(false);
  const { sections, setSections } = useEvaluationOptions();
  const [tab, setTab] = useState<AddJobTab>("link");
  const tabRefs = useRef<Record<AddJobTab, HTMLButtonElement | null>>({ link: null, paste: null });
  const tabsId = useId();

  function say(text: string, link = false, kind: "info" | "error" = "info") {
    setHint(text);
    setHintLink(link);
    setHintKind(kind);
  }

  function run() {
    const u = url.trim();
    if (!/^https?:\/\//i.test(u)) {
      say(t("Paste a full job-posting URL (https://…)."), false, "error");
      return;
    }
    startJob({ title: t("Evaluate · pasted URL"), subtitle: u, kind: "evaluate", input: u, page: "/", evaluationSections: sections });
    setUrl("");
    say(t("Evaluating — watch it in the Workers tray."));
  }

  async function capture() {
    const u = url.trim();
    if (!/^https?:\/\//i.test(u)) {
      say(t("Paste a full job-posting URL (https://…)."), false, "error");
      return;
    }
    setCapturing(true);
    try {
      const res = await fetch("/api/pipeline/capture", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: u, text: jdText }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok: true; appended: boolean; duplicate: boolean; hasText: boolean; archived?: boolean }
        | { ok: false; error?: string }
        | null;
      if (!data || !data.ok) {
        say((data && !data.ok && data.error) || t("Could not add it to the pipeline."), false, "error");
        return;
      }
      setUrl("");
      setJdText("");
      if (data.duplicate) say(data.archived ? t("Already in your pipeline — job description saved.") : t("Already in your pipeline — nothing changed."), true);
      else say(data.hasText ? t("Added to pipeline — not evaluated, job description saved.") : t("Added to pipeline — not evaluated."), true);
    } catch {
      say(t("Could not reach career-ops to add it to the pipeline."), false, "error");
    } finally {
      setCapturing(false);
    }
  }

  // WAI-ARIA tabs: one tab stop, arrows (and Home/End) move and select.
  function onTabKey(e: React.KeyboardEvent<HTMLButtonElement>) {
    const next = tabForKey(tab, e.key);
    if (!next) return;
    e.preventDefault();
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="mt-7">
      <div role="tablist" aria-label={t("Add a job by")} className="mb-2 inline-flex rounded-full border border-border bg-surface/70 p-0.5">
        {ADD_JOB_TABS.map((tabKey) => (
          <button
            key={tabKey}
            ref={(el) => {
              tabRefs.current[tabKey] = el;
            }}
            type="button"
            role="tab"
            id={`${tabsId}-tab-${tabKey}`}
            aria-selected={tab === tabKey}
            aria-controls={`${tabsId}-panel-${tabKey}`}
            tabIndex={tab === tabKey ? 0 : -1}
            onClick={() => setTab(tabKey)}
            onKeyDown={onTabKey}
            className={`rounded-full px-3 py-1 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand ${tab === tabKey ? "bg-brand text-brand-foreground" : "text-muted hover:text-foreground"}`}
          >
            {tabLabel(t, tabKey)}
          </button>
        ))}
      </div>
      {/* Both panels stay mounted (hidden, not removed) so switching tabs
          keeps what was typed and never drops an in-flight save. */}
      <div role="tabpanel" id={`${tabsId}-panel-link`} aria-labelledby={`${tabsId}-tab-link`} hidden={tab !== "link"}>
      <div className="flex max-w-xl items-center gap-2 rounded-full border border-border bg-surface/70 py-1.5 pl-4 pr-1.5 shadow-sm focus-within:border-brand/50">
        <Sparkles className="size-4 shrink-0 text-brand-text/70" />
        <input
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            if (hint) say("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !capturing) run();
          }}
          placeholder={t("Paste a job URL to evaluate…")}
          aria-label={t("Job posting URL")}
          // Read-only while a capture is in flight: its success clears both
          // fields, which would otherwise erase a posting typed meanwhile.
          readOnly={capturing}
          className="min-w-0 flex-1 bg-transparent py-1.5 text-sm outline-none placeholder:text-faint"
        />
        <button
          type="button"
          onClick={capture}
          disabled={capturing}
          title={t("Saves the posting to your Inbox. No evaluation, no tokens. Evaluate it later from the Pipeline.")}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:border-brand/40 hover:text-brand-text disabled:opacity-60"
        >
          {capturing ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
          <span className="max-sm:sr-only">{t("Add to pipeline")}</span>
        </button>
        <button
          type="button"
          onClick={run}
          disabled={capturing}
          className="shrink-0 rounded-full bg-brand px-4 py-1.5 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-200 disabled:opacity-60"
        >
          {t("Evaluate")}
        </button>
      </div>
      {hint && hintKind === "error" ? (
        <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400" role="alert">
          <AlertTriangle className="size-3.5 shrink-0" /> {hint}
        </p>
      ) : hint && (
        <p className="mt-1 text-xs text-faint" role="status">
          {hint}
          {hintLink && (
            <>
              {" "}
              <a href="/pipeline" className="text-brand-text hover:underline">{t("Open the pipeline")}</a>
            </>
          )}
        </p>
      )}
      <details className="mt-3 max-w-xl">
        <summary className="cursor-pointer text-xs text-brand-text">{t("Paste the job description (optional, for Add to pipeline)")}</summary>
        <textarea
          value={jdText}
          onChange={(e) => setJdText(e.target.value)}
          rows={5}
          placeholder={t("Saved with the posting so a later evaluation can reuse it without opening a browser.")}
          aria-label={t("Job description text")}
          readOnly={capturing}
          className="mt-2 w-full rounded-lg border border-border bg-surface/70 p-2 text-xs outline-none focus:border-brand/50"
        />
      </details>
      </div>
      <div role="tabpanel" id={`${tabsId}-panel-paste`} aria-labelledby={`${tabsId}-tab-paste`} hidden={tab !== "paste"}>
        <PasteJobForm evaluationSections={sections} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <CostBadge kind="spend" size="xs" />
        <span className="text-xs text-faint">{t("Evaluation runs on your own AI — your key, your machine.")}</span>
        <span className="text-xs text-faint">{t("Add to pipeline only saves it: no evaluation, no tokens.")}</span>
      </div>
      <details className="mt-3 max-w-xl">
        <summary className="cursor-pointer text-xs text-brand-text">
          {sections.length === FULL_EVALUATION.length
            ? t("Evaluation options · full evaluation")
            : t("Evaluation options · {n} optional sections", { n: sections.length })}
        </summary>
        <div className="mt-3"><EvaluationOptions sections={sections} onChange={setSections} /></div>
      </details>
    </div>
  );
}
