"use client";

import { useId } from "react";
import type { ScanScope } from "@/lib/scheduled-jobs";
import { scanScopeDetail, scanScopeLabel } from "@/lib/schedule-label.mjs";

const SCOPES: ScanScope[] = ["broad", "no-web-search", "company-only"];

/** Search scope of a saved-company scan. Broad is the default. */
export function ScopePicker({ value, onChange }: { value: ScanScope; onChange: (scope: ScanScope) => void }) {
  const name = useId();
  return (
    <div>
      <span className="mb-1 block text-[13px] font-medium text-foreground">Search scope</span>
      <div role="radiogroup" aria-label="Search scope" className="flex flex-wrap gap-1.5">
        {SCOPES.map((scope) => (
          <label
            key={scope}
            className={`relative cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              value === scope
                ? "border-brand bg-brand text-brand-foreground"
                : "border-border bg-surface-hover/60 text-muted hover:text-foreground"
            }`}
          >
            <input type="radio" name={name} value={scope} checked={value === scope} onChange={() => onChange(scope)} className="sr-only" />
            {scanScopeLabel(scope)}
          </label>
        ))}
      </div>
      <p className="mt-1 text-[11px] text-faint">{scanScopeDetail(value)}</p>
    </div>
  );
}
