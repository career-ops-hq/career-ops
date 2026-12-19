"use client";

import Link from "next/link";
import { ArrowRight, Loader2 } from "lucide-react";
import { useStartApply } from "@/components/apply-button";
import { ApplyResolveDialog } from "@/components/apply/apply-resolve-dialog";
import { applyDestination } from "@/lib/apply-destination.mjs";
import { useT } from "@/components/i18n-provider";

export function ApplyNext({
  n,
  company,
  score,
  pdfOnDisk,
  postingUrl,
}: {
  n: string;
  company: string;
  score: string;
  pdfOnDisk: boolean;
  postingUrl: string;
}) {
  const { start, resolving, choice, choose, dismiss, error } = useStartApply();
  const t = useT();
  const dest = applyDestination({ n, pdfOnDisk, postingUrl, alreadyOnReport: false });
  if (dest.kind !== "apply") {
    return (
      <div className="mb-3 max-w-xl">
        <p className="text-sm text-muted">
          {company}. {dest.message}
        </p>
        {dest.nextHref && dest.nextLabel && (
          <Link href={dest.nextHref} className="mt-1 inline-flex text-sm font-medium text-brand-text hover:underline">
            {dest.nextLabel}
          </Link>
        )}
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => void start(dest, company)}
        disabled={resolving}
        className="mb-3 inline-flex items-center gap-2 rounded-full bg-brand px-4 py-2 text-sm font-medium text-brand-foreground transition hover:bg-brand-200 disabled:opacity-70 max-sm:min-h-[44px]"
      >
        {resolving ? (
          <>
            <Loader2 className="size-4 animate-spin" /> {t("Finding the form…")}
          </>
        ) : (
          <>
            Apply next · {company} {score} <ArrowRight className="size-4" />
          </>
        )}
      </button>

      {error && !choice && <p className="mb-3 text-xs text-rose-400">{error}</p>}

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
