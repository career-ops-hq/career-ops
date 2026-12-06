import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type PluginInfo = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  hooks: string[];
  requiredEnv: string[];
  configured: boolean;
};

export const KNOWN_PLUGINS: PluginInfo[] = [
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

function readEnabledPluginIds(configPath: string): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (!fs.existsSync(configPath)) return { ok: true, ids: [] };
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch {
    return { ok: false, error: "Failed to read plugins.json" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Failed to parse plugins.json" };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: "plugins.json is not an array" };
  }
  return { ok: true, ids: parsed.filter((id): id is string => typeof id === "string") };
}

export async function GET() {
  const root = careerOpsRoot();
  const enabledConfigPath = path.join(root, "config", "plugins.json");
  const read = readEnabledPluginIds(enabledConfigPath);
  if (!read.ok) {
    return Response.json({ error: read.error }, { status: 500 });
  }

  const plugins: PluginInfo[] = KNOWN_PLUGINS.map((p) => ({
    ...p,
    configured: p.requiredEnv.length === 0 || p.requiredEnv.every((k) => Boolean(process.env[k]?.trim())),
    enabled: read.ids.includes(p.id),
  }));

  return Response.json({ plugins });
}

export async function POST(req: Request) {
  const body = await readJsonObject<{ pluginId?: unknown; enabled?: unknown }>(req);
  if (!body) {
    return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  }

  const pluginId = typeof body.pluginId === "string" ? body.pluginId.trim() : "";
  if (!pluginId) {
    return Response.json({ error: "Plugin ID is required" }, { status: 400 });
  }
  if (!KNOWN_PLUGINS.some((p) => p.id === pluginId)) {
    return Response.json({ error: `Unknown plugin ID: ${pluginId}` }, { status: 400 });
  }
  if (typeof body.enabled !== "boolean") {
    return Response.json({ error: "enabled must be a boolean" }, { status: 400 });
  }

  try {
    const targetPath = resolveUserFileWriteTarget(path.join(careerOpsRoot(), "config", "plugins.json"));
    const read = readEnabledPluginIds(targetPath);
    if (!read.ok) {
      return Response.json({ error: read.error }, { status: 500 });
    }

    const enabledList = body.enabled
      ? (read.ids.includes(pluginId) ? read.ids : [...read.ids, pluginId])
      : read.ids.filter((id) => id !== pluginId);

    atomicWrite(targetPath, JSON.stringify(enabledList, null, 2));
    return Response.json({ success: true, enabledList });
  } catch (err) {
    console.error("POST /api/plugins failed", err);
    return Response.json({ error: "Failed to update plugin configuration" }, { status: 500 });
  }
}
