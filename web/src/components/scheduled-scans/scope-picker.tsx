"use client";

import type { ScanScope } from "@/lib/scheduled-jobs";
import { scanScopeDetail, scanScopeLabel } from "@/lib/schedule-label.mjs";

const SCOPES: ScanScope[] = ["broad", "no-web-search", "company-only"];

/** Search scope of a saved-company scan. Broad is the default. */
export function ScopePicker({ value, onChange }: { value: ScanScope; onChange: (scope: ScanScope) => void }) {
  return (
    <div>
      <span className="mb-1 block text-[13px] font-medium text-foreground">Search scope</span>
      <div role="radiogroup" aria-label="Search scope" className="flex flex-wrap gap-1.5">
        {SCOPES.map((scope) => (
          <button
            key={scope}
            type="button"
            role="radio"
            aria-checked={value === scope}
            onClick={() => onChange(scope)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              value === scope
                ? "border-brand bg-brand text-brand-foreground"
                : "border-border bg-surface-hover/60 text-muted hover:text-foreground"
            }`}
          >
            {scanScopeLabel(scope)}
          </button>
        ))}
      </div>
      <p className="mt-1 text-[11px] text-faint">{scanScopeDetail(value)}</p>
    </div>
  );
}
