"use client";

import type { ExploreFilters } from "@/lib/explore";
import { emptyListDefaults } from "@/lib/portals-filter-defaults.mjs";
import { PORTALS_DEFAULTS_LABEL, PORTALS_FILE_LINK } from "@/lib/schedule-label.mjs";

export type PortalsFilterValues = {
  positive: string[];
  negative: string[];
  negativeFull: string[];
  allow: string[];
  block: string[];
  blockHard: string[];
  alwaysAllow: string[];
};

type DefaultRow = { field: string; label: string; values: string[] };

/**
 * The lists the schedule form leaves empty, with the read-only portals.yml
 * values the scan will use instead (#10742). Adding a chip to a field makes
 * that list non-empty, so its row goes away and the form sends the user's own
 * list as before.
 */
export function PortalsFilterDefaults({
  filters,
  defaults,
  engine,
  fileHref = "/api/portals/file",
}: {
  filters: ExploreFilters;
  defaults: PortalsFilterValues | null;
  engine: string;
  fileHref?: string;
}) {
  const rows = emptyListDefaults(filters, defaults, engine) as DefaultRow[];
  if (!rows.length) return null;
  return (
    <div className="mt-3 rounded-xl border border-dashed border-border bg-surface/40 p-3" data-portals-filter-defaults>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-faint">{PORTALS_DEFAULTS_LABEL}</p>
        <a href={fileHref} target="_blank" rel="noreferrer" className="text-[11px] text-brand-text underline">
          {PORTALS_FILE_LINK}
        </a>
      </div>
      <dl className="space-y-2">
        {rows.map((row) => (
          <div key={row.field}>
            <dt className="mb-1 text-[12px] font-medium text-foreground">{row.label}</dt>
            <dd className="flex flex-wrap gap-1.5">
              {row.values.map((value) => (
                <span key={value} className="rounded-full border border-border px-2 py-0.5 text-[11.5px] text-muted">
                  {value}
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
