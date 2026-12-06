import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type ProjectItem = {
  id: string;
  name: string;
  description: string;
  skills: string[];
  metrics: string;
  link?: string;
};

function readProjects(projectsPath: string): { ok: true; projects: ProjectItem[] } | { ok: false; error: string } {
  if (!fs.existsSync(projectsPath)) return { ok: true, projects: [] };
  let raw: string;
  try {
    raw = fs.readFileSync(projectsPath, "utf8");
  } catch {
    return { ok: false, error: "Failed to read projects.json" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Failed to parse projects.json" };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: "projects.json format is invalid (not an array)" };
  }
  return { ok: true, projects: parsed as ProjectItem[] };
}

export async function GET() {
  const projectsPath = path.join(careerOpsRoot(), "data", "projects.json");
  const read = readProjects(projectsPath);
  if (!read.ok) {
    return Response.json({ error: read.error }, { status: 500 });
  }
  return Response.json({ projects: read.projects });
}

export async function POST(req: Request) {
  const body = await readJsonObject<{
    name?: unknown;
    description?: unknown;
    skills?: unknown;
    metrics?: unknown;
    link?: unknown;
  }>(req);
  if (!body) {
    return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) {
    return Response.json({ error: "Project name is required" }, { status: 400 });
  }

  let validatedLink = "";
  if (typeof body.link === "string" && body.link.trim()) {
    try {
      const u = new URL(body.link.trim());
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return Response.json({ error: "Link must use http: or https: protocol" }, { status: 400 });
      }
      validatedLink = u.href;
    } catch {
      return Response.json({ error: "Invalid URL format for project link" }, { status: 400 });
    }
  } else if (body.link !== undefined && body.link !== "") {
    return Response.json({ error: "Invalid link value" }, { status: 400 });
  }

  const description = typeof body.description === "string" ? body.description.trim() : "";
  const metrics = typeof body.metrics === "string" ? body.metrics.trim() : "";
  const skills = Array.isArray(body.skills)
    ? body.skills.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(Boolean)
    : typeof body.skills === "string"
      ? body.skills.split(",").map((s) => s.trim()).filter(Boolean)
      : [];

  try {
    const targetPath = resolveUserFileWriteTarget(path.join(careerOpsRoot(), "data", "projects.json"));
    const read = readProjects(targetPath);
    if (!read.ok) {
      return Response.json({ error: read.error }, { status: 500 });
    }

    const newProject: ProjectItem = {
      id: `proj-${Date.now()}`,
      name,
      description,
      skills,
      metrics,
      link: validatedLink || undefined,
    };

    const next = [newProject, ...read.projects];
    atomicWrite(targetPath, JSON.stringify(next, null, 2));

    return Response.json({ success: true, project: newProject });
  } catch (err) {
    console.error("POST /api/projects failed", err);
    return Response.json({ error: "Failed to save project" }, { status: 500 });
  }
}
