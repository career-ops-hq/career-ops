import { parseReport } from "@/lib/format";
import { requestReportReader, type Application } from "@/lib/career-ops";
import { summaryText } from "@/lib/machine-summary-section.mjs";
import { loadMachineSummary } from "@/lib/machine-summary.mjs";

export type AnalyticsApplication = Application & {
  archetype: string;
  location: string;
  workMode: string;
  payMax: number;
  paySource: "POSTED" | "";
};

// Keep suffixes token-bound so a requisition such as `340741BR` cannot be
// misread as `340741B` (the same false-positive guard as the TUI parser).
const MONEY = /(?:[$€£¥₹₺₩]|USD|EUR|GBP|PLN|CHF|SGD|AUD|CAD)?\s*(\d[\d,]*(?:\.\d+)?)\s*([KkMmBb])?(?![A-Za-z])(?:\s*[-–]\s*(?:[$€£¥₹₺₩]|USD|EUR|GBP|PLN|CHF|SGD|AUD|CAD)?\s*(\d[\d,]*(?:\.\d+)?)\s*([KkMmBb])?(?![A-Za-z]))?/g;
const NON_USD_CURRENCY = /(?:€|£|¥|₹|₺|₩|\b(?:EUR|GBP|PLN|CHF|SGD|AUD|CAD)\b)/i;

function moneyNumber(value: string, suffix = ""): number {
  const numeric = Number(value.replace(/,/g, ""));
  if (!Number.isFinite(numeric)) return 0;
  if (suffix.toLowerCase() === "k") return numeric * 1_000;
  if (suffix.toLowerCase() === "m") return numeric * 1_000_000;
  if (suffix.toLowerCase() === "b") return numeric * 1_000_000_000;
  return numeric;
}

// Pay is only what the posting states: a note figure counts only when the note
// marks it as posted. An estimate, a market figure or an unlabelled amount is
// no pay value.
function highestMoney(text: string): { value: number; source: "POSTED" | "" } {
  let highest = 0;
  let source: "POSTED" | "" = "";
  for (const match of text.matchAll(MONEY)) {
    const before = text.slice(Math.max(0, (match.index ?? 0) - 8), match.index ?? 0);
    const after = text.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 8);
    if (NON_USD_CURRENCY.test(before) || NON_USD_CURRENCY.test(after)) continue;
    const hasCurrency = /\$|\bUSD\b/i.test(match[0]) || /^\s*USD\b/i.test(after);
    if (!hasCurrency) continue;
    const value = Math.max(moneyNumber(match[1], match[2]), moneyNumber(match[3] ?? "0", match[4] ?? ""));
    const trailingText = text.slice((match.index ?? 0) + match[0].length);
    if (/^\s*(?:valuation|(?:total\s+)?raised|series\s|round\b)/i.test(trailingText)) continue;
    // A marker qualifies only the amount in its own clause.
    const lead = text.slice(Math.max(0, (match.index ?? 0) - 24), match.index ?? 0).split(/[;|\n]/).pop() ?? "";
    const tail = trailingText.slice(0, 40).split(/[;|\n]/)[0];
    const context = `${lead}${match[0]}${tail}`.toLowerCase();
    if (!/posted/.test(context) || /\bnot[\s-]+posted\b|\bunposted\b|\best\b|estimat|market/.test(context)) continue;
    if (value > highest) {
      highest = value;
      source = "POSTED";
    }
  }
  return { value: highest, source };
}

function normalizeWorkMode(raw: string, text: string): string {
  const explicit = String(raw ?? "").toLowerCase().trim();
  if (explicit) {
    if (explicit.includes("hybrid")) return "Hybrid";
    if (explicit.includes("remote") && explicit.includes("flex")) return "RemoteFlex";
    if (explicit.includes("remote")) return "Remote";
    if (explicit.includes("onsite") || explicit.includes("on-site") || explicit.includes("in-office")) return "Full";
  }
  // A negated remote is an on-site statement: "On-site only, no remote" was
  // charted as Remote. Same negation rule as scan.mjs REMOTE_NEGATED_RE, which
  // web/ cannot import; it never crosses a letter, so "nonprofit … remote"
  // keeps its remote.
  const value = text.toLowerCase()
    .replace(/\b(?:non|not|no)[^a-z.!;?\n]*remote\b/g, " on-site ")
    .replace(/\bremote(?:[^\S\n]+work)?[^a-z.!;?\n]*(?:is[^\S\n]+)?(?:not|n't)[^\S\n]+(?:available|possible|allowed|offered|an option)\b/g, " on-site ");
  if (value.includes("hybrid")) return "Hybrid";
  if (value.includes("remote") && (value.includes("flex") || value.includes("remote-first") || value.includes("remote first"))) return "RemoteFlex";
  if (value.includes("remote")) return "Remote";
  if (value.includes("onsite") || value.includes("on-site") || value.includes("in-office")) return "Full";
  return "";
}

function fallbackLocation(text: string): string {
  // Require the comma for US city/state pairs. Free-form notes often contain
  // uppercase prose such as "BEST TECHNICAL FIT IN THE PIPELINE"; accepting
  // a bare `City ST` shape turns "Best Technical Fit IN" into Indiana.
  const cityState = text.match(/\b([A-Z][A-Za-z.'-]+(?: [A-Z][A-Za-z.'-]+){0,2}),\s*(?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\b/);
  if (cityState?.[1] && !(cityState[1].length <= 3 && cityState[1] === cityState[1].toUpperCase())) return cityState[1];
  const cities = text.match(/\b(Porto|Lisbon|London|Berlin|Munich|München|Hamburg|Frankfurt|Cologne|Düsseldorf|Dusseldorf|Stuttgart|Zurich|Zürich|Geneva|Lausanne|Basel|Dublin|Cork|Amsterdam|Rotterdam|Eindhoven|Utrecht|Paris|Lyon|Madrid|Barcelona|Valencia|Stockholm|Gothenburg|Malmö|Malmo|Copenhagen|Oslo|Helsinki|Milan|Rome|Turin|Vienna|Brussels|Ghent|Antwerp|Luxembourg|Warsaw|Kraków|Krakow|Wrocław|Wroclaw|Tallinn|Riga|Vilnius|Prague|Brno|Budapest|Bucharest|Sofia|Athens|Bengaluru|Bangalore|Singapore|Sydney|Toronto|Vancouver|Tel Aviv|São Paulo|Sao Paulo|Kuala Lumpur|Petaling Jaya|Cyberjaya)\b/i);
  return cities?.[1] ?? "";
}

function reportArchetype(content: string, fallbackArchetype: string): string {
  const meta = parseReport(content);
  // No summary, no YAML to read: the rest of the report includes the archived
  // JD, whose own "archetype:" line is not the report's.
  const machine: Record<string, unknown> = loadMachineSummary(content) ?? {};
  const archetypeTable = content.match(/\*\*(?:Archetype detected|Archetype)\*\*\s*\|\s*([^|\n]+)/i)?.[1]?.replace(/\*+/g, "").trim() ?? "";
  return summaryText(machine.archetype_primary) || summaryText(machine.archetype) || archetypeTable || meta.fields.find((field) => field.label === "Archetype")?.value || fallbackArchetype;
}

/** Read-only Search stats display metadata, not a second lifecycle engine.
 * Unlike the Go TUI's general-purpose note enrichment, these USD-only charts
 * require explicit work-mode evidence and must not guess on-site from a city.
 * Keep those reviewed evidence/unit boundaries here until the core exposes
 * an equivalent row-metadata contract; statuses and history remain core-owned.
 */
export function enrichAnalyticsApplication(app: Application, reportContent = ""): AnalyticsApplication {
  const notes = app.notes ?? "";
  const notePay = highestMoney(notes);
  const combinedText = `${app.role} ${notes}`;
  const noteLocation = fallbackLocation(notes);
  return {
    ...app,
    archetype: reportArchetype(reportContent, ""),
    location: noteLocation,
    workMode: normalizeWorkMode("", combinedText),
    payMax: notePay.value,
    paySource: notePay.source,
  };
}

/** Read-only enrichment of tracker rows for Analytics. */
export function analyticsApplications(applications: Application[]): AnalyticsApplication[] {
  const readReport = requestReportReader(applications);
  return applications.map((app) => enrichAnalyticsApplication(app, readReport(app)?.content ?? ""));
}
