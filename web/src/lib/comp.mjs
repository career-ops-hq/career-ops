// Structured pay (comp_* fields) for the web UI: annualize, format, and
// aggregate for the pipeline table, the report page and /analytics.
//
// Pure JS with no I/O so the pages and `node --test` share one implementation
// (same pattern as funnel-tiles.mjs). The comp_* values come from the tracker
// index (tracker.mjs query --json), never from a model call.

/** Working hours per year used to annualize hourly pay (40 h x 52 weeks). */
export const HOURS_PER_YEAR = 2080;

/** Minimum fit score for "fit yes". */
export const FIT_THRESHOLD = 3.5;

/**
 * comp_source values that mean the posting states the pay. Mirrors
 * POSTED_SOURCES in lib/comp-fields.mjs: under pay-transparency laws a posted
 * range is the norm and the primary figure, so both values are one "posted"
 * source everywhere in the UI.
 */
export const POSTED_SOURCES = ["jd_stated", "jd_transparency_law"];
export const isPosted = (source) => POSTED_SOURCES.includes(source);

const POSTED_BADGE = { label: "posted", tone: "good", title: "The employer's own posted figure" };

/** Short badge label + Badge tone per comp_source. */
export const SOURCE_BADGES = {
  jd_stated: POSTED_BADGE,
  jd_transparency_law: POSTED_BADGE,
};

/** Full label per comp_source. */
export const SOURCE_LABELS = {
  jd_stated: "posted",
  jd_transparency_law: "posted",
  estimate: "not posted",
  none: "not posted",
};

/** Filter keys used in the ?src= URL param, mapped to the comp_source values they match. */
export const SOURCE_FILTERS = {
  posted: POSTED_SOURCES,
  none: ["none", "estimate"],
};

/** ?src= value -> SOURCE_FILTERS key; the retired "stated"/"law" keys mean posted. */
export function sourceFilterKey(raw) {
  const k = String(raw ?? "").toLowerCase();
  if (k === "stated" || k === "law") return "posted";
  return Object.prototype.hasOwnProperty.call(SOURCE_FILTERS, k) ? k : null;
}

const CURRENCY_PREFIX = { USD: "$", CAD: "C$", AUD: "A$", NZD: "NZ$", EUR: "€", GBP: "£" };

function posNum(v) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** One pay figure as a yearly amount. Hourly values are x HOURS_PER_YEAR. */
export function annualize(value, period) {
  const n = posNum(value);
  if (n == null) return null;
  return period === "hour" ? n * HOURS_PER_YEAR : n;
}

/**
 * Annualized range for a row carrying comp_* fields, or null when the row has
 * no posted figure. Pay is only what the posting states: a market `estimate`,
 * `none` or a missing comp_source is no pay value.
 *
 * When the tracker index carries the core's normalised salary_* columns
 * (tracker.mjs payForReport -> lib/comp-fields.mjs normalizeSalary: annual,
 * profile currency, base where an OTE split is stated) those win, so every
 * page compares the same numbers the scorer used. Otherwise the raw comp_*
 * figures are annualised here (older index, or a row with no profile).
 *
 * This is the comparison value (annual, profile currency). The figure to show
 * is postedPay(). Null when the posting states no period or no currency: the
 * figure is still posted, but it is not compared.
 *
 * @returns {{min:number,max:number,mid:number,currency:string|null,hourly:boolean,source:string,basis:string|null,converted:boolean,fxRate:number|null,fxDate:string|null,normalized:boolean,posted:boolean,flags:string[],cited:string|null,paySource?:string|null,periodOriginal?:string|null,location?:string|null,bands?:{label:string|null,min:number|null,max:number|null,period:string,currency:string|null}[]}|null}
 */
export function payRange(row) {
  if (!row || !isPosted(row.comp_source)) return null;
  if ((row.comp_period !== "year" && row.comp_period !== "hour") || !row.comp_currency) return null;
  const sMin = posNum(row.salary_min);
  const sMax = posNum(row.salary_max);
  if (sMin != null || sMax != null) {
    let lo = sMin ?? sMax;
    let hi = sMax ?? sMin;
    if (lo > hi) [lo, hi] = [hi, lo];
    const cur = row.salary_currency || row.comp_currency || null;
    return {
      min: lo,
      max: hi,
      mid: posNum(row.salary_mid) ?? (lo + hi) / 2,
      currency: cur,
      hourly: row.comp_period === "hour",
      source: row.comp_source,
      basis: row.salary_basis || row.comp_type || null,
      converted: Boolean(row.comp_currency && cur && row.comp_currency !== cur),
      fxRate: posNum(row.pay_fx_rate),
      fxDate: row.pay_fx_date || null,
      normalized: true,
      posted: isPosted(row.comp_source),
      flags: row.salary_flags ? String(row.salary_flags).split(",").filter(Boolean) : [],
      cited: row.comp_cited || null,
      paySource: row.pay_source || null,
      periodOriginal: row.period_original || null,
      location: row.pay_location || null,
      bands: payBands(row.pay_bands),
    };
  }
  let min = annualize(row.comp_min, row.comp_period);
  let max = annualize(row.comp_max, row.comp_period);
  if (min == null && max == null) return null;
  if (min == null) min = max;
  if (max == null) max = min;
  if (min > max) [min, max] = [max, min];
  return {
    min,
    max,
    mid: (min + max) / 2,
    currency: row.comp_currency || null,
    hourly: row.comp_period === "hour",
    source: row.comp_source,
    basis: row.comp_type || null,
    converted: false,
    fxRate: null,
    fxDate: null,
    normalized: false,
    posted: isPosted(row.comp_source),
    flags: max / min >= 1.5 ? ["wide_range"] : [],
    cited: null,
    paySource: row.pay_source || null,
    periodOriginal: row.period_original || null,
    location: row.pay_location || null,
    bands: payBands(row.pay_bands),
  };
}

/**
 * The pay the posting states, as posted: its own figures, currency and
 * period (null when it states none), the posted text, and where it came
 * from. Null when nothing is posted.
 *
 * @returns {{min:number|null,max:number|null,currency:string|null,period:string|null,type:string|null,text:string|null,source:string|null}|null}
 */
export function postedPay(row) {
  if (!row || !isPosted(row.comp_source)) return null;
  const min = posNum(row.comp_min);
  const max = posNum(row.comp_max);
  if (min == null && max == null) return null;
  return {
    min,
    max,
    currency: row.comp_currency || null,
    period: row.comp_period === "year" || row.comp_period === "hour" ? row.comp_period : null,
    type: row.comp_type || null,
    text: row.comp_cited || row.pay_raw || null,
    source: row.pay_source || null,
  };
}

function exact(n) {
  if (n >= 1000) return null;
  return String(Math.round(n * 100) / 100);
}

/** "$59-$89/h", "C$100K-C$140K/yr", "$30-$35 (period not stated)", "150K-200K (currency not stated)". */
export function formatPosted(p) {
  if (!p) return "";
  const one = (n) => {
    if (n == null) return null;
    const small = exact(n);
    if (small == null) return p.currency ? formatMoney(n, p.currency) : `${Math.round(n / 1000)}K`;
    const prefix = CURRENCY_PREFIX[p.currency] ?? "";
    return prefix ? `${prefix}${small}` : p.currency ? `${small} ${p.currency}` : small;
  };
  const lo = one(p.min);
  const hi = one(p.max);
  let body = lo && hi ? (lo === hi ? lo : `${lo}-${hi}`) : lo ? `from ${lo}` : `up to ${hi}`;
  if (p.period === "hour") body += "/h";
  else if (p.period === "year") body += "/yr";
  const missing = [p.period ? null : "period", p.currency ? null : "currency"].filter(Boolean);
  return missing.length ? `${body} (${missing.join(" and ")} not stated)` : body;
}

/** Every posted location band from the index's pay_bands JSON; [] when absent or malformed. */
export function payBands(json) {
  if (!json) return [];
  try {
    const list = JSON.parse(json);
    return Array.isArray(list) ? list.filter((b) => b && (posNum(b.min) != null || posNum(b.max) != null)) : [];
  } catch {
    return [];
  }
}

/** "$150K", "$1.2M", "C$95K". Unknown currencies get an ISO-code suffix. */
export function formatMoney(n, currency) {
  if (n == null || !Number.isFinite(n)) return "—";
  const cur = currency || "USD";
  const prefix = CURRENCY_PREFIX[cur] ?? "";
  let body;
  if (n >= 999_500) body = `${trim(n / 1_000_000)}M`;
  else if (n >= 1000) body = `${Math.round(n / 1000)}K`;
  else body = String(Math.round(n));
  return prefix ? `${prefix}${body}` : `${body} ${cur}`;
}

function trim(x) {
  return x.toFixed(x >= 10 ? 0 : 1).replace(/\.0$/, "");
}

/** "$150K-$200K" (or "$150K" when min equals max), or "" for no range. */
export function formatPayRange(range) {
  if (!range) return "";
  const lo = formatMoney(range.min, range.currency);
  const hi = formatMoney(range.max, range.currency);
  return lo === hi ? lo : `${lo}-${hi}`;
}

// ── Profile target / floor ─────────────────────────────────────────

const MONEY_RE = /(?:[A-Z]{0,2}\$|€|£)?\s?\d[\d,]*(?:\.\d+)?\s?[kKmM]?\b/g;

function moneyTokens(text) {
  const out = [];
  for (const m of text.matchAll(MONEY_RE)) {
    const tok = m[0];
    const num = /(\d[\d,]*(?:\.\d+)?)\s?([kKmM])?/.exec(tok);
    if (!num) continue;
    let n = parseFloat(num[1].replace(/,/g, ""));
    const unit = (num[2] || "").toLowerCase();
    if (unit === "k") n *= 1000;
    if (unit === "m") n *= 1_000_000;
    const money = /[$€£]/.test(tok) || Boolean(unit);
    out.push({ n, money, unit, index: m.index, end: m.index + tok.length, bare: !unit && n < 1000 });
  }
  return out;
}

/**
 * Parse a free-text profile amount or range ("$180K-240K total comp",
 * "150000-200000", "$120K"). Returns the first range, else the first money
 * figure, else null. A K on the upper bound applies to a bare lower bound.
 *
 * @returns {{min:number,max:number}|null}
 */
export function parseProfileAmount(text) {
  if (text == null) return null;
  if (typeof text === "number") return text > 0 ? { min: text, max: text } : null;
  if (typeof text !== "string") return null;
  const s = text.replace(/[‒-―−]/g, "-");
  const toks = moneyTokens(s);
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    const between = s.slice(a.end, b.index);
    if (!/^\s*(?:-|to)\s*$/i.test(between)) continue;
    let lo = a.n;
    if (a.bare && b.unit === "k") lo *= 1000;
    if (lo >= 1000 && b.n >= lo && (a.money || b.money || (lo >= 10_000 && b.n >= 10_000))) {
      return { min: lo, max: b.n };
    }
  }
  const first = toks.find((t) => (t.money && t.n >= 1000) || t.n >= 10_000);
  return first ? { min: first.n, max: first.n } : null;
}

/**
 * The user's comp target and floor from config/profile.yml `compensation`.
 * Floor is the first figure in `minimum` (the walk-away number); when that is
 * missing or not numeric it falls back to the low end of `target_range`.
 *
 * @returns {{currency:string,targetMin:number|null,targetMax:number|null,floor:number|null,floorFrom:"minimum"|"target_range"|null,targetText:string,minimumText:string}}
 */
export function profileComp(compensation) {
  const c = compensation && typeof compensation === "object" ? compensation : {};
  const targetText = typeof c.target_range === "string" ? c.target_range : c.target_range != null ? String(c.target_range) : "";
  const minimumText = typeof c.minimum === "string" ? c.minimum : c.minimum != null ? String(c.minimum) : "";
  const target = parseProfileAmount(c.target_range);
  const minimum = parseProfileAmount(c.minimum);
  const currency = typeof c.currency === "string" && /^[A-Za-z]{3}$/.test(c.currency.trim()) ? c.currency.trim().toUpperCase() : "USD";
  let floor = null;
  let floorFrom = null;
  if (minimum) {
    floor = minimum.min;
    floorFrom = "minimum";
  } else if (target) {
    floor = target.min;
    floorFrom = "target_range";
  }
  return {
    currency,
    targetMin: target ? target.min : null,
    targetMax: target ? target.max : null,
    floor,
    floorFrom,
    targetText,
    minimumText,
  };
}

// ── Aggregation for /analytics ─────────────────────────────────────

/** Linear-interpolated quantile of a sorted numeric array (q in 0..1). */
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** {n, q1, median, q3} of the values, or n=0 with nulls. */
export function summarize(values) {
  const s = [...values].sort((a, b) => a - b);
  return { n: s.length, q1: quantile(s, 0.25), median: quantile(s, 0.5), q3: quantile(s, 0.75) };
}

function scoreOf(row) {
  const m = String(row.score ?? "").match(/(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : NaN;
}

/**
 * Compensation analytics over tracker rows (each with id/company/role/score
 * and comp_* fields). Only scored rows count. Comparisons against the floor
 * use rows in the profile currency only; other currencies are counted in
 * `otherCurrency` and left out of the stats.
 *
 * @param {object[]} rows
 * @param {ReturnType<typeof profileComp>} profile
 * @param {{fitThreshold?:number, bucketSize?:number}} [opts]
 */
export function compAnalytics(rows, profile, opts = {}) {
  const fitThreshold = opts.fitThreshold ?? FIT_THRESHOLD;
  const bucketSize = opts.bucketSize ?? 25_000;
  const currency = profile?.currency || "USD";
  const floor = profile?.floor ?? null;

  const scored = rows.filter((r) => !Number.isNaN(scoreOf(r)));
  const withPay = [];
  let noPay = 0;
  let notCompared = 0;
  let otherCurrency = 0;
  for (const r of scored) {
    const range = payRange(r);
    if (!range) {
      if (postedPay(r)) notCompared++;
      else noPay++;
      continue;
    }
    if ((range.currency || "USD") !== currency) {
      otherCurrency++;
      continue;
    }
    withPay.push({ row: r, range, score: scoreOf(r) });
  }

  const midsFor = (source) =>
    summarize(withPay.filter((x) => source == null || x.range.source === source).map((x) => x.range.mid));
  const bySource = {
    all: midsFor(null),
    posted: summarize(withPay.filter((x) => isPosted(x.range.source)).map((x) => x.range.mid)),
  };

  const buckets = [];
  if (withPay.length) {
    const mids = withPay.map((x) => x.range.mid);
    const start = Math.floor(Math.min(...mids) / bucketSize) * bucketSize;
    const end = Math.floor(Math.max(...mids) / bucketSize) * bucketSize;
    for (let lo = start; lo <= end; lo += bucketSize) {
      buckets.push({ lo, hi: lo + bucketSize, n: mids.filter((m) => m >= lo && m < lo + bucketSize).length });
    }
  }

  let belowFloor = 0;
  let clearsFloor = 0;
  let meetsTarget = 0;
  const fitYesPayNo = [];
  if (floor != null) {
    for (const x of withPay) {
      if (x.range.max < floor) belowFloor++;
      else clearsFloor++;
      if (profile.targetMin != null && x.range.mid >= profile.targetMin) meetsTarget++;
      if (x.score >= fitThreshold && x.range.max < floor) {
        fitYesPayNo.push({
          id: String(x.row.id ?? x.row.n ?? ""),
          company: x.row.company ?? "",
          role: x.row.role ?? "",
          score: x.score,
          range: x.range,
          gap: floor - x.range.max,
        });
      }
    }
    fitYesPayNo.sort((a, b) => b.score - a.score || a.gap - b.gap);
  }

  return {
    currency,
    fitThreshold,
    scored: scored.length,
    withPay: withPay.length,
    noPay,
    notCompared,
    otherCurrency,
    bySource,
    buckets,
    floor,
    belowFloor,
    clearsFloor,
    meetsTarget,
    fitYesPayNo,
  };
}

// ── Salary view (/salary) ──────────────────────────────────────────

/** Group-by keys the Salary view offers. */
export const SALARY_GROUPS = ["role", "company", "location"];

// Level words carry no role family: "Senior Manager, AML Analytics" and
// "AML Analytics Manager" both land in "aml analytics manager".
const LEVEL_RE = /\b(?:senior|sr|junior|jr|lead|principal|staff|associate|assistant|avp|svp|evp|vp|vice president|executive|head of|chief|director|i{1,3}|iv|[1-5])\b\.?/gi;

const LOCATION_WORD_RE = /\b(?:remote|hybrid|on-?site|united states|usa|canada)\b/i;
const STATE_RE = /^\s*(?:[A-Z][a-z]+(?: [A-Z][a-z]+)*,?\s+)?[A-Z]{2}\s*$/;
const isLocationPart = (p) => LOCATION_WORD_RE.test(p) || STATE_RE.test(p);

/**
 * Role family for grouping: lower-case title without level words, a trailing
 * location/requisition part, or punctuation. "" when nothing is left.
 */
export function roleFamily(title) {
  if (!title) return "";
  let t = String(title).replace(/\(.*?\)|\[.*?\]/g, " ");
  // "AML Analyst - Remote, Kuala Lumpur": drop a trailing location part only.
  const parts = t.split(/\s[-|–—]\s|,\s+/);
  const cut = parts.findIndex((p, i) => i > 0 && isLocationPart(p));
  t = (cut === -1 ? parts : parts.slice(0, cut)).join(" ").toLowerCase();
  t = t.replace(LEVEL_RE, " ").replace(/[^a-z0-9&/+ ]+/g, " ").replace(/\s+/g, " ").trim();
  return t;
}

/** First location of a multi-location string ("Chicago, IL; New York" -> "Chicago, IL"). */
export function locationLabel(loc) {
  if (!loc) return "";
  return String(loc).split(/\s*[;|]\s*/)[0].trim();
}

function groupKey(row, groupBy) {
  if (groupBy === "company") return row.company || "";
  if (groupBy === "location") return locationLabel(row.location) || "";
  return roleFamily(row.role) || (row.role ? String(row.role).toLowerCase() : "");
}

/**
 * Rows and grouped ranges for the Salary view. Uses payRange() (the core's
 * normalised salary when present), keeps rows in the profile currency only,
 * and compares each against the profile floor and target.
 *
 * @param {object[]} rows  tracker rows (tracker.mjs query --json)
 * @param {ReturnType<typeof profileComp>} profile
 * @param {{groupBy?:string, source?:string|string[]|null, status?:string|null, q?:string, location?:string}} [f]
 */
export function salaryView(rows, profile, f = {}) {
  const currency = profile?.currency || "USD";
  const floor = profile?.floor ?? null;
  const targetMin = profile?.targetMin ?? null;
  const groupBy = SALARY_GROUPS.includes(f.groupBy) ? f.groupBy : "role";
  const needle = (f.q || "").trim().toLowerCase();
  const locNeedle = (f.location || "").trim().toLowerCase();

  const counts = { total: rows.length, withPay: 0, noPay: 0, notCompared: 0, otherCurrency: 0, filteredOut: 0 };
  const out = [];
  for (const r of rows) {
    const range = payRange(r);
    if (!range) {
      if (postedPay(r)) counts.notCompared++;
      else counts.noPay++;
      continue;
    }
    if ((range.currency || "USD") !== currency) { counts.otherCurrency++; continue; }
    counts.withPay++;
    const status = String(r.status || "");
    const sources = f.source == null ? null : Array.isArray(f.source) ? f.source : [f.source];
    const keep = (!sources || sources.includes(r.comp_source))
      && (!f.status || status.toLowerCase() === String(f.status).toLowerCase())
      && (!needle || `${r.company || ""} ${r.role || ""}`.toLowerCase().includes(needle))
      && (!locNeedle || String(r.location || "").toLowerCase().includes(locNeedle));
    if (!keep) { counts.filteredOut++; continue; }
    out.push({
      id: String(r.id ?? r.n ?? ""),
      company: r.company || "",
      role: r.role || "",
      location: locationLabel(r.location),
      status,
      score: scoreOf(r),
      range,
      posted: postedPay(r),
      reachesFloor: floor == null ? null : range.max >= floor,
      meetsTarget: targetMin == null ? null : range.mid >= targetMin,
      gapToTarget: targetMin == null ? null : range.mid - targetMin,
    });
  }

  const byKey = new Map();
  for (const x of out) {
    const key = groupKey(x, groupBy) || "(unknown)";
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(x);
  }
  const groups = [...byKey.entries()].map(([key, items]) => {
    const mids = summarize(items.map((x) => x.range.mid));
    return {
      key,
      n: items.length,
      min: Math.min(...items.map((x) => x.range.min)),
      max: Math.max(...items.map((x) => x.range.max)),
      q1: mids.q1,
      median: mids.median,
      q3: mids.q3,
      reachFloor: floor == null ? null : items.filter((x) => x.reachesFloor).length,
      meetTarget: targetMin == null ? null : items.filter((x) => x.meetsTarget).length,
      gapToTarget: targetMin == null || mids.median == null ? null : mids.median - targetMin,
      ids: items.map((x) => x.id),
    };
  });
  groups.sort((a, b) => b.n - a.n || (b.median ?? 0) - (a.median ?? 0) || a.key.localeCompare(b.key));
  out.sort((a, b) => b.range.mid - a.range.mid);

  const all = summarize(out.map((x) => x.range.mid));
  return {
    currency,
    groupBy,
    floor,
    targetMin,
    targetMax: profile?.targetMax ?? null,
    counts,
    shown: out.length,
    median: all.median,
    reachFloor: floor == null ? null : out.filter((x) => x.reachesFloor).length,
    meetTarget: targetMin == null ? null : out.filter((x) => x.meetsTarget).length,
    scaleMin: out.length ? Math.min(...out.map((x) => x.range.min)) : null,
    scaleMax: out.length ? Math.max(...out.map((x) => x.range.max)) : null,
    groups,
    rows: out,
  };
}

/**
 * `tracker.mjs query` rows carry no location; take the tracker's Location cell
 * from the parsed applications, matched by row number. A number two tracker rows
 * share matches neither, so no row shows another one's location. Company and role
 * must agree too: the index can keep a row the web parser skips.
 */
export function withLocations(rows, applications) {
  const byId = new Map();
  for (const a of applications) {
    const n = Number.parseInt(a.n, 10);
    byId.set(n, byId.has(n) ? null : a);
  }
  const agrees = (x, y) => x == null || y == null || String(x).trim() === String(y).trim();
  return rows.map((r) => {
    const a = byId.get(Number(r.id));
    const own = a && agrees(a.company, r.company) && agrees(a.role, r.role);
    return { ...r, location: (own && a.location) || null };
  });
}

/**
 * The `compensation` block of the parsed profile. A missing file is a fresh
 * setup; any other read or parse failure is returned for the page to show.
 */
export function readCompensation(loadProfile) {
  try {
    const parsed = loadProfile();
    const isMap = parsed && typeof parsed === "object" && !Array.isArray(parsed);
    return { compensation: (isMap && parsed.compensation) || null, error: null };
  } catch (err) {
    if (err?.code === "ENOENT") return { compensation: null, error: null };
    return { compensation: null, error: String(err?.message ?? err) };
  }
}
