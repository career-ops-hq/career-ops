import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { loadYaml } from "@/lib/core/yaml-document.mjs";
import { careerOpsRoot, readApplications, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { coreProfileEnv, getProfilePath } from "@/lib/core/profile-path.mjs";
import { profileComp, readCompensation, withLocations } from "@/lib/comp.mjs";

export type CompFields = {
  comp_min: number | null;
  comp_max: number | null;
  comp_currency: string | null;
  comp_period: string | null;
  comp_type: string | null;
  comp_source: string | null;
  /** Core-normalised salary (tracker.mjs payForReport); absent on an older index. */
  salary_min?: number | null;
  salary_max?: number | null;
  salary_mid?: number | null;
  salary_currency?: string | null;
  salary_basis?: string | null;
  location?: string | null;
  /** The posting's own pay text (advertised_comp) and descriptive flags (wide_range, ote, ...). */
  comp_cited?: string | null;
  salary_flags?: string | null;
  /** First-class pay record (lib/pay-record.mjs); absent on an older index. */
  pay_source?: string | null;
  pay_raw?: string | null;
  pay_fx_rate?: number | null;
  pay_fx_date?: string | null;
  period_original?: string | null;
  pay_type?: string | null;
  /** Location of the band shown when the posting lists one band per location, and every band as JSON. */
  pay_location?: string | null;
  pay_bands?: string | null;
};

export type CompRow = CompFields & {
  id: number;
  date: string;
  company: string;
  role: string;
  score: string;
  status: string;
};

const QUERY_TIMEOUT_MS = 15_000;

/**
 * Tracker rows with their comp_* columns, from `tracker.mjs query --json`
 * (the applications.db index, resynced from applications.md by the query
 * itself). Never throws: an older core without the comp columns, or a failed
 * query, yields [] and the pages render without pay.
 */
export function readCompRows(): Promise<CompRow[]> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [rootScript("tracker"), "query", "--json"],
      { cwd: resolveCodeRoot(process.cwd(), process.env), env: coreProfileEnv(careerOpsRoot()), windowsHide: true, timeout: QUERY_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve([]);
        try {
          const rows = JSON.parse(stdout || "[]");
          resolve(Array.isArray(rows) ? withLocations(rows.filter((r) => r && "comp_source" in r), readApplications()) : []);
        } catch {
          resolve([]);
        }
      },
    );
  });
}

/** Comp target and floor from config/profile.yml `compensation`. */
export function readProfileComp(): ReturnType<typeof profileComp> & { error: string | null } {
  const { compensation, error } = readCompensation(() => loadYaml(fs.readFileSync(getProfilePath(careerOpsRoot()), "utf8")));
  return { ...profileComp(compensation), error };
}
