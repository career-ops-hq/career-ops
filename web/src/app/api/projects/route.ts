import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { runCoreCli } from "@/lib/core-cli";
import { readJsonObject } from "@/lib/json-body";
import {
  formatProjectDigestEntry,
  hasDigestHeadingSeparator,
  parseArticleDigestProjects,
  projectDedupKey,
  validateProjectRecords,
} from "@/lib/projects-digest.mjs";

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

function getDigestPath(root: string): string {
  const override = process.env.CAREER_OPS_ARTICLE_DIGEST?.trim();
  return override ? path.resolve(root, override) : path.join(root, "article-digest.md");
}

export async function GET() {
  const digestPath = getDigestPath(careerOpsRoot());
  let raw: string;
  try {
    raw = fs.readFileSync(digestPath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return Response.json({ projects: [] });
    }
    console.error("GET /api/projects read failed", err);
    return Response.json({ error: "Failed to read article-digest.md" }, { status: 500 });
  }

  const parsed = parseArticleDigestProjects(raw);
  const checked = validateProjectRecords(parsed);
  if (!checked.ok) {
    return Response.json({ error: checked.error }, { status: 500 });
  }
  return Response.json({ projects: checked.projects });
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
  if (!name || /[\r\n\u2028\u2029]/.test(name)) {
    return Response.json({ error: "Project name is required and must be a single line" }, { status: 400 });
  }
  const targetKey = projectDedupKey(name);
  if (!targetKey) {
    return Response.json({ error: "Project name must contain at least one letter or digit" }, { status: 400 });
  }
  if (hasDigestHeadingSeparator(name)) {
    return Response.json(
      { error: 'Project name cannot contain spaces around hyphens or dashes (" - ", " -- ", " — ")' },
      { status: 400 },
    );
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

  if (
    body.skills !== undefined &&
    typeof body.skills !== "string" &&
    (!Array.isArray(body.skills) || body.skills.some((s) => typeof s !== "string"))
  ) {
    return Response.json({ error: "Skills must be a comma-separated string or array of strings" }, { status: 400 });
  }

  if (Array.isArray(body.skills) && body.skills.some((s) => (s as string).includes(","))) {
    return Response.json({ error: "Individual skill entries cannot contain commas" }, { status: 400 });
  }

  const description = typeof body.description === "string" ? body.description.trim() : "";
  const metrics = typeof body.metrics === "string" ? body.metrics.trim() : "";
  const skills = Array.isArray(body.skills)
    ? body.skills.map((s) => (s as string).trim()).filter(Boolean)
    : typeof body.skills === "string"
      ? body.skills.split(",").map((s) => s.trim()).filter(Boolean)
      : [];

  const entry = formatProjectDigestEntry({
    name,
    description,
    skills,
    metrics,
    link: validatedLink,
  });

  const digestPath = getDigestPath(careerOpsRoot());

  try {
    const cliResult = await runCoreCli("add-entry", ["--stdin"], {
      env: { CAREER_OPS_ARTICLE_DIGEST: digestPath },
      input: JSON.stringify({
        articleDigest: {
          dedupKey: name,
          entry,
        },
      }),
    });

    if (cliResult.timedOut) {
      return Response.json({ error: "Timed out saving project to article-digest.md" }, { status: 504 });
    }
    if (cliResult.code !== 0) {
      console.error("add-entry CLI failed:", cliResult.stderr || `exit ${cliResult.code}`);
      return Response.json({ error: cliResult.stderr.trim() || "Failed to save project" }, { status: 500 });
    }

    const cliJson = JSON.parse(cliResult.stdout) as { articleDigest?: { status?: string } };
    if (cliJson.articleDigest?.status === "duplicate") {
      return Response.json(
        { error: `A project named "${name}" already exists in article-digest.md` },
        { status: 409 },
      );
    }

    const projects = parseArticleDigestProjects(fs.readFileSync(digestPath, "utf8"));
    const created = projects.find((project) => projectDedupKey(project.name) === targetKey);
    if (!created) {
      return Response.json({ error: "Saved project could not be read back from article-digest.md" }, { status: 500 });
    }
    return Response.json({ success: true, project: created });
  } catch (err) {
    console.error("POST /api/projects failed", err);
    return Response.json({ error: "Failed to save project" }, { status: 500 });
  }
}
