import fs from "node:fs";

export const KNOWN_PLUGINS = [
  {
    id: "gmail",
    name: "Gmail Integration",
    description: "Auto-sync inbound recruiter messages and interview invitations for reply-watch classification.",
    enabled: false,
    hooks: ["ingest", "reply-watch"],
    requiredEnv: ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN"],
    configured: false,
  },
  {
    id: "notion",
    name: "Notion Sync",
    description: "Export pipeline applications and evaluation reports to your personal Notion database.",
    enabled: false,
    hooks: ["export", "search"],
    requiredEnv: ["NOTION_ACCESS_TOKEN", "NOTION_PARENT_PAGE_ID"],
    configured: false,
  },
  {
    id: "apify",
    name: "Apify Web Scraper",
    description: "Cloud-scale job portal scraping for platforms requiring anti-bot bypassing.",
    enabled: false,
    hooks: ["provider", "scan"],
    requiredEnv: ["APIFY_TOKEN"],
    configured: false,
  },
  {
    id: "h1b-sponsor",
    name: "H1B Sponsor Radar",
    description: "Annotates discovered company job listings with historical USCIS H1B visa filing data.",
    enabled: false,
    hooks: ["ingest", "enrichment"],
    requiredEnv: [],
    configured: true,
  },
];

/**
 * Read enabled plugin IDs from `config/plugins.json`.
 * Only a missing file (`ENOENT`) resolves to an empty list; unreadable,
 * invalid JSON, or non-array contents return `{ ok: false, error }`.
 *
 * @param {string} configPath
 * @returns {{ ok: true; ids: string[] } | { ok: false; error: string }}
 */
export function readEnabledPluginIds(configPath) {
  let raw;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return { ok: true, ids: [] };
    }
    return { ok: false, error: "Failed to read plugins.json" };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Failed to parse plugins.json" };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: "plugins.json is not an array" };
  }
  return { ok: true, ids: parsed.filter((id) => typeof id === "string") };
}

/**
 * Compute plugin status objects from enabled IDs and environment variables
 * without ever exposing secret values.
 *
 * @param {readonly string[]} enabledIds
 * @param {Record<string, string | undefined>} [env]
 */
export function buildPluginStatuses(enabledIds, env = process.env) {
  return KNOWN_PLUGINS.map((p) => ({
    ...p,
    configured: p.requiredEnv.length === 0 || p.requiredEnv.every((k) => Boolean(env[k]?.trim())),
    enabled: enabledIds.includes(p.id),
  }));
}
