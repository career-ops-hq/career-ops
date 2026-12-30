/**
 * Pipeline Sankey graph + layout (pure, no fs).
 *
 * Snapshot of current tracker status, with status-log overlays so a later
 * Rejected/Discarded does not erase Interview/Offer/Hired that already happened.
 * The cumulative headline tiles also recover these stages from the ledger.
 *
 * Status folding goes through canonStatus (status-alias.mjs) — the same map
 * Analytics stage bars and cumulative tiles use — so "Oferta" / "mülakat"
 * count as Offer / Interview here too.
 */

import { canonStatus } from "./status-alias.mjs";

/** @typedef {{ n: string|number, status: string }} SankeyApp */
/** @typedef {{ num: number, from: string, to: string }} SankeyLogRow */
/** @typedef {{ id: string, label: string, rank: number, tone: string, value: number }} SankeyNode */
/** @typedef {{ source: string, target: string, value: number }} SankeyLink */

export const NODE_DEFS = [
  { id: "tracked", label: "Tracked", rank: 0, tone: "neutral" },
  { id: "skip", label: "SKIP", rank: 1, tone: "danger" },
  { id: "evaluated", label: "Still evaluated", rank: 1, tone: "muted" },
  { id: "speculative", label: "Speculative pitch", rank: 1, tone: "info" },
  { id: "other", label: "Other status", rank: 1, tone: "muted" },
  { id: "discardedEarly", label: "Discarded (no application recorded)", rank: 1, tone: "muted" },
  { id: "submitted", label: "Submitted", rank: 1, tone: "info" },
  { id: "waiting", label: "Waiting", rank: 2, tone: "warn" },
  { id: "engaged", label: "Company engaged", rank: 2, tone: "info" },
  { id: "rejectedApply", label: "Rejected (no interview)", rank: 2, tone: "danger" },
  { id: "discarded", label: "Discarded", rank: 2, tone: "muted" },
  { id: "screening", label: "Screening", rank: 3, tone: "info" },
  { id: "assessment", label: "Assessment", rank: 3, tone: "info" },
  { id: "interview", label: "Interview", rank: 3, tone: "success" },
  { id: "offer", label: "Offer", rank: 3, tone: "success" },
  { id: "hired", label: "Hired", rank: 3, tone: "success" },
  { id: "rejectedInterview", label: "Rejected after interview", rank: 3, tone: "danger" },
  { id: "discardedInterview", label: "Discarded after interview", rank: 3, tone: "muted" },
];

const ADVANCED = new Set(["INTERVIEW", "OFFER", "HIRED"]);

// Discarded (withdrawn, or the posting closed) is not by itself a proven
// submission: the core counts it in neither `submitted` nor `decided`
// (modes/patterns.md). A Discarded row stays under Submitted only when the
// status log shows it reached one of these; otherwise it leaves from Tracked.
const SUBMITTED_OR_LATER = new Set(["APPLIED", "TIMEOUT", "OFFLINE", "RESPONDED", "ASSESSMENT", "INTERVIEW", "OFFER", "HIRED", "REJECTED"]);

const LEAVES = [
  "skip",
  "evaluated",
  "speculative",
  "other",
  "discardedEarly",
  "waiting",
  "screening",
  "assessment",
  "interview",
  "offer",
  "hired",
  "rejectedApply",
  "rejectedInterview",
  "discarded",
  "discardedInterview",
];

/**
 * Canonical status token via the shared alias table.
 * Trailing dates come off first (states.yml forbids them; real trackers
 * still carry "Interview 2026-08-20") so canonStatus sees an exact key —
 * same strip awaiting.mjs uses before folding.
 * @param {string} raw
 * @returns {string}
 */
export function statusToken(raw) {
  const base = String(raw ?? "")
    .replace(/\s+\d{4}-\d{2}-\d{2}\s*$/, "")
    .trim();
  const c = canonStatus(base);
  // Pass-through uppercases the raw input, so markdown bold that foldStatus
  // already stripped for alias lookup can survive on English stage names
  // ("**Rejected**" → "**REJECTED**"). Leaf equality needs a clean token;
  // Analytics stage bars use .includes() and tolerate the bold.
  const cleaned = c.replace(/\*\*/g, "").trim();
  return cleaned.split(/[\s/]/)[0] || "EVALUATED";
}

/**
 * Parse data/status-log.tsv. Skips a header row (non-numeric col 0).
 *
 * The ledger is folded per tracker row the way funnel-stages.mjs
 * parseStatusLogStages() folds it for the headline tiles, so the Sankey and
 * the tiles read the same history: a `to` of `-` (set-status --undo) drops
 * the row's latest observation, the next line's restated `from` proves
 * nothing, and a `correction` row replaces the latest observation of the
 * same stage. Mirrored rather than imported because this module is pure
 * browser-side code and funnel-stages.mjs lives in the CLI root; a parity
 * test keeps the two folds identical.
 * @param {string} tsv
 * @returns {Array<{num: number, date: string, from: string, to: string, source: string, note: string}>}
 */
export function parseStatusLog(tsv) {
  const byNum = new Map();
  const retracted = new Map();
  for (const line of String(tsv ?? "").replace(/\r/g, "").split("\n")) {
    if (!line.trim()) continue;
    const cols = line.split("\t").map((c) => c.trim());
    if (!/^\d+$/.test(cols[0] ?? "")) continue;
    const row = {
      num: Number(cols[0]),
      date: cols[1] ?? "",
      from: cols[2] ?? "",
      to: cols[3] ?? "",
      source: cols[4] ?? "",
      note: cols[5] ?? "",
    };
    if (!row.date || !row.from || !row.to) continue;
    if (!byNum.has(row.num)) byNum.set(row.num, []);
    const observations = byNum.get(row.num);
    if (row.to === "-") {
      const dropped = observations.pop();
      // A same-stage rewrite proves the stage either way, so undoing it
      // retracts nothing.
      if (dropped && dropped.from.toUpperCase() !== dropped.to.toUpperCase()) {
        if (!retracted.has(row.num)) retracted.set(row.num, new Set());
        retracted.get(row.num).add(dropped.to.toUpperCase());
      }
      continue;
    }
    const stale = retracted.get(row.num);
    retracted.delete(row.num);
    if (stale?.has(row.from.toUpperCase())) row.from = "-";
    const corrected = row.source === "correction" ? observations.map((o) => o.to).lastIndexOf(row.to) : -1;
    if (corrected === -1) observations.push(row);
    else {
      // A correction restates the date, not the history: it carries `-` as
      // its from, so keep the replaced observation's (as funnel-velocity does).
      row.from = observations[corrected].from;
      observations[corrected] = row;
    }
  }
  return [...byNum.values()].flat();
}

/**
 * @param {number} num
 * @param {SankeyLogRow[]} log
 * @returns {boolean}
 */
function logReachedAdvanced(num, log) {
  for (const row of log) {
    if (row.num !== num) continue;
    if (ADVANCED.has(statusToken(row.from)) || ADVANCED.has(statusToken(row.to))) return true;
  }
  return false;
}

/**
 * @param {number} num
 * @param {SankeyLogRow[]} log
 * @returns {boolean}
 */
function logReachedSubmitted(num, log) {
  return log.some(
    (row) =>
      row.num === num &&
      (SUBMITTED_OR_LATER.has(statusToken(row.from)) || SUBMITTED_OR_LATER.has(statusToken(row.to))),
  );
}

/**
 * Exclusive leaf for one tracker row.
 * @param {SankeyApp} app
 * @param {SankeyLogRow[]} log
 * @returns {string}
 */
export function classifyLeaf(app, log) {
  const num = Number(app.n);
  const status = statusToken(app.status);
  const reachedInterview = ADVANCED.has(status) || logReachedAdvanced(num, log);

  if (status === "SKIP") return "skip";
  if (status === "EVALUATED") return "evaluated";
  // A create-a-role pitch: live, but nothing has been submitted to a posting.
  if (status === "SPECULATIVE") return "speculative";
  if (status === "APPLIED") return "waiting";
  if (status === "RESPONDED") return "screening";
  if (status === "ASSESSMENT") return "assessment";
  if (status === "INTERVIEW") return "interview";
  if (status === "OFFER") return "offer";
  if (status === "HIRED") return "hired";
  if (status === "REJECTED" || status === "TIMEOUT" || status === "OFFLINE") return reachedInterview ? "rejectedInterview" : "rejectedApply";
  if (status === "DISCARDED") {
    if (reachedInterview) return "discardedInterview";
    return logReachedSubmitted(num, log) ? "discarded" : "discardedEarly";
  }
  return "other";
}

/**
 * @param {SankeyApp[]} apps
 * @param {SankeyLogRow[]} [log]
 * @returns {{ nodes: SankeyNode[], links: SankeyLink[], total: number }}
 */
export function buildPipelineSankey(apps, log = []) {
  const rows = Array.isArray(apps) ? apps : [];
  const ledger = Array.isArray(log) ? log : [];
  const counts = Object.fromEntries(LEAVES.map((id) => [id, 0]));
  for (const app of rows) {
    const leaf = classifyLeaf(app, ledger);
    counts[leaf] = (counts[leaf] ?? 0) + 1;
  }

  const engaged =
    counts.screening +
    counts.assessment +
    counts.interview +
    counts.offer +
    counts.hired +
    counts.rejectedInterview +
    counts.discardedInterview;
  const submitted = counts.waiting + engaged + counts.rejectedApply + counts.discarded;
  const values = {
    tracked: rows.length,
    skip: counts.skip,
    evaluated: counts.evaluated,
    speculative: counts.speculative,
    other: counts.other,
    discardedEarly: counts.discardedEarly,
    submitted,
    waiting: counts.waiting,
    engaged,
    rejectedApply: counts.rejectedApply,
    discarded: counts.discarded,
    screening: counts.screening,
    assessment: counts.assessment,
    interview: counts.interview,
    offer: counts.offer,
    hired: counts.hired,
    rejectedInterview: counts.rejectedInterview,
    discardedInterview: counts.discardedInterview,
  };

  const nodes = NODE_DEFS.map((def) => ({ ...def, value: values[def.id] ?? 0 })).filter((n) => n.value > 0);

  const rawLinks = [
    { source: "tracked", target: "skip", value: values.skip },
    { source: "tracked", target: "evaluated", value: values.evaluated },
    { source: "tracked", target: "speculative", value: values.speculative },
    { source: "tracked", target: "other", value: values.other },
    { source: "tracked", target: "discardedEarly", value: values.discardedEarly },
    { source: "tracked", target: "submitted", value: values.submitted },
    { source: "submitted", target: "waiting", value: values.waiting },
    { source: "submitted", target: "engaged", value: values.engaged },
    { source: "submitted", target: "rejectedApply", value: values.rejectedApply },
    { source: "submitted", target: "discarded", value: values.discarded },
    { source: "engaged", target: "screening", value: values.screening },
    { source: "engaged", target: "assessment", value: values.assessment },
    { source: "engaged", target: "interview", value: values.interview },
    { source: "engaged", target: "offer", value: values.offer },
    { source: "engaged", target: "hired", value: values.hired },
    { source: "engaged", target: "rejectedInterview", value: values.rejectedInterview },
    { source: "engaged", target: "discardedInterview", value: values.discardedInterview },
  ];
  const live = new Set(nodes.map((n) => n.id));
  const links = rawLinks.filter((l) => l.value > 0 && live.has(l.source) && live.has(l.target));

  return { nodes, links, total: rows.length };
}

/**
 * Horizontal Sankey positions + ribbon paths. Empty nodes already dropped.
 * @param {{ nodes: SankeyNode[], links: SankeyLink[] }} graph
 * @param {{ width?: number, height?: number, padding?: { top: number, right: number, bottom: number, left: number }, nodeWidth?: number, nodeGap?: number }} [opts]
 */
export function layoutSankey(graph, opts = {}) {
  const width = opts.width ?? 920;
  const height = opts.height ?? 420;
  const padding = opts.padding ?? { top: 20, right: 168, bottom: 20, left: 96 };
  const nodeWidth = opts.nodeWidth ?? 18;
  const nodeGap = opts.nodeGap ?? 14;

  const nodes = Array.isArray(graph?.nodes) ? graph.nodes.filter((n) => n.value > 0) : [];
  const links = Array.isArray(graph?.links) ? graph.links.filter((l) => l.value > 0) : [];
  if (nodes.length === 0) {
    return { nodes: [], links: [], width, height, scale: 0 };
  }

  const ranks = [...new Set(nodes.map((n) => n.rank))].sort((a, b) => a - b);
  const innerW = Math.max(1, width - padding.left - padding.right - nodeWidth);
  const innerH = Math.max(1, height - padding.top - padding.bottom);
  const rankGap = ranks.length > 1 ? innerW / (ranks.length - 1) : 0;

  let scale = Infinity;
  for (const r of ranks) {
    const group = nodes.filter((n) => n.rank === r);
    const sum = group.reduce((s, n) => s + n.value, 0);
    const gaps = Math.max(0, group.length - 1) * nodeGap;
    if (sum > 0) scale = Math.min(scale, (innerH - gaps) / sum);
  }
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;

  const order = new Map(NODE_DEFS.map((d, i) => [d.id, i]));
  const positioned = [];
  const byId = new Map();
  for (const r of ranks) {
    const group = nodes.filter((n) => n.rank === r).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const totalH = group.reduce((s, n) => s + n.value * scale, 0) + Math.max(0, group.length - 1) * nodeGap;
    let y = padding.top + Math.max(0, innerH - totalH) / 2;
    const x = padding.left + ranks.indexOf(r) * rankGap;
    for (const n of group) {
      const h = n.value * scale;
      const node = { ...n, x, y, width: nodeWidth, height: h };
      positioned.push(node);
      byId.set(n.id, node);
      y += h + nodeGap;
    }
  }

  const srcUsed = new Map(positioned.map((n) => [n.id, 0]));
  const tgtUsed = new Map(positioned.map((n) => [n.id, 0]));
  const ordered = [...links].sort((a, b) => {
    const sa = byId.get(a.source);
    const sb = byId.get(b.source);
    const ta = byId.get(a.target);
    const tb = byId.get(b.target);
    return (sa?.y ?? 0) - (sb?.y ?? 0) || (ta?.y ?? 0) - (tb?.y ?? 0);
  });

  const laidLinks = [];
  for (const l of ordered) {
    const s = byId.get(l.source);
    const t = byId.get(l.target);
    if (!s || !t) continue;
    const thick = l.value * scale;
    const sy0 = s.y + (srcUsed.get(s.id) ?? 0);
    const ty0 = t.y + (tgtUsed.get(t.id) ?? 0);
    srcUsed.set(s.id, (srcUsed.get(s.id) ?? 0) + thick);
    tgtUsed.set(t.id, (tgtUsed.get(t.id) ?? 0) + thick);
    const x0 = s.x + s.width;
    const x1 = t.x;
    const mx = (x0 + x1) / 2;
    const sy1 = sy0 + thick;
    const ty1 = ty0 + thick;
    const d = `M${x0},${sy0} C${mx},${sy0} ${mx},${ty0} ${x1},${ty0} L${x1},${ty1} C${mx},${ty1} ${mx},${sy1} ${x0},${sy1} Z`;
    laidLinks.push({ ...l, d, thickness: thick });
  }

  return { nodes: positioned, links: laidLinks, width, height, scale };
}
