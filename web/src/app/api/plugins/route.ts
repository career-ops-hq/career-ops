import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";
import { listPluginStatuses, setPluginEnabledState } from "@/lib/plugins-config.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type PluginInfo = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  active: boolean;
  hooks: string[];
  requiredEnv: string[];
  missingEnv: string[];
  configured: boolean;
  approved: boolean;
  blockedReason: string | null;
};

export async function GET() {
  try {
    const result = await listPluginStatuses({ dataRoot: careerOpsRoot() });
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: result.status ?? 500 });
    }
    return Response.json({ plugins: result.plugins as PluginInfo[] });
  } catch (err) {
    console.error("GET /api/plugins failed", err);
    return Response.json({ error: "Failed to read plugin configuration" }, { status: 500 });
  }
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
  if (typeof body.enabled !== "boolean") {
    return Response.json({ error: "enabled must be a boolean" }, { status: 400 });
  }

  try {
    const dataRoot = careerOpsRoot();
    resolveUserFileWriteTarget(path.join(dataRoot, "config", "plugins.yml"));
    const result = await setPluginEnabledState({
      dataRoot,
      pluginId,
      enabled: body.enabled,
    });
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: result.status ?? 500 });
    }
    return Response.json({
      success: true,
      pluginId: result.pluginId,
      enabled: result.enabled,
    });
  } catch (err) {
    console.error("POST /api/plugins failed", err);
    return Response.json({ error: "Failed to update plugin configuration" }, { status: 500 });
  }
}
