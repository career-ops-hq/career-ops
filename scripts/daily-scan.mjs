#!/usr/bin/env node
// daily-scan.mjs — one-shot morning scan for the career-ops cron job (no_agent).
// 0) auto-updates the tool WITH A CANARY: ff-only pull, then the repo's own
//    doctor.mjs as smoke test; on failure, hard-reset back to the previous
//    commit so the scan always runs on verified-working code
// 1) runs the zero-token portal scan (node scan.mjs)
// 2) diffs data/pipeline.md to find NEW pending postings (scan-history dedups the rest)
// 3) narrows to the candidate's scope: geo (EU-anchored OR EU/worldwide remote)
//    x title tier (core/ai/web3/soft). Region-locked remotes (Americas, Asia...)
//    are DROPPED — they are not doable from Belgium.
// 4) full-employer remote boards (RemoteOK + Remotive): every employer, not just
//    the 106 tracked companies. Deduped via data/board-history.tsv.
// 5) merge + rank the in-scope pool (portals + boards)
// 6) writes data/daily-new-YYYY-MM-DD.tsv and prints a Discord-ready digest to stdout
// Deterministic by design: zero LLM in this path (reliability). The JD-level
// check in scripts/eligibility.mjs stays for on-demand use — never in the cron.
// Exit 0 always unless the scan itself crashed. Update problems never block the scan.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { titleOk } from "./eligibility.mjs";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pipelinePath = path.join(ROOT, "data", "pipeline.md");

function git(args, timeout = 60_000) {
  return execFileSync("git", args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], timeout }).toString().trim();
}

// 0) auto-update with canary + rollback.
// User state (portals.yml, config/, modes/_profile.md, cv.md, this script) is
// git-ignored, so a pull can never clobber it.
let updateNote = "up to date";
try {
  const beforeHash = git(["rev-parse", "HEAD"]);
  git(["fetch", "origin", "--quiet"]);
  const originHash = git(["rev-parse", "origin/main"]);
  if (originHash !== beforeHash) {
    git(["pull", "--ff-only", "--quiet"]);
    const changed = git(["diff", "--name-only", beforeHash, "HEAD"]);
    const pkgChanged = /^package\.json$/m.test(changed);
    if (pkgChanged) {
      execFileSync("npm", ["install", "--no-audit", "--no-fund"], {
        cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], timeout: 10 * 60 * 1000,
      });
    }
    // Canary: the repo's own health check (~2s). Fail => roll back.
    try {
      execFileSync("node", ["doctor.mjs"], {
        cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], timeout: 5 * 60 * 1000,
      });
      updateNote = `updated ${beforeHash.slice(0, 7)} → ${originHash.slice(0, 7)}${pkgChanged ? " (+npm install)" : ""}`;
    } catch (d) {
      git(["reset", "--hard", beforeHash]);
      updateNote = `update to ${originHash.slice(0, 7)} failed health check — rolled back to ${beforeHash.slice(0, 7)}`;
    }
  }
} catch (e) {
  updateNote = `update skipped: ${String(e.message).slice(0, 120)}`;
}

function pendingLines(text) {
  return text.split("\n").filter((l) => l.startsWith("- [ ] "));
}
function urlOf(line) {
  return line.split("|")[0].replace(/^- \[ \] /, "").trim();
}

const before = new Set(
  fs.existsSync(pipelinePath) ? pendingLines(fs.readFileSync(pipelinePath, "utf8")).map(urlOf) : []
);

// 1) zero-token portal scan
let scanOut = "";
try {
  scanOut = execFileSync("node", ["scan.mjs"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30 * 60 * 1000,
  }).toString();
} catch (e) {
  console.error(JSON.stringify({ error: "scan failed", detail: String(e.message).slice(0, 800) }));
  process.exit(1);
}

// 2) diff: lines whose URL was not pending before the scan
const fresh = pendingLines(fs.readFileSync(pipelinePath, "utf8")).filter((l) => !before.has(urlOf(l)));

// 3) narrow
// EU-anchored: any EU country/city (UK accepted — EU citizen, remote-friendly).
const EU = /belgium|netherlands|germany|france|ireland|austria|switzerland|swiss|spain|portugal|sweden|denmark|norway|finland|luxembourg|european union|united kingdom|uk\b|amsterdam|berlin|paris|dublin|brussels|munich|lyon|madrid|lille|hamburg|frankfurt|cologne|düsseldorf|dusseldorf|utrecht|eindhoven|rotterdam|antwerp|gent|bruges|liege|luxembourg city|stockholm|copenhagen|oslo|helsinki|vienna|zurich|geneva|barcelona|lisbon|london|warsaw/i;
// Region-locked remote: NOT doable from Belgium -> drop, even though it says "remote".
const REGION_LOCKED = /americas|\bamer\b|\bcanada\b|\busa\b|\busa\b|\bus\b|united states|latin ?amer|\blatam\b|asia|australia|\baz\b|new zealand|japan|singapore|hong ?kong|boston|seattle|austin|chicago|denver|miami|san francisco|\bnyc\b|san jose|new york|los angeles|portland|toronto|vancouver|calgary|montreal|salt lake|minneapolis|phoenix|nashville|atlanta|korea|seoul|tokyo|india|bangalore|mumbai|shenzhen|beijing|moscow|russia|united arab emirates|dubai|brazil|mexico city|\bmexico\b|sao paulo/i;
const core = /kubernetes|k8s|talos|devops|sre|site reliability|platform|infra|devsecops|release eng|cloud eng|systems eng/i;
const ai = /\bai\b|llm|mlops|llmops|agentic|gen ?ai|machine learning|\bml\b|inference/i;
const web3 = /\bweb ?3\b|blockchain|solidity|smart contract|protocol eng|cryptograph/i;
const soft = /software engineer|fullstack|full-stack|backend/i;
// Title noise: never in scope for this candidate (applies to portals AND boards).
const NOISE_TITLE = /product (manager|lead|owner)|technical product|engineering manager|eng manager|program manager|spontaneous|business development|designer|\bhr\b|recruiter|customer|support|writer|content|finance|legal|account|sales|marketing/i;
// In scope = workable FROM BELGIUM (the "too far away, not fully remote" fix,
// 2026-11-17): (a) fully remote and NOT region-locked to a non-EU area, or
// (b) on-site/hybrid in the Ghent area (Belgium). City-anchored roles abroad
// (Munich, Warsaw, Paris, Dublin, ...) are OUT — even when EU.
// Brussels-anchored roles are OUT (user no-go, 2026-11-16).
const BE_NEAR_GHENT = /\b(ghent|gent|antwerp|bruges|brugge|kortrijk|leuven|aalst|ostend|ostende|lokeren|mechelen)\b/i;
const IS_BRUSSELS = /\bbrussels?\b/i;
// A remote label only counts as fully remote (doable from Belgium) when it
// carries an explicit worldwide/EMEA/EU/Europe area token. "Remote" next to a
// foreign city/country with no area token ("London [Remote]", "Paris · … ·
// Remote") is a city-anchored remote -> not doable from Ghent.
const REMOTE_AREA_OK = /worldwide|global|anywhere|emea|\beu\b|europe|european union/i;
function inScope(loc) {
  if (IS_BRUSSELS.test(loc) && !BE_NEAR_GHENT.test(loc)) return false;
  const isRemote = /remote|worldwide|global|anywhere/i.test(loc);
  if (isRemote) {
    if (BE_NEAR_GHENT.test(loc)) return true;
    if (REGION_LOCKED.test(loc)) return false;
    if (REMOTE_AREA_OK.test(loc)) return true;
    if (EU.test(loc)) return false; // foreign city/country anchor, no area declared
    return true; // bare "Remote" with no anchor = worldwide
  }
  return BE_NEAR_GHENT.test(loc);
}
function tierOf(title) {
  return core.test(title) ? 0 : ai.test(title) ? 1 : web3.test(title) ? 2 : soft.test(title) ? 3 : 4;
}

const rows = [];
for (const l of fresh) {
  const p = l.split("|").map((s) => s.trim());
  const url = p[0].replace(/^- \[ \] /, "").trim();
  const company = p[1] || "";
  const title = p[2] || "";
  const loc = p[3] || "";
  // In scope = fully remote doable from Belgium, or on-site/hybrid near Ghent.
  if (!inScope(loc)) continue;
  const tier = tierOf(title);
  if (tier === 4 || NOISE_TITLE.test(title) || !titleOk(title)) continue; // no tier / noise / seniority-language title
  rows.push({ tier, company, title, loc: loc.slice(0, 80), url, source: "portal" });
}
rows.sort((a, b) => a.tier - b.tier || a.company.localeCompare(b.company));

// Close fresh pipeline entries that failed the filters above. Flipping to [x]
// (not deleting) keeps scan.mjs's dedup pin, so the posting is not re-added once
// the scan-history recheck window expires; only in-scope lines stay pending.
{
  const keepUrls = new Set(rows.map((r) => r.url));
  const drop = new Set(fresh.map(urlOf).filter((u) => !keepUrls.has(u)));
  const text = fs.readFileSync(pipelinePath, "utf8");
  fs.writeFileSync(
    pipelinePath,
    text.split("\n").map((l) => (l.startsWith("- [ ] ") && drop.has(urlOf(l)) ? "- [x] " + l.slice(6) : l)).join("\n")
  );
}

// 4) full-employer remote boards: all companies, EU/worldwide remote only.
//    RemoteOK (free JSON) + Remotive (free JSON). No API key, no scraping.
//    Geo rule is an ALLOWLIST: a board location is in scope only if it is
//    EU/worldwide-remote (see inScope) — region-locked remotes and foreign
//    city-anchored roles are out.
const fixMojibake = (s) => s.replace(/â[\u0080-\u009f]{1,2}/g, "—");
async function fetchJSON(url) {
  const r = await fetch(url, {
    headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64)" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
const boards = [];
try {
  const seenPath = path.join(ROOT, "data", "board-history.tsv");
  const seen = new Set(
    fs.existsSync(seenPath) ? fs.readFileSync(seenPath, "utf8").split("\n").filter(Boolean) : []
  );
  const newUrls = [];
  const ok = await fetchJSON("https://remoteok.com/api").catch((e) => {
    console.error(`board remoteok: ${String(e.message).slice(0, 80)}`);
    return null;
  });
  if (Array.isArray(ok)) {
    for (const j of ok) {
      const url = j.url || `https://remoteok.com/job/${j.id}`;
      if (seen.has(url)) continue;
      const titleRaw = j.position || "";
      const loc = j.location || "Remote (worldwide)";
      if (!inScope(loc)) continue;
      const tier = tierOf(titleRaw);
      if (tier === 4 || NOISE_TITLE.test(titleRaw) || !titleOk(titleRaw)) continue;
      boards.push({ tier, company: j.company || "", title: fixMojibake(titleRaw), loc: loc.slice(0, 80), url, source: "remoteok", description: j.description || "" });
      newUrls.push(url);
    }
  }
  const rem = await fetchJSON("https://www.remotive.com/api/remote-jobs").catch((e) => {
    console.error(`board remotive: ${String(e.message).slice(0, 80)}`);
    return null;
  });
  if (rem && Array.isArray(rem.jobs)) {
    for (const j of rem.jobs) {
      const url = j.url || `https://remotive.com/remote-job/${j.id}`;
      if (seen.has(url)) continue;
      const titleRaw = j.title || "";
      const loc = [j.city, j.country].filter(Boolean).join(", ") || "Remote (worldwide)";
      if (!inScope(loc)) continue;
      const tier = tierOf(titleRaw);
      if (tier === 4 || NOISE_TITLE.test(titleRaw) || !titleOk(titleRaw)) continue;
      boards.push({ tier, company: j.company_name || "", title: fixMojibake(titleRaw), loc: loc.slice(0, 80), url, source: "remotive", description: j.description || "" });
      newUrls.push(url);
    }
  }
  if (newUrls.length) fs.appendFileSync(seenPath, newUrls.join("\n") + "\n");
} catch (e) {
  console.error(`boards: ${String(e.message).slice(0, 120)}`);
}
boards.sort((a, b) => a.tier - b.tier || a.company.localeCompare(b.company));

// 5) everything is already in scope; rank and persist
const ordered = [...rows, ...boards];
ordered.sort((a, b) => a.tier - b.tier || a.company.localeCompare(b.company));
for (const r of ordered) { r.verdict = "yes"; r.reason = ""; }

// 6) persist + Discord-ready digest (stdout is delivered verbatim by the no_agent cron)
const date = new Date().toISOString().slice(0, 10);
const outPath = path.join(ROOT, "data", `daily-new-${date}.tsv`);
const keep = ordered.filter((r) => r.verdict === "yes");
fs.writeFileSync(outPath, keep.map((r) => [r.tier, r.company, r.title, r.loc, r.url, r.source, r.verdict, r.reason].join("\t")).join("\n") + "\n");

const clean = (s) => s.replace(/[\[\]]/g, "").trim();
const line = (r) => `- [${clean(r.company)} — ${clean(r.title)}](${r.url}) · ${r.loc}`;
const L = [`📡 **Job scan ${date}** — ${fresh.length} new, **${keep.length} in scope**`];
if (updateNote !== "up to date") L.push(`⬆️ career-ops: ${updateNote}`);
if (!keep.length) {
  L.push("No new in-scope roles overnight. ✅");
} else {
  L.push("**In scope:**");
  for (const r of keep.slice(0, 12)) L.push(line(r));
  if (keep.length > 12) L.push(`- …and ${keep.length - 12} more (in the TSV)`);
  L.push("Reply with any of these for a full A–H deep-dive.");
}
console.log(L.join("\n"));
