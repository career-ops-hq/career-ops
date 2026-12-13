import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";
import { buildPluginStatuses, KNOWN_PLUGINS, readEnabledPluginIds } from "@/lib/plugins-config.mjs";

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

export { KNOWN_PLUGINS };

export async function GET() {
  const root = careerOpsRoot();
  const enabledConfigPath = path.join(root, "config", "plugins.json");
  const read = readEnabledPluginIds(enabledConfigPath);
  if (!read.ok) {
    return Response.json({ error: read.error }, { status: 500 });
  }

  const plugins: PluginInfo[] = buildPluginStatuses(read.ids, process.env);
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
