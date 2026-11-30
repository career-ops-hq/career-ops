"use client";

import { useId, useRef, useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { useJobs } from "@/components/jobs/job-store";
import { pasteCaptureRequest, pasteJobLabels, readPasteResult } from "@/lib/paste-job.mjs";
import { MIN_JD_CHARS } from "@/lib/jd-source.mjs";

// Add job → Paste text (#7854): for a posting with no URL worth keeping (an
// email from a recruiter, a PDF someone forwarded, a closed careers page).
//
// Both buttons archive the text under jds/ through the core's capture-jd.mjs,
// the same writer the URL tab uses. "Add to pipeline" also writes an Inbox row
// for the `local:jds/…` reference and stops there: no worker, no tokens.
// "Evaluate" archives without an Inbox row and starts the ordinary evaluate
// worker on that reference, which reads the saved file instead of fetching.
export function PasteJobForm({ evaluationSections }: { evaluationSections: string[] }) {
  const { startJob } = useJobs();
  const [text, setText] = useState("");
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [busy, setBusy] = useState(false);
  // `field` marks an error about the text itself, so only that one sets aria-invalid.
  const [status, setStatus] = useState<{ text: string; error: boolean; link: boolean; field?: "text" } | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const helpId = `${id}-help`;
  const statusId = `${id}-status`;

  async function submit(evaluate: boolean) {
    if (busy) return;
    const request = pasteCaptureRequest({ text, company, role, evaluate });
    if (!request.ok) {
      setStatus({ text: request.error, error: true, link: false, field: "text" });
      textRef.current?.focus();
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/pipeline/capture", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request.body),
      });
      const result = readPasteResult(await res.json().catch(() => null), { evaluate });
      if (!result.ok) {
        setStatus({ text: result.message, error: true, link: false });
        return;
      }
      if (evaluate) {
        const labels = pasteJobLabels({ company, role, reference: result.reference });
        startJob({ ...labels, kind: "evaluate", input: result.reference, page: "/", evaluationSections });
      }
      setText("");
      setCompany("");
      setRole("");
      setStatus({ text: result.message, error: false, link: !evaluate });
    } catch {
      setStatus({ text: "Could not reach career-ops to save the job description.", error: true, link: false });
    } finally {
      setBusy(false);
    }
  }

  const invalid = status?.error === true;
  const textInvalid = invalid && status?.field === "text";
  const field = "w-full rounded-lg border border-border bg-surface/70 px-3 py-1.5 outline-none focus:border-brand/50 placeholder:text-faint";

  return (
    <div className="max-w-xl space-y-2">
      <label className="block">
        <span className="text-xs font-medium text-foreground">Job description</span>
        <textarea
          ref={textRef}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (status) setStatus(null);
          }}
          rows={8}
          placeholder="Paste the whole posting: title, responsibilities, requirements, location, salary if listed."
          aria-describedby={`${helpId}${status ? ` ${statusId}` : ""}`}
          aria-invalid={textInvalid || undefined}
          // Read-only while a save is in flight: its success clears the form,
          // which would otherwise erase text typed meanwhile.
          readOnly={busy}
          className={`mt-1 ${field} text-xs`}
        />
      </label>
      <p id={helpId} className="text-xs text-faint">
        At least {MIN_JD_CHARS} characters. Saved to jds/ so an evaluation reads it instead of opening a browser.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="text-xs font-medium text-foreground">Company <span className="font-normal text-faint">(optional)</span></span>
          <input value={company} onChange={(e) => setCompany(e.target.value)} readOnly={busy} maxLength={80} autoComplete="off" className={`mt-1 ${field} text-sm`} />
        </label>
        <label className="block">
          <span className="text-xs font-medium text-foreground">Role <span className="font-normal text-faint">(optional)</span></span>
          <input value={role} onChange={(e) => setRole(e.target.value)} readOnly={busy} maxLength={80} autoComplete="off" className={`mt-1 ${field} text-sm`} />
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => submit(false)}
          // aria-disabled, not disabled: a disabled button drops keyboard focus
          // to the page while the save runs. submit() ignores clicks meanwhile.
          aria-disabled={busy || undefined}
          title="Saves the job description to your Inbox. No evaluation, no tokens. Evaluate it later from the Pipeline."
          className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:border-brand/40 hover:text-brand-text aria-disabled:opacity-60"
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Plus className="size-3.5" aria-hidden />}
          Add to pipeline
        </button>
        <button
          type="button"
          onClick={() => submit(true)}
          aria-disabled={busy || undefined}
          className="rounded-full bg-brand px-4 py-1.5 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-200 aria-disabled:opacity-60"
        >
          Evaluate
        </button>
      </div>
      <p id={statusId} className={`text-xs ${invalid ? "text-red-700 dark:text-red-400" : "text-faint"}`} role="status">
        {status?.text}
        {status?.link && (
          <>
            {" "}
            <a href="/pipeline" className="text-brand-text hover:underline">Open the pipeline</a>
          </>
        )}
      </p>
    </div>
  );
}
