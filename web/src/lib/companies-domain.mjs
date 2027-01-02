import { companySlug } from "./company-slug.mjs";
import { normalizeTextKey } from "./core/normalize-text-key.mjs";
import { pendingInbox } from "./inbox-pending.mjs";

const TABLE_HEADER = "| Company | Since | Scope | Reason |";
const TABLE_SEPARATOR = "|---------|-------|-------|--------|";

function normalizeDomain(host) {
  return String(host || "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
}

function sanitizeCell(value) {
  return String(value || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "/")
    .trim();
}

/**
 * Parse canonical `data/blacklist.md` markdown table rows matching `scan.mjs:parseBlacklist`.
 * Non-table lines, header rows, and separator rows are ignored.
 *
 * @param {string} text
 * @returns {Map<string, { company: string; since: string; scope: "company" | "domain"; reason: string }>}
 */
export function parseBlacklistMarkdown(text) {
  const entries = new Map();
  for (const line of String(text ?? "").replace(/\r/g, "").split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.split("|").map((s) => s.trim());
    const company = cells[1] || "";
    if (!company || /^[-: ]+$/.test(company)) continue;
    if (company.toLowerCase() === "company") continue;
    const scopeRaw = (cells[3] || "company").toLowerCase();
    const isDomain = scopeRaw === "domain";
    const value = isDomain ? normalizeDomain(company) : normalizeTextKey(company);
    const key = isDomain ? `domain:${value}` : value;
    if (!value || entries.has(key)) continue;
    entries.set(key, {
      company,
      since: cells[2] || "",
      scope: isDomain ? "domain" : "company",
      reason: cells[4] || "",
    });
  }
  return entries;
}

/**
 * Check whether `companyName` is blacklisted as a `company`-scoped entry in the
 * parsed blacklist map (matching `scan.mjs` normalization).
 *
 * @param {Map<string, { company: string; since: string; scope: "company" | "domain"; reason: string }>} blacklistMap
 * @param {string} companyName
 * @returns {boolean}
 */
export function isCompanyBlacklisted(blacklistMap, companyName) {
  const key = normalizeTextKey(companyName);
  if (!key || !blacklistMap) return false;
  const hit = blacklistMap.get(key);
  return Boolean(hit && hit.scope !== "domain");
}

/**
 * Add a company row to `data/blacklist.md` using the canonical 4-column Markdown
 * table (`| Company | Since | Scope | Reason |`), preserving unrelated prose,
 * comments, and existing entries verbatim. No-op when the company is already listed.
 *
 * @param {string} currentMarkdown
 * @param {string} company
 * @param {{ since?: string; reason?: string }} [opts]
 * @returns {{ changed: boolean; text: string }}
 */
export function addBlacklistTableRow(currentMarkdown, company, opts = {}) {
  const safeCompany = sanitizeCell(company);
  if (!safeCompany || !normalizeTextKey(safeCompany)) {
    throw new Error("Company name must include letters or digits");
  }
  if (safeCompany.toLowerCase() === "company") {
    throw new Error("Company name 'Company' is reserved by the blacklist table header");
  }
  const existing = parseBlacklistMarkdown(currentMarkdown);
  if (isCompanyBlacklisted(existing, safeCompany)) {
    return { changed: false, text: currentMarkdown };
  }

  const since = sanitizeCell(opts.since || new Date().toISOString().slice(0, 10));
  const reason = sanitizeCell(opts.reason || "Added from Companies view");
  const newRow = `| ${safeCompany} | ${since} | company | ${reason} |`;

  const source = String(currentMarkdown || "");
  if (!source.trim()) {
    return {
      changed: true,
      text: `# Company Blacklist\n\n${TABLE_HEADER}\n${TABLE_SEPARATOR}\n${newRow}\n`,
    };
  }

  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  let hasTableHeader = false;
  let lastTableLine = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("|")) {
      lastTableLine = i;
      const cells = trimmed.split("|").map((s) => s.trim());
      if ((cells[1] || "").toLowerCase() === "company") {
        hasTableHeader = true;
      }
    }
  }

  if (hasTableHeader && lastTableLine >= 0) {
    lines.splice(lastTableLine + 1, 0, newRow);
  } else {
    if (lines.length > 0 && lines[lines.length - 1] !== "") {
      lines.push("");
    }
    lines.push(TABLE_HEADER, TABLE_SEPARATOR, newRow);
  }

  return { changed: true, text: `${lines.join(eol)}${eol}` };
}

/**
 * Remove all `company`-scoped table rows matching `company` (via `normalizeTextKey`)
 * from `data/blacklist.md`, preserving comments, headers, domain rules, and all
 * non-matching rows verbatim.
 *
 * @param {string} currentMarkdown
 * @param {string} company
 * @returns {{ changed: boolean; text: string }}
 */
export function removeBlacklistTableRows(currentMarkdown, company) {
  const targetKey = normalizeTextKey(company);
  if (!targetKey || !currentMarkdown) {
    return { changed: false, text: String(currentMarkdown || "") };
  }

  const source = String(currentMarkdown);
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const trailingNewline = source.endsWith("\n");
  const lines = source.split(/\r?\n/);
  if (trailingNewline && lines[lines.length - 1] === "") {
    lines.pop();
  }

  let changed = false;
  const kept = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("|")) {
      const cells = line.split("|").map((s) => s.trim());
      const cellCompany = cells[1] || "";
      const scope = (cells[3] || "company").toLowerCase();
      if (
        cellCompany &&
        !/^[-: ]+$/.test(cellCompany) &&
        cellCompany.toLowerCase() !== "company" &&
        scope !== "domain" &&
        normalizeTextKey(cellCompany) === targetKey
      ) {
        changed = true;
        continue;
      }
    }
    kept.push(line);
  }

  return {
    changed,
    text: kept.length > 0 ? `${kept.join(eol)}${trailingNewline ? eol : ""}` : "",
  };
}

/**
 * Aggregate applications, inbox leads, optional `funding.json`, and parsed blacklist
 * entries into per-company intelligence records.
 *
 * @param {{ apps: Array<{ company?: string }>; inbox: Array<{ company?: string; url?: string; done?: boolean }>; fundingMap?: Record<string, any>; blacklistMap?: Map<string, any> }} input
 */
export function aggregateCompanies({ apps, inbox, fundingMap = {}, blacklistMap = new Map() }) {
  const companiesMap = new Map();

  for (const app of Array.isArray(apps) ? apps : []) {
    if (!app?.company) continue;
    const name = app.company.trim();
    if (!name) continue;
    const key = normalizeTextKey(name) || name.toLowerCase();
    const existing = companiesMap.get(key);
    if (!existing) {
      companiesMap.set(key, {
        name,
        slug: companySlug(name)?.slug ?? "company",
        openRolesCount: 0,
        applicationCount: 1,
        isBlacklisted: isCompanyBlacklisted(blacklistMap, name),
      });
    } else {
      existing.applicationCount += 1;
    }
  }

  const normalizedInbox = Array.isArray(inbox)
    ? inbox
        .filter((item) => typeof item?.company === "string" && item.company.trim().length > 0)
        .map((item, idx) => ({
          ...item,
          url: typeof item?.url === "string" && item.url ? item.url : `__unkeyed_${idx}`,
          done: Boolean(item?.done),
        }))
    : [];
  const activeInbox = pendingInbox(normalizedInbox);

  for (const item of activeInbox) {
    if (!item?.company) continue;
    const name = item.company.trim();
    if (!name) continue;
    const key = normalizeTextKey(name) || name.toLowerCase();
    const existing = companiesMap.get(key);
    if (!existing) {
      companiesMap.set(key, {
        name,
        slug: companySlug(name)?.slug ?? "company",
        openRolesCount: 1,
        applicationCount: 0,
        isBlacklisted: isCompanyBlacklisted(blacklistMap, name),
      });
    } else {
      existing.openRolesCount += 1;
    }
  }

  const normalizedFunding = new Map();
  for (const [k, v] of Object.entries(fundingMap && typeof fundingMap === "object" ? fundingMap : {})) {
    const fKey = normalizeTextKey(k) || k.toLowerCase();
    if (fKey && !normalizedFunding.has(fKey)) {
      normalizedFunding.set(fKey, v);
    }
  }

  for (const [key, comp] of companiesMap.entries()) {
    const f =
      fundingMap[comp.name.toLowerCase()] ??
      fundingMap[comp.name] ??
      fundingMap[key] ??
      normalizedFunding.get(key);
    if (f && typeof f === "object" && !Array.isArray(f)) {
      if (typeof f.stage === "string") comp.stage = f.stage;
      const total = f.total_funding || f.funding;
      if (typeof total === "string") comp.totalFunding = total;
      if (typeof f.last_round === "string") comp.lastRound = f.last_round;
      if (Array.isArray(f.investors)) {
        comp.investors = f.investors.filter((v) => typeof v === "string");
      }
      if (typeof f.website === "string") comp.website = f.website;
    }
  }

  return Array.from(companiesMap.values());
}
