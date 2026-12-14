import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, readApplications, readInbox } from "@/lib/career-ops";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import {
  addBlacklistTableRow,
  aggregateCompanies,
  parseBlacklistMarkdown,
  removeBlacklistTableRows,
} from "@/lib/companies-domain.mjs";
import { normalizeTextKey } from "@/lib/core/normalize-text-key.mjs";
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

function readOptionalUtf8(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function GET() {
  try {
    const root = careerOpsRoot();
    const apps = readApplications();
    const inbox = readInbox(apps);

    let fundingMap: Record<string, FundingEntry> = {};
    let fundingRaw: string | null;
    try {
      fundingRaw = readOptionalUtf8(path.join(root, "funding.json"));
    } catch (err) {
      console.error("Failed to read funding.json", err);
      return Response.json({ error: "Failed to read funding.json" }, { status: 500 });
    }
    if (fundingRaw !== null) {
      const parsed: unknown = JSON.parse(fundingRaw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return Response.json({ error: "funding.json must contain a JSON object" }, { status: 500 });
      }
      fundingMap = parsed as Record<string, FundingEntry>;
    }

    let blacklistRaw: string | null;
    try {
      blacklistRaw = readOptionalUtf8(path.join(root, "data", "blacklist.md"));
    } catch (err) {
      console.error("Failed to read data/blacklist.md", err);
      return Response.json({ error: "Failed to read data/blacklist.md" }, { status: 500 });
    }
    const blacklistMap = blacklistRaw !== null ? parseBlacklistMarkdown(blacklistRaw) : new Map();

    const companies = aggregateCompanies({ apps, inbox, fundingMap, blacklistMap });
    return Response.json({ companies });
  } catch (err) {
    console.error("GET /api/companies failed", err);
    return Response.json({ error: "Failed to load company intelligence" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject<{ action?: unknown; company?: unknown; reason?: unknown }>(req);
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
  if (!normalizeTextKey(company) || (action === "blacklist" && company.toLowerCase() === "company")) {
    return Response.json({ error: "Company name is invalid or reserved" }, { status: 400 });
  }
  const reason = typeof body.reason === "string" ? body.reason : undefined;

  try {
    const targetPath = resolveUserFileWriteTarget(path.join(careerOpsRoot(), "data", "blacklist.md"));
    const existing = readOptionalUtf8(targetPath) ?? "";

    const result =
      action === "blacklist"
        ? addBlacklistTableRow(existing, company, { reason })
        : removeBlacklistTableRows(existing, company);

    if (result.changed) {
      atomicWrite(targetPath, result.text);
    }

    return Response.json({ success: true });
  } catch (err) {
    console.error("POST /api/companies failed", err);
    return Response.json({ error: "Failed to update blacklist" }, { status: 500 });
  }
}
