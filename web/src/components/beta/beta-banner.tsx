"use client";

import { useEffect, useRef, useState } from "react";
import { Bug, X, ShieldCheck, ThumbsUp, Search, Loader2 } from "lucide-react";
import { collect, fingerprint, issueBody, issueUrl, type Diag } from "@/lib/report/report";
import { searchIssues } from "@/lib/beta/issue-search.mjs";
import { Modal } from "@/components/ui/modal";
import { OPEN_REPORT_BUG_EVENT } from "@/lib/report-bug-event";
import "@/lib/report/logbuf"; // install the client error ring-buffer (side-effect)

type SimilarIssue = { number: number; title: string; url: string };

// Dupe-deflection at write (the maintainer's #1 triage cost): search open
// issues client-side via GitHub's public search API — no key, no server of
// ours. The search itself lives in lib/beta/issue-search.mjs, which returns
// null when it could NOT run rather than folding that into an empty array —
// see that file for the two days of silent false negatives that cost us.
const REPO = "career-ops-hq/career-ops";
const findSimilar = (q: string) => searchIssues(q, REPO, fetch);

// Beta/RC differentiator: a small version+channel pill (only on a pre-release
// channel) + a one-click "Report a bug" that opens a PRE-FILLED GitHub issue. No
// telemetry to any server (local-first / firewall) — the user reviews the exact,
// PII-scrubbed payload (preview-then-confirm) and clicks to open the issue himself.
export function BetaBanner() {
  const [meta, setMeta] = useState<{ version: string; channel: string; sha: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [desc, setDesc] = useState("");
  const [diag, setDiag] = useState<Diag | null>(null);
  const [similar, setSimilar] = useState<SimilarIssue[]>([]);
  const [searching, setSearching] = useState(false);
  // Distinct from "similar is empty": one means we looked and found nothing,
  // the other means we could not look. Merging them is the bug this fixes.
  const [searchFailed, setSearchFailed] = useState(false);
  const descRef = useRef<HTMLTextAreaElement>(null);

  // Text search is behind an EXPLICIT click, never as-you-type: the user's
  // words (which can name a company) must not reach api.github.com at keystroke
  // time — that would break the banner's "nothing is sent until you click"
  // pledge, and scrub() is a path/secret scrubber, not a free-text one, so it
  // could not remove the company name anyway. The click IS the consent.
  const checkExisting = async () => {
    const words = desc.trim().split(/\s+/).slice(0, 6).join(" ");
    if (!words) return;
    setSearching(true);
    setSearchFailed(false);
    const found = await findSimilar(`label:web-alpha ${words}`);
    setSearching(false);
    // The user ASKED this question, so the user gets an answer — including
    // "I could not check". Returning the button to its resting state on a
    // failed search made it look like a successful search that found nothing.
    if (found === null) {
      setSearchFailed(true);
      return;
    }
    if (found.length) setSimilar(found);
  };

  // Phones reach "Report a bug" from the menu: the html flag reveals that entry
  // only on a pre-release channel, and the event opens the report from there.
  const openRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!meta) return;
    document.documentElement.dataset.prerelease = "1";
    const onOpen = () => openRef.current();
    window.addEventListener(OPEN_REPORT_BUG_EVENT, onOpen);
    return () => {
      delete document.documentElement.dataset.prerelease;
      window.removeEventListener(OPEN_REPORT_BUG_EVENT, onOpen);
    };
  }, [meta]);

  useEffect(() => {
    fetch("/api/version")
      .then((r) => r.json())
      .then((d) => {
        if (d?.channel && d.channel !== "stable") setMeta(d);
      })
      .catch(() => {});
  }, []);

  // Collecting diagnostics can take a moment: the button shows a spinner
  // meanwhile so it never reads as dead, and the dialog opens with its text box
  // ready to take focus.
  const [collecting, setCollecting] = useState(false);
  const openReport = async () => {
    if (collecting) return;
    setCollecting(true);
    let d: Diag;
    try {
      d = await collect();
    } finally {
      setCollecting(false);
    }
    setDiag(d);
    setOpen(true);
    // One exact-match search by fingerprint: same bug already filed → the
    // strongest dedupe signal, shown before the user types a word.
    // Fired without the user asking, so a failure here stays silent: an error
    // about a question nobody asked is noise. The explicit "check existing"
    // button below is where a failure has to be visible.
    findSimilar(`in:body "${fingerprint(d)}"`).then((found) => {
      if (found?.length) setSimilar(found);
    });
  };

  openRef.current = openReport;

  if (!meta) return null;

  return (
    <>
      <aside aria-label="Pre-release build" className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-40 flex max-md:hidden [@media(max-height:449px)]:hidden items-center gap-2 rounded-full border border-brand/30 bg-surface/95 px-3 py-1.5 text-xs shadow-lg max-sm:px-1.5 max-sm:py-0.5 md:w-[13.5rem] md:min-w-0 md:max-w-[13.5rem] md:flex-wrap">
        <span className="flex items-center gap-1.5 font-medium text-brand-text max-sm:sr-only [@media(max-height:800px)]:sr-only">
          <span className="size-1.5 rounded-full bg-brand motion-safe:animate-pulse" /> {meta.version} · {meta.channel}
        </span>
        {meta.sha && <span className="hidden font-mono text-faint sm:inline">{meta.sha}</span>}
        <button onClick={openReport} className="ml-1 inline-flex items-center justify-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 font-medium text-brand-text transition-colors hover:bg-brand/15 max-sm:ml-0 max-sm:min-h-[44px] max-sm:min-w-[44px] [@media(pointer:coarse)]:min-h-[44px]">
          {collecting ? <Loader2 className="size-3 animate-spin max-sm:size-4" /> : <Bug className="size-3 max-sm:size-4" />} <span className="max-sm:sr-only [@media(max-height:500px)]:sr-only">Report a bug</span>
        </button>
      </aside>

      {open && diag && (
        <Modal
          isOpen
          onClose={() => setOpen(false)}
          labelledBy="bug-report-title"
          initialFocusRef={descRef}
          overlayClassName="z-[96] bg-black/60"
          panelClassName="max-w-lg bg-[var(--bg)] p-5"
        >
            <div className="mb-3 flex items-center gap-2">
              <Bug className="size-4 text-brand-text" />
              <h2 id="bug-report-title" className="text-sm font-semibold text-foreground">Report a bug · {diag.channel}</h2>
              <button onClick={() => setOpen(false)} aria-label="Close" className="ml-auto text-faint transition-colors hover:text-foreground">
                <X className="size-4" />
              </button>
            </div>
            <textarea
              ref={descRef}
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              rows={4}
              placeholder="What were you doing, and what went wrong?"
              className="w-full resize-none rounded-lg border border-border bg-surface/60 px-3 py-2 text-sm outline-none transition focus:border-brand/50 focus:ring-2 focus:ring-brand/20"
            />
            {desc.trim().split(/\s+/).length >= 3 && (
              <button
                onClick={checkExisting}
                disabled={searching}
                className="mt-2 inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-brand-text disabled:opacity-60"
              >
                {searching ? <Loader2 className="size-3 animate-spin" /> : <Search className="size-3" />} Check for existing reports first
              </button>
            )}
            {searchFailed && (
              // Says what to DO, not just what broke: the whole point of the
              // check is to spare a duplicate, and if we cannot run it the
              // right move is to file anyway rather than to stall.
              <p className="mt-2 text-xs text-muted">
                Couldn&apos;t reach GitHub to check — file it anyway, a duplicate is cheaper than a lost report.
              </p>
            )}
            <details className="mt-3 rounded-lg border border-border bg-surface/40">
              <summary className="cursor-pointer select-none px-3 py-2 text-xs font-medium text-muted">Exactly what gets attached — review before sending ↓</summary>
              <pre className="max-h-52 overflow-auto whitespace-pre-wrap border-t border-border px-3 py-2 font-mono text-[11px] leading-relaxed text-muted">{issueBody(diag, desc)}</pre>
            </details>
            {similar.length > 0 && (
              <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                <p className="text-xs font-medium text-amber-800 dark:text-amber-400">Already reported? A 👍 on an existing issue beats a duplicate:</p>
                <ul className="mt-1.5 space-y-1">
                  {similar.map((s) => (
                    <li key={s.number}>
                      <a href={s.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs text-foreground underline-offset-2 transition-colors hover:text-brand-text hover:underline">
                        <ThumbsUp className="size-3 shrink-0 text-amber-800 dark:text-amber-400" />
                        <span className="font-mono">#{s.number}</span> {s.title.slice(0, 60)}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="mt-2 flex items-start gap-1.5 text-[11px] text-faint">
              <ShieldCheck className="mt-px size-3.5 shrink-0 text-emerald-500" /> Opens a GitHub issue you confirm — your description is sent only when you click. To spot duplicates, an anonymous error fingerprint is searched against public issues when this opens. NEVER includes your CV, profile, application answers, or job URLs.
            </p>
            <div className="mt-4 sticky -bottom-5 -mx-5 -mb-5 border-t border-border/60 px-5 py-3 flex justify-end gap-2 bg-[var(--bg)]">
              <button onClick={() => setOpen(false)} className="rounded-full px-4 py-2 text-sm text-muted transition-colors hover:text-foreground">
                Cancel
              </button>
              <a
                href={issueUrl(diag, desc)}
                target="_blank"
                rel="noreferrer"
                onClick={() => setOpen(false)}
                className="inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-200"
              >
                <Bug className="size-4" /> Open GitHub issue
              </a>
            </div>
        </Modal>
      )}
    </>
  );
}
