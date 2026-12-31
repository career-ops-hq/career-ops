"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Check, FileText, Loader2, RotateCcw, Undo2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { BackLink } from "@/components/back-link";
import { CvPdfFileActions } from "@/components/cv-pdf-file-actions";
import { pipelineQuery } from "@/lib/pipeline-navigation.mjs";
import { arrange, renderBlocks, type BlockTree } from "@/lib/cv-studio/html-blocks.mjs";
import { applyRecordedEdit, emptyEdits, isStudioUndoKey, resolveStudio, studioReducer, type StudioAction, type StudioDoc, type StudioEdits } from "@/lib/cv-studio/studio.mjs";
import { editSaveStatus, inflightEdits, ownsStatus, postWroteEdits, shouldPutAfterPost, shouldSendEdits } from "@/lib/cv-studio/put-order.mjs";
import { SectionCard } from "./section-card";
import { PageEstimate, ReferencePanel } from "./reference-panel";
import { CoverageMeter } from "./coverage-meter";

export type StudioReference = { jd: ReactNode; report: ReactNode };

type Loaded = { ok: true; reportNum: string; company: string; file: string; tree: BlockTree; doc: StudioDoc; edits: StudioEdits; revision: string; stale: boolean; unmatched?: string[]; hasBase: boolean; pdfExport?: { ok: false; error: string } | null };
type LoadState = { kind: "loading" } | { kind: "error"; reason: string } | { kind: "ready"; data: Loaded };
type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; pdf: string; indexed: boolean; warnings: string[] }
  | { kind: "outdated"; pdf: string }
  | { kind: "failed"; error: string };

const REASONS: Record<string, { title: string; body: string }> = {
  "no-tailored-cv": { title: "No tailored CV yet", body: "Generate a tailored CV from the report page first. The Studio opens it for review once it exists." },
  "unreadable-layout": { title: "This CV layout is not supported yet", body: "The Studio reads CVs built from the career-ops templates. Open the PDF from the report page instead." },
  "no-report": { title: "Report not found", body: "There is no evaluation report with this number." },
};

const STALE = "This CV was regenerated in another tab. Reload the Studio.";
const KEEPALIVE_BYTES = 60_000;
const CHANGED = "These edits were changed in another tab, so your latest changes here are not saved. Reload the Studio to continue from the other tab's version.";
const SAVE_ERRORS: Record<string, string> = { stale: STALE, busy: "This CV is already being saved. Wait for that save to finish." };

export function CvStudio({ n, reference }: { n: string; reference: StudioReference }) {
  const listQuery = pipelineQuery(useSearchParams().toString());
  const reportHref = `/pipeline/${encodeURIComponent(n)}${listQuery ? `?${listQuery}` : ""}`;
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    fetch(`/api/cv-studio/${encodeURIComponent(n)}`)
      .then(async (r) => (r.ok ? { kind: "ready" as const, data: (await r.json()) as Loaded } : { kind: "error" as const, reason: ((await r.json().catch(() => ({}))) as { error?: string }).error ?? "failed" }))
      .catch(() => ({ kind: "error" as const, reason: "failed" }))
      .then((s) => live && setLoad(s));
    return () => {
      live = false;
    };
  }, [n]);

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">
      <BackLink href={reportHref} className="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-brand-text">
        <ArrowLeft className="size-4" /> Report #{n}
      </BackLink>
      {load.kind === "loading" && <div className="mt-6 h-[70vh] animate-pulse rounded-2xl bg-muted/15" aria-label="Loading the CV Studio" />}
      {load.kind === "error" && (
        <div className="mt-8 max-w-xl rounded-2xl border border-border bg-surface/40 px-6 py-5">
          <h1 className="font-display text-xl text-landing">{REASONS[load.reason]?.title ?? "The CV Studio could not open this CV"}</h1>
          <p className="mt-2 text-sm text-muted">{REASONS[load.reason]?.body ?? "Reload the page to try again."}</p>
        </div>
      )}
      {load.kind === "ready" && <Studio n={n} data={load.data} reference={reference} />}
    </div>
  );
}

function Studio({ n, data, reference }: { n: string; data: Loaded; reference: StudioReference }) {
  const { doc, tree } = data;
  const [edits, dispatchEdit] = useReducer((e: StudioEdits, a: StudioAction) => studioReducer(e, a, doc), data.edits);
  const history = useRef<StudioEdits[]>([]);
  const editsRef = useRef(edits);
  const [canUndo, setCanUndo] = useState(false);
  // Handlers set these before dispatch. This effect stores the committed
  // objects. A discarded render must not write them, or a save can send an edit that was undone.
  const latestEdits = useRef(edits);
  useLayoutEffect(() => {
    latestEdits.current = edits;
    editsRef.current = edits;
  }, [edits]);
  const recordEdit = useCallback((action: StudioAction) => {
    const applied = applyRecordedEdit(latestEdits.current, action, doc, history.current);
    if (!applied.recorded) return;
    history.current = applied.history;
    latestEdits.current = applied.edits;
    editsRef.current = applied.edits;
    setCanUndo(true);
    dispatchEdit(action);
  }, [doc]);
  const undo = useCallback(() => {
    const prev = history.current.pop();
    setCanUndo(history.current.length > 0);
    if (!prev) return;
    latestEdits.current = prev;
    editsRef.current = prev;
    dispatchEdit({ type: "replace", edits: prev });
  }, []);
  const rejectedOnLoad = data.pdfExport?.ok === false;
  const [pdfRejected, setPdfRejected] = useState(rejectedOnLoad);
  const [save, setSave] = useState<SaveState>(rejectedOnLoad ? { kind: "failed", error: data.pdfExport?.error ?? "Saving failed." } : { kind: "idle" });
  const [autosaveError, setAutosaveError] = useState<string | null>(null);
  const resolved = useMemo(() => resolveStudio(doc, edits), [doc, edits]);
  const html = useMemo(() => renderBlocks(tree, resolved.view, { added: resolved.added }), [tree, resolved]);
  const tailoredPresent = useMemo(() => resolveStudio(doc, emptyEdits(doc.sourceHash)).coverage.present, [doc]);
  const dropped = tailoredPresent.filter((k) => resolved.coverage.missing.includes(k));

  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const send = useCallback(
    (method: "PUT" | "POST", body: object | Promise<object>, keepalive = false) => {
      const post = (ready: object) => {
        const payload = JSON.stringify(ready);
        const bytes = new TextEncoder().encode(payload).length;
        return fetch(`/api/cv-studio/${encodeURIComponent(n)}`, {
          method,
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: keepalive && bytes < KEEPALIVE_BYTES,
        });
      };
      // A body that needs an earlier reply still takes its place in line now.
      const start = () => (body instanceof Promise ? body.then(post) : post(body));
      // A keepalive request is the page-exit flush. It starts now: queued
      // behind an autosave, it might never start before the page is gone.
      // The server drops it if an older PUT from this tab lands after it.
      const sent = keepalive ? start() : queue.current.then(start);
      queue.current = Promise.all([queue.current, sent]).catch(() => {});
      return sent;
    },
    [n],
  );

  const savedJsonRef = useRef(JSON.stringify(data.edits));
  // The action that started last owns the notice. A save that returns after
  // Reset still records its edits, and it does not put its notice back.
  const statusEpoch = useRef(0);
  const autosaveUncertainRef = useRef(false);
  const savingJsonRef = useRef<string | null>(null);
  const postingJsonRef = useRef<string | null>(null);
  const tabRef = useRef(Math.random().toString(36).slice(2, 12));
  const revRef = useRef(0);
  const revisionRef = useRef(data.revision); // the stored edits this tab last read or wrote
  const [, rerender] = useState(0);
  const showStatus = useCallback(() => rerender((n) => n + 1), []);
  // The file holds another tab's edits, so nothing on this screen counts as saved, even after an undo.
  const showChanged = useCallback(() => {
    autosaveUncertainRef.current = true;
    setAutosaveError(CHANGED);
  }, []);

  // Resolves to the server's answer, or to {} when nothing was sent or no answer came.
  const putEdits = useCallback(
    async (payload: StudioEdits, keepalive: boolean, always = false): Promise<{ error?: string; revision?: string }> => {
      const serialized = JSON.stringify(payload);
      const inflight = inflightEdits(savingJsonRef.current, postingJsonRef.current, serialized);
      if (!always && !shouldSendEdits(savedJsonRef.current, serialized, inflight, keepalive, autosaveUncertainRef.current)) return {};
      savingJsonRef.current = serialized;
      showStatus();
      revRef.current += 1;
      return send("PUT", { edits: payload, tab: tabRef.current, rev: revRef.current, revision: revisionRef.current }, keepalive)
        .then(async (r) => {
          const body = (await r.json().catch(() => ({}))) as { error?: string; revision?: string };
          if (body.revision) revisionRef.current = body.revision;
          if (savingJsonRef.current !== serialized) return body;
          savingJsonRef.current = null;
          if (!r.ok) {
            if (body.error === "changed") showChanged();
            else setAutosaveError(SAVE_ERRORS[body.error ?? ""] ?? "Autosave failed. Your latest changes are not saved yet.");
            showStatus();
            return body;
          }
          // The server now holds this payload. If the edits moved on, even back
          // to what was saved before it, send them.
          const latest = JSON.stringify(editsRef.current);
          setAutosaveError(null);
          savedJsonRef.current = serialized;
          autosaveUncertainRef.current = false;
          if (latest !== serialized) putEdits(editsRef.current, keepalive);
          showStatus();
          return body;
        })
        .catch(() => {
          if (savingJsonRef.current === serialized) savingJsonRef.current = null;
          // The response was lost, so the server may already hold this payload.
          // Do not send again from here. The next edit or page exit does.
          autosaveUncertainRef.current = true;
          setAutosaveError("Autosave failed. Is the dashboard still running?");
          showStatus();
          return {};
        });
    },
    [showChanged, showStatus, send],
  );

  useEffect(() => {
    const flush = () => putEdits(editsRef.current, true);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [putEdits]);

  useEffect(() => {
    const serialized = JSON.stringify(edits);
    const sameAsSaved = !autosaveUncertainRef.current && serialized === savedJsonRef.current;
    if (sameAsSaved || serialized === savingJsonRef.current || serialized === postingJsonRef.current) return;
    setSave((s) => (s.kind === "saved" || s.kind === "outdated" ? { kind: "idle" } : s));
    const timer = setTimeout(() => putEdits(edits, false), 500);
    return () => clearTimeout(timer);
  }, [edits, putEdits]);

  const editsJson = JSON.stringify(edits);
  const editStatus = editSaveStatus(savedJsonRef.current, editsJson, savingJsonRef.current, postingJsonRef.current, autosaveUncertainRef.current, pdfRejected);

  const saveForApply = useCallback(async () => {
    statusEpoch.current += 1;
    const epoch = statusEpoch.current;
    const publishStatus = (next: SaveState) => {
      if (ownsStatus(epoch, statusEpoch.current)) setSave(next);
    };
    const publishRejected = (rejected: boolean) => {
      if (ownsStatus(epoch, statusEpoch.current)) setPdfRejected(rejected);
    };
    publishStatus({ kind: "saving" });
    const sent = edits;
    const serialized = JSON.stringify(sent);
    // Save for apply writes this payload before it renders. Undo can put the
    // screen back while the request is still out, and the page-exit flush has
    // to see that payload or it will skip the restored edits.
    postingJsonRef.current = serialized;
    try {
      revRef.current += 1;
      const r = await send("POST", { op: "save", edits: sent, tab: tabRef.current, rev: revRef.current, revision: revisionRef.current });
      const body = (await r.json()) as { pdf?: string; indexed?: boolean; warnings?: string[]; error?: string; superseded?: boolean; revision?: string };
      if (body.revision) revisionRef.current = body.revision;
      const wrote = postWroteEdits(r.status, body.superseded === true, body.error);
      // Drop the in-flight Save for apply before the follow-up PUT. Otherwise
      // the same payload looks like it is already on the wire and is skipped.
      if (postingJsonRef.current === serialized) postingJsonRef.current = null;
      if (wrote) {
        savedJsonRef.current = serialized;
        autosaveUncertainRef.current = false;
        setAutosaveError(null);
      }
      if (body.error === "changed") {
        showChanged();
        publishStatus({ kind: "idle" });
        return;
      }
      if (shouldPutAfterPost(wrote, serialized, JSON.stringify(editsRef.current))) putEdits(editsRef.current, false);
      if (body.superseded) {
        publishStatus({ kind: "failed", error: "A newer edit was saved while this one was sending. Save again to export the latest." });
        return;
      }
      if (!r.ok || !body.pdf) {
        publishRejected(true);
        publishStatus({ kind: "failed", error: SAVE_ERRORS[body.error ?? ""] ?? body.error ?? "Saving failed." });
      } else if (latestEdits.current !== sent) {
        publishRejected(false);
        publishStatus({ kind: "outdated", pdf: body.pdf });
      } else {
        publishRejected(false);
        publishStatus({ kind: "saved", pdf: body.pdf, indexed: body.indexed === true, warnings: body.warnings ?? [] });
      }
    } catch {
      // The response never arrived. The server may already have stored this
      // payload. Send the screen even when it still matches that payload, so a
      // later undo is measured against the write that may have landed.
      putEdits(editsRef.current, true);
      if (postingJsonRef.current === serialized) postingJsonRef.current = null;
      publishStatus({ kind: "failed", error: "Saving failed. Is the dashboard still running?" });
    }
  }, [edits, putEdits, send, showChanged]);

  useEffect(() => {
    const undoShortcut = (event: KeyboardEvent) => {
      if (!isStudioUndoKey(event)) return;
      const target = event.target;
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || (target instanceof HTMLElement && target.isContentEditable)) return;
      event.preventDefault();
      undo();
    };
    window.addEventListener("keydown", undoShortcut);
    return () => window.removeEventListener("keydown", undoShortcut);
  }, [undo]);

  const resetStudio = useCallback(() => {
    statusEpoch.current += 1;
    const epoch = statusEpoch.current;
    recordEdit({ type: "reset" });
    setSave({ kind: "idle" });
    // The PDF changes only after the cleared edits are stored, and only while
    // they are still the stored ones. Another tab's save in between stops it.
    const cleared = putEdits(editsRef.current, false, true);
    const restore = cleared.then(({ revision }) => {
      if (!revision) throw new Error("the cleared edits were not stored");
      return { op: "restore-full-pdf", tab: tabRef.current, revision };
    });
    void send("POST", restore).then(async (r) => {
      if (!ownsStatus(epoch, statusEpoch.current)) return;
      const body = (await r.json().catch(() => ({}))) as { restored?: boolean; reason?: string; error?: string };
      if (!ownsStatus(epoch, statusEpoch.current)) return;
      if (body.error === "changed") {
        showChanged();
        return;
      }
      if (!r.ok) throw new Error("restore-full-pdf failed");
      if (body.reason === "missing") {
        setSave({ kind: "failed", error: "Reset cleared the preview. Apply still has the shortened PDF, because the full PDF is not on disk." });
        return;
      }
      setPdfRejected(false);
      setSave({ kind: "idle" });
    }).catch(async () => {
      const refused = (await cleared).error === "changed"; // that notice is already up
      if (refused || !ownsStatus(epoch, statusEpoch.current)) return;
      setSave({ kind: "failed", error: "Reset cleared the preview. Apply may still have the shortened PDF." });
    });
  }, [putEdits, recordEdit, send, showChanged]);

  const changed = doc.sections.flatMap((s) => s.items.flatMap((i) => i.bullets)).filter((b) => b.change !== "same").length;
  const pdfHref = `/api/cv-pdf?n=${encodeURIComponent(data.reportNum)}`;

  return (
    <>
      <header className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-faint">CV Studio</p>
          <h1 className="mt-1 font-display text-3xl tracking-tight text-landing">{data.company}</h1>
          <p className="mt-1 text-sm text-muted">
            {changed} {changed === 1 ? "change" : "changes"} from your base CV. Review each one, then save the version you will send.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Length" value={edits.preset.length} options={[["full", "Full"], ["one-page", "One page"]]} onChange={(v) => recordEdit({ type: "preset", preset: { length: v as "full" | "one-page" } })} />
          <Segmented label="Tone" value={edits.preset.tone} options={[["tailored", "Tailored"], ["conservative", "Conservative"]]} onChange={(v) => recordEdit({ type: "preset", preset: { tone: v as "tailored" | "conservative" } })} />
          <button type="button" onClick={undo} disabled={!canUndo} className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs text-muted transition-colors hover:border-brand/40 hover:text-brand-text disabled:opacity-40">
            <Undo2 className="size-3.5" /> Undo
          </button>
          <button type="button" onClick={resetStudio} className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs text-muted transition-colors hover:border-brand/40 hover:text-brand-text">
            <RotateCcw className="size-3.5" /> Reset
          </button>
          <p role="status" className="text-xs text-muted">{editStatus}</p>
          <button
            onClick={saveForApply}
            disabled={save.kind === "saving"}
            className="inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-1.5 text-sm font-medium text-brand-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {save.kind === "saving" ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Save for apply
          </button>
        </div>
      </header>

      {data.stale && (
        <Notice tone="warn">
          {data.unmatched === undefined
            ? "This CV was regenerated since your last visit, so earlier edits were cleared."
            : data.unmatched.length
              ? `This CV was regenerated since your last visit. Edits that still matched were kept; these could not be matched: ${data.unmatched.join("; ")}`
              : "This CV was regenerated since your last visit. Earlier edits were carried over where they still match."}
        </Notice>
      )}
      {!data.hasBase && <Notice tone="warn">No cv.md found, so changes cannot be compared with your base CV.</Notice>}
      {save.kind === "saved" && (
        <Notice tone={save.indexed ? "ok" : "warn"}>
          {save.indexed ? (
            <>
              Saved. Apply now uploads this version.{" "}
              <a href={pdfHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium underline">
                <FileText className="size-3.5" /> Open {save.pdf}
              </a>{" "}
              <CvPdfFileActions viewHref={pdfHref} className="inline-flex items-center gap-1 font-medium underline" />
            </>
          ) : (
            <>Saved {save.pdf}, but data/pdf-index.tsv was not updated, so Apply still uploads the earlier PDF.</>
          )}
          {save.warnings.filter((w) => !/cv-facts\.json/.test(w)).map((w) => (
            <span key={w} className="mt-1 block text-xs opacity-80">{w}</span>
          ))}
        </Notice>
      )}
      {save.kind === "outdated" && (
        <Notice tone="warn">Saved {save.pdf} from the CV as it was when you clicked Save. You changed it since, so Save for apply again before you apply.</Notice>
      )}
      {save.kind === "failed" && <Notice tone="error">{save.error}</Notice>}
      {autosaveError && <Notice tone="error">{autosaveError}</Notice>}

      <StudioLayout
        editor={
          <>
            <CoverageMeter coverage={resolved.coverage} dropped={dropped} />
            {arrange(doc.sections, edits.order.root).map((s, k, all) => (
              <SectionCard key={s.id} n={n} section={s} edits={edits} hidden={resolved.view.hidden} dispatch={recordEdit} siblings={all.map((x) => x.id)} first={k === 0} last={k === all.length - 1} />
            ))}
          </>
        }
        html={html}
        reference={reference}
      />
    </>
  );
}

const WIDE = "(min-width: 64rem)";
const subscribeWide = (onChange: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

/**
 * Editor and reference side by side from the lg breakpoint. Below it one shows
 * at a time, picked with the Edit CV / Reference switch, and the page estimate
 * sits beside the switch so it stays in view while editing. The view only
 * changes what is shown: the editor and every reference panel stay mounted, so
 * an unsaved edit, the undo history and the preview survive a switch.
 */
function StudioLayout({ editor, html, reference }: { editor: ReactNode; html: string; reference: StudioReference }) {
  const [view, setView] = useState<"edit" | "reference">("edit");
  const [pages, setPages] = useState<number | null>(null);
  const wide = useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE).matches, () => true);
  // Out of sight, not display:none, so the preview keeps measuring pages.
  const referenceAway = !wide && view === "edit";
  return (
    <>
      <div className="mt-5 flex flex-wrap items-center gap-3 lg:hidden">
        <div role="group" aria-label="Studio view" className="inline-flex rounded-full border border-border bg-surface/70 p-0.5">
          {([["edit", "Edit CV"], ["reference", "Reference"]] as const).map(([v, text]) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => setView(v)}
              className={cn(
                "min-h-[40px] rounded-full px-4 text-sm font-medium transition-colors motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand",
                view === v ? "bg-brand text-brand-foreground" : "text-muted hover:text-foreground",
              )}
            >
              {text}
            </button>
          ))}
        </div>
        {view === "edit" && pages !== null && <PageEstimate pages={pages} testId="studio-page-estimate-narrow" />}
      </div>
      <div className="relative mt-5 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
        <section aria-label="CV editor" className={cn("min-w-0 space-y-4", view === "reference" && "max-lg:hidden")}>
          {editor}
        </section>
        <div
          inert={referenceAway}
          aria-hidden={referenceAway || undefined}
          className={cn("min-w-0 lg:sticky lg:top-4 lg:self-start", referenceAway && "pointer-events-none absolute inset-x-0 top-0 h-0 overflow-hidden")}
        >
          <ReferencePanel html={html} jd={reference.jd} report={reference.report} pages={pages} onPages={setPages} />
        </div>
      </div>
    </>
  );
}

function Segmented({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-full border border-border p-0.5">
      {options.map(([v, text]) => (
        <button
          key={v}
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cn("rounded-full px-3 py-1 text-xs transition-colors", value === v ? "bg-brand-soft font-medium text-brand-text" : "text-muted hover:text-foreground")}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Notice({ tone, children }: { tone: "ok" | "warn" | "error"; children: React.ReactNode }) {
  const styles = {
    ok: "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
    warn: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
    error: "border-red-500/40 bg-red-500/10 text-red-800 dark:text-red-300",
  }[tone];
  return <div role={tone === "error" ? "alert" : "status"} className={cn("mt-4 rounded-xl border px-4 py-2.5 text-sm", styles)}>{children}</div>;
}
