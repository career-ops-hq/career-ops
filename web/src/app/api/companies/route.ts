import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, readApplications, readInbox } from "@/lib/career-ops";
import { companySlug } from "@/lib/company-slug.mjs";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type CompanyData = {
  name: string;
  slug: string;
  website?: string;
  stage?: string;
  totalFunding?: string;
  lastRound?: string;
  investors?: string[];
  openRolesCount: number;
  applicationCount: number;
  isBlacklisted: boolean;
  notes?: string;
};

type FundingEntry = {
  stage?: string;
  total_funding?: string;
  funding?: string;
  last_round?: string;
  investors?: string[];
  website?: string;
};

export async function GET() {
  try {
    const root = careerOpsRoot();
    const apps = readApplications();
    const inbox = readInbox(apps);

    let fundingMap: Record<string, FundingEntry> = {};
    const fundingPath = path.join(root, "funding.json");
    try {
      const parsed = JSON.parse(fs.readFileSync(fundingPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        fundingMap = parsed as Record<string, FundingEntry>;
      }
    } catch {
      // missing or unreadable funding.json — degrade gracefully
    }

    const blacklistPath = path.join(root, "data", "blacklist.md");
    const blacklisted = new Set<string>();
    try {
      const blContent = fs.readFileSync(blacklistPath, "utf8");
      for (const raw of blContent.split("\n")) {
        const line = raw.trim();
        if (line && !line.startsWith("#")) blacklisted.add(line.toLowerCase());
      }
    } catch {
      // absent blacklist.md
    }

    const companiesMap = new Map<string, CompanyData>();

    for (const app of apps) {
      if (!app.company) continue;
      const name = app.company.trim();
      const key = name.toLowerCase();
      const existing = companiesMap.get(key);
      if (!existing) {
        companiesMap.set(key, {
          name,
          slug: companySlug(name)?.slug ?? "company",
          openRolesCount: 0,
          applicationCount: 1,
          isBlacklisted: blacklisted.has(key),
        });
      } else {
        existing.applicationCount += 1;
      }
    }

    for (const item of inbox) {
      if (!item.company) continue;
      const name = item.company.trim();
      const key = name.toLowerCase();
      const existing = companiesMap.get(key);
      if (!existing) {
        companiesMap.set(key, {
          name,
          slug: companySlug(name)?.slug ?? "company",
          openRolesCount: 1,
          applicationCount: 0,
          isBlacklisted: blacklisted.has(key),
        });
      } else {
        existing.openRolesCount += 1;
      }
    }

    for (const [key, comp] of companiesMap.entries()) {
      const f = fundingMap[key] ?? fundingMap[comp.name];
      if (f && typeof f === "object") {
        if (typeof f.stage === "string") comp.stage = f.stage;
        const total = f.total_funding || f.funding;
        if (typeof total === "string") comp.totalFunding = total;
        if (typeof f.last_round === "string") comp.lastRound = f.last_round;
        if (Array.isArray(f.investors)) comp.investors = f.investors.filter((v): v is string => typeof v === "string");
        if (typeof f.website === "string") comp.website = f.website;
      }
    }

    return Response.json({ companies: Array.from(companiesMap.values()) });
  } catch (err) {
    console.error("GET /api/companies failed", err);
    return Response.json({ error: "Failed to load company intelligence" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject<{ action?: unknown; company?: unknown }>(req);
  if (!body) {
    return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  }

  const company = typeof body.company === "string" ? body.company.trim() : "";
  if (!company || /[\r\n]/.test(body.company as string)) {
    return Response.json({ error: "Company must be a non-empty single-line string" }, { status: 400 });
  }

  const action = body.action;
  if (action !== "blacklist" && action !== "unblacklist") {
    return Response.json({ error: "Action must be 'blacklist' or 'unblacklist'" }, { status: 400 });
  }

  try {
    const targetPath = resolveUserFileWriteTarget(path.join(careerOpsRoot(), "data", "blacklist.md"));
    let current = "# Do-not-apply company blacklist\n\n";
    if (fs.existsSync(targetPath)) {
      current = fs.readFileSync(targetPath, "utf8");
    }

    const lines = current.split(/\r?\n/);
    const normalized = company.toLowerCase();

    if (action === "blacklist") {
      if (!lines.some((l) => l.trim().toLowerCase() === normalized)) {
        const prefix = current.trimEnd();
        atomicWrite(targetPath, (prefix ? `${prefix}\n` : "") + `${company}\n`);
      }
    } else {
      const filtered = lines.filter((l) => l.trim().toLowerCase() !== normalized);
      atomicWrite(targetPath, filtered.join("\n"));
    }

    return Response.json({ success: true });
  } catch (err) {
    console.error("POST /api/companies failed", err);
    return Response.json({ error: "Failed to update blacklist" }, { status: 500 });
  }
}
