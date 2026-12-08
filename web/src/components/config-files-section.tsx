import path from "node:path";
import { careerOpsRoot, portalsConfigPath } from "@/lib/career-ops";
import { getProfilePath } from "@/lib/core/profile-path.mjs";
import { scheduledStorePath } from "@/lib/scheduled-runner-path.mjs";
import { careerOpsEnvFlags, FROM_ENV, readConfigFile } from "@/lib/config-files.mjs";
import { getT } from "@/lib/i18n/server";
import { configNode } from "@/lib/config-view.mjs";
import { ConfigValueView } from "@/components/config-value-view";

type Entry = { label: string; abs: string; format?: "yaml" | "json"; pick?: string };

// Settings that have no form of their own still decide what scans, plugins and
// scheduled runs do, so the page shows the files as read, secrets redacted.
export async function ConfigFilesSection() {
  const t = await getT();
  let root: string;
  try {
    root = careerOpsRoot();
  } catch {
    return null; // the proxy already shows the refused-data-root page
  }
  const entries: Entry[] = [
    { label: "config/profile.yml", abs: getProfilePath(root) },
    { label: "portals.yml", abs: portalsConfigPath(root) },
    { label: "config/plugins.yml", abs: path.join(root, "config", "plugins.yml") },
    { label: "config/privacy.yml", abs: process.env.CAREER_OPS_PRIVACY?.trim() ? path.resolve(root, process.env.CAREER_OPS_PRIVACY.trim()) : path.join(root, "config", "privacy.yml") },
    { label: "data/scheduled-jobs.json", abs: scheduledStorePath(root), format: "json", pick: "jobs" },
  ];
  const env = careerOpsEnvFlags();

  return (
    <div className="mx-auto max-w-2xl px-6 pb-10">
      <label className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted">
        {t("Configuration files")}
      </label>
      <p className="mb-3 text-sm text-muted">
        {t("Read-only view of the settings in your data folder. Keys, tokens, passwords and environment values are hidden.")}
      </p>
      <div className="space-y-2">
        {entries.map((e) => {
          const r = readConfigFile(root, e.abs, { format: e.format, pick: e.pick });
          return (
            <details key={e.label} className="rounded-xl border border-border bg-surface/30">
              <summary className="cursor-pointer px-4 py-2 font-mono text-sm">
                {e.label}
                <span className="ml-2 text-xs text-faint">
                  {r.status === "missing" && t("not created")}
                  {r.status === "outside" && t("outside your data folder, not shown")}
                  {r.status === "error" && t("cannot be read")}
                </span>
              </summary>
              {r.status === "ok" && (
                <div className="space-y-4 border-t border-border px-4 py-3">
                  <ConfigValueView node={configNode(r.doc)} />
                  <details className="rounded-xl border border-border bg-surface/30">
                    <summary className="cursor-pointer px-3 py-2 text-xs text-muted">{t("Raw YAML")}</summary>
                    <pre className="max-h-[32rem] overflow-auto border-t border-border px-3 py-2 text-xs">{r.text}</pre>
                  </details>
                </div>
              )}
              {r.status === "error" && <p className="border-t border-border px-4 py-3 text-xs text-muted">{r.error}</p>}
            </details>
          );
        })}
        <details className="rounded-xl border border-border bg-surface/30">
          <summary className="cursor-pointer px-4 py-2 font-mono text-sm">
            {t("Environment")}
            <span className="ml-2 text-xs text-faint">CAREER_OPS_*</span>
          </summary>
          <pre className="max-h-[32rem] overflow-auto border-t border-border px-4 py-3 text-xs">
            {env.length ? env.map((k) => `${k}: "${FROM_ENV}"`).join("\n") : t("none set")}
          </pre>
        </details>
      </div>
    </div>
  );
}
