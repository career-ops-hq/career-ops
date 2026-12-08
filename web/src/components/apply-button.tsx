"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Send } from "lucide-react";
import { useApply } from "@/components/apply/apply-provider";
import {
  ApplyResolveDialog,
  type ApplyCandidate,
  type ApplyResolveChoice,
} from "@/components/apply/apply-resolve-dialog";
import { applyDestination, applyOpenArgs } from "@/lib/apply-destination.mjs";
import { useT } from "@/components/i18n-provider";

type ResolveResponse = {
  status?: "resolved" | "ambiguous" | "unresolved";
  applyUrl?: string | null;
  reason?: string;
  writeError?: string;
  candidates?: ApplyCandidate[];
  error?: string;
};

type ApplyDest = Extract<ReturnType<typeof applyDestination>, { kind: "apply" }>;

export function useStartApply() {
  const router = useRouter();
  const apply = useApply();
  const t = useT();
  const pendingRef = useRef<{ dest: ApplyDest; company: string } | null>(null);
  const genRef = useRef(0);
  const [resolving, setResolving] = useState(false);
  const [choice, setChoice] = useState<ApplyResolveChoice | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      genRef.current += 1;
    };
  }, []);

  const openDest = (dest: ApplyDest, company: string, notice?: string) => {
    // usePathname() drops the query and hash. The list filter and the row anchor live there.
    const { pathname, search, hash } = window.location;
    const args = applyOpenArgs({ dest, company, from: `${pathname}${search}${hash}`, notice });
    if (!args) return;
    apply.open(args.url, args.opts);
    router.push(args.href);
  };

  const start = async (dest: ReturnType<typeof applyDestination>, company: string) => {
    if (dest.kind !== "apply") return;
    const gen = ++genRef.current;
    pendingRef.current = { dest, company };
    setResolving(true);
    setError(null);
    try {
      const res = await fetch("/api/apply/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ n: dest.n, postingUrl: dest.url }),
      });
      const j = (await res.json().catch(() => ({}))) as ResolveResponse;
      if (gen !== genRef.current) return;
      if (!res.ok || j.error) {
        setError(typeof j.error === "string" ? j.error : t("Could not work out where to apply."));
        openDest(dest, company);
        return;
      }
      if (j.status === "resolved" && j.applyUrl) {
        const notice = j.writeError
          ? t("Opened the application form, but could not save the link to the report.")
          : undefined;
        openDest({ ...dest, url: j.applyUrl }, company, notice);
        return;
      }
      setChoice({
        status: j.status === "ambiguous" ? "ambiguous" : "unresolved",
        reason: j.reason,
        candidates: j.candidates,
        postingUrl: dest.url,
      });
    } catch {
      if (gen !== genRef.current) return;
      setError(t("Could not work out where to apply."));
      openDest(dest, company);
    } finally {
      if (gen === genRef.current) setResolving(false);
    }
  };

  const choose = async (url: string) => {
    const pending = pendingRef.current;
    if (!pending) return;
    const gen = ++genRef.current;
    setResolving(true);
    setError(null);
    try {
      const res = await fetch("/api/apply/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ n: pending.dest.n, pick: url }),
      });
      const j = (await res.json().catch(() => ({}))) as ResolveResponse;
      if (gen !== genRef.current) return;
      if (!res.ok || j.error) {
        setError(typeof j.error === "string" ? j.error : t("Could not save that link."));
        return;
      }
      setChoice(null);
      openDest({ ...pending.dest, url }, pending.company);
    } catch {
      if (gen !== genRef.current) return;
      setError(t("Could not save that link."));
    } finally {
      if (gen === genRef.current) setResolving(false);
    }
  };

  const dismiss = () => {
    genRef.current += 1;
    setResolving(false);
    setChoice(null);
    setError(null);
  };

  return { start, resolving, choice, choose, dismiss, error };
}

export function ApplyButton({
  n,
  url,
  company,
  pdfReady,
  quiet = false,
  alreadyOnReport = true,
}: {
  n: string;
  url?: string;
  company: string;
  pdfReady: boolean;
  quiet?: boolean;
  alreadyOnReport?: boolean;
}) {
  const { start, resolving, choice, choose, dismiss, error } = useStartApply();
  const t = useT();
  const dest = applyDestination({ n, pdfOnDisk: pdfReady, postingUrl: url, alreadyOnReport });

  if (dest.kind !== "apply") {
    return (
      <span className="inline-flex max-w-sm flex-col items-start gap-0.5">
        <span className="text-xs text-muted">{dest.message}</span>
        {dest.nextHref && dest.nextLabel && (
          <Link href={dest.nextHref} className="text-xs font-medium text-brand-text hover:underline">
            {dest.nextLabel}
          </Link>
        )}
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => void start(dest, company)}
        disabled={resolving}
        className={
          quiet
            ? "inline-flex items-center justify-center gap-1.5 rounded-full border border-border bg-transparent px-3.5 py-1 text-xs font-medium text-muted transition-colors hover:border-foreground/20 hover:text-foreground disabled:opacity-70 max-sm:min-h-[44px]"
            : "inline-flex items-center justify-center gap-1.5 rounded-full bg-brand px-3.5 py-1 text-xs font-medium text-brand-foreground shadow-sm transition-colors hover:bg-brand-200 disabled:opacity-70 max-sm:min-h-[44px]"
        }
        title={
          quiet
            ? t("Below the apply line or flagged caution. Opens the form pre-filled. You review and submit it yourself.")
            : t("Opens the form pre-filled. You review and submit it yourself.")
        }
      >
        {resolving ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}{" "}
        {resolving ? t("Finding the form…") : t("Apply")}
      </button>

      {error && !choice && <span className="ml-2 text-xs text-rose-400">{error}</span>}

      {choice && (
        <ApplyResolveDialog
          n={n}
          choice={choice}
          resolving={resolving}
          error={error}
          onChoose={(picked) => void choose(picked)}
          onDismiss={dismiss}
        />
      )}
    </>
  );
}
