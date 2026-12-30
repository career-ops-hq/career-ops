// Tests for the web pay helpers (annualize, format, profile floor) and the
// /analytics compensation aggregation.
//
// Run:  node --test tests/lib/comp.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HOURS_PER_YEAR,
  annualize,
  payRange,
  postedPay,
  formatMoney,
  formatPayRange,
  parseProfileAmount,
  profileComp,
  quantile,
  summarize,
  compAnalytics,
  roleFamily,
  locationLabel,
  salaryView,
  withLocations,
  readCompensation,
  compQueryResult,
  SOURCE_FILTERS,
  SOURCE_BADGES,
  sourceFilterKey,
} from "../../src/lib/comp.mjs";
import { parseProfileAmount as coreAmount, profileTarget } from "../../../lib/comp-fields.mjs";

const row = (over = {}) => ({
  id: 1,
  company: "Acme",
  role: "Analyst",
  score: "4.0/5",
  comp_min: 150000,
  comp_max: 200000,
  comp_currency: "USD",
  comp_period: "year",
  comp_type: "base",
  comp_source: "jd_stated",
  ...over,
});

test("annualize: yearly unchanged, hourly x 2080, junk null", () => {
  assert.equal(HOURS_PER_YEAR, 2080);
  assert.equal(annualize(150000, "year"), 150000);
  assert.equal(annualize(50, "hour"), 104000);
  assert.equal(annualize(null, "year"), null);
  assert.equal(annualize(0, "year"), null);
  assert.equal(annualize("abc", "hour"), null);
});

test("payRange: annualized range with midpoint and hourly flag", () => {
  assert.deepEqual(payRange(row()), {
    min: 150000, max: 200000, mid: 175000, currency: "USD", hourly: false, source: "jd_stated",
    basis: "base", converted: false, fxRate: null, fxDate: null, normalized: false, posted: true, flags: [], cited: null,
    paySource: null, periodOriginal: null, location: null, bands: [],
  });
  const h = payRange(row({ comp_min: 40, comp_max: 50, comp_period: "hour" }));
  assert.equal(h.min, 83200);
  assert.equal(h.max, 104000);
  assert.equal(h.hourly, true);
});

test("payRange: single bound fills the other; none/missing is null", () => {
  const r = payRange(row({ comp_min: null, comp_max: 180000 }));
  assert.equal(r.min, 180000);
  assert.equal(r.max, 180000);
  assert.equal(payRange(row({ comp_source: "none" })), null);
  assert.equal(payRange(row({ comp_source: null })), null);
  assert.equal(payRange(row({ comp_min: null, comp_max: null })), null);
  assert.equal(payRange(null), null);
});

test("formatMoney / formatPayRange", () => {
  assert.equal(formatMoney(150000, "USD"), "$150K");
  assert.equal(formatMoney(1250000, "USD"), "$1.3M");
  assert.equal(formatMoney(95000, "CAD"), "C$95K");
  assert.equal(formatMoney(95000, "PLN"), "95K PLN");
  assert.equal(formatMoney(null, "USD"), "—");
  assert.equal(formatPayRange(payRange(row())), "$150K-$200K");
  assert.equal(formatPayRange(payRange(row({ comp_min: 180000, comp_max: 180000 }))), "$180K");
  assert.equal(formatPayRange(null), "");
});

test("parseProfileAmount: range, K on upper bound, first figure, plain number", () => {
  assert.deepEqual(parseProfileAmount("$150K-200K"), { min: 150000, max: 200000 });
  assert.deepEqual(parseProfileAmount("$180K-240K total comp (beat current ~$194K TC + 6% 401k match)"), { min: 180000, max: 240000 });
  assert.deepEqual(parseProfileAmount("150000-200000"), { min: 150000, max: 200000 });
  assert.deepEqual(parseProfileAmount("$120K"), { min: 120000, max: 120000 });
  assert.deepEqual(parseProfileAmount("Hold ~$200K TC; base may go below $162K"), { min: 200000, max: 200000 });
  assert.deepEqual(parseProfileAmount(130000), { min: 130000, max: 130000 });
  assert.equal(parseProfileAmount("negotiable"), null);
  assert.equal(parseProfileAmount(undefined), null);
});

test("profileComp: floor from minimum, else target low end", () => {
  const a = profileComp({ target_range: "$150K-200K", currency: "USD", minimum: "$120K" });
  assert.equal(a.floor, 120000);
  assert.equal(a.floorFrom, "minimum");
  assert.equal(a.targetMin, 150000);
  assert.equal(a.targetMax, 200000);
  const b = profileComp({ target_range: "$150K-200K", minimum: "flexible" });
  assert.equal(b.floor, 150000);
  assert.equal(b.floorFrom, "target_range");
  assert.equal(b.currency, "USD");
  const c = profileComp(null);
  assert.equal(c.floor, null);
  assert.equal(c.floorFrom, null);
});

test("quantile / summarize", () => {
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.deepEqual(summarize([4, 1, 3, 2, 5]), { n: 5, q1: 2, median: 3, q3: 4 });
});

test("compAnalytics: counts, source split, floor, fit-yes-pay-no", () => {
  const profile = profileComp({ target_range: "$150K-200K", currency: "USD", minimum: "$160K" });
  const rows = [
    row({ id: 1, score: "4.5/5", comp_min: 170000, comp_max: 210000 }),
    row({ id: 2, score: "4.0/5", comp_min: 120000, comp_max: 150000, comp_source: "jd_transparency_law" }),
    row({ id: 3, score: "2.0/5", comp_min: 90000, comp_max: 110000, comp_source: "estimate" }),
    row({ id: 4, score: "3.6/5", comp_min: 60, comp_max: 70, comp_period: "hour" }),
    row({ id: 5, score: "4.2/5", comp_source: "none", comp_min: null, comp_max: null }),
    row({ id: 6, score: "4.1/5", comp_currency: "CAD" }),
    row({ id: 7, score: "", comp_min: 100000, comp_max: 120000 }),
  ];
  const a = compAnalytics(rows, profile);
  assert.equal(a.scored, 6);
  // The estimate row is no pay value: it counts as no pay, never in the stats.
  assert.equal(a.withPay, 3);
  assert.equal(a.noPay, 2);
  assert.equal(a.otherCurrency, 1);
  assert.equal(a.bySource.all.n, 3);
  // Stated and transparency-law rows are one "posted" source.
  assert.equal(a.bySource.posted.n, 3);
  assert.equal("estimate" in a.bySource, false);
  assert.equal(a.floor, 160000);
  // tops: 210K, 150K, 145.6K (70 x 2080)
  assert.equal(a.clearsFloor, 1);
  assert.equal(a.belowFloor, 2);
  // mids: 190K, 135K, 135.2K vs target low 150K
  assert.equal(a.meetsTarget, 1);
  assert.deepEqual(a.fitYesPayNo.map((r) => r.id), ["2", "4"]);
  assert.equal(a.fitYesPayNo[0].gap, 10000);
  assert.equal(a.buckets.reduce((s, b) => s + b.n, 0), 3);
});

test("compAnalytics: no floor means no floor counts and an empty list", () => {
  const a = compAnalytics([row()], profileComp(null));
  assert.equal(a.floor, null);
  assert.equal(a.clearsFloor, 0);
  assert.equal(a.fitYesPayNo.length, 0);
  assert.equal(a.withPay, 1);
});

test("payRange: the core's normalised salary_* columns win over raw comp_*", () => {
  const r = payRange(row({
    comp_min: 100000, comp_max: 120000, comp_currency: "CAD",
    salary_min: 72000, salary_max: 86400, salary_mid: 79200, salary_currency: "USD",
    salary_basis: "base", salary_confidence: 0.77, pay_fx_rate: 0.72, pay_fx_date: "2026-12-01",
  }));
  assert.equal(r.min, 72000);
  assert.equal(r.max, 86400);
  assert.equal(r.mid, 79200);
  assert.equal(r.currency, "USD");
  assert.equal(r.converted, true);
  assert.equal("confidence" in r, false);
  assert.equal(r.fxRate, 0.72);
  assert.equal(r.fxDate, "2026-12-01");
  assert.equal(r.normalized, true);
  // An hourly posting normalised by the core keeps its hourly marker.
  const h = payRange(row({ comp_min: 40, comp_max: 50, comp_period: "hour", salary_min: 83200, salary_max: 104000, salary_mid: 93600, salary_currency: "USD" }));
  assert.equal(h.min, 83200);
  assert.equal(h.hourly, true);
  // comp_source none still means no pay, whatever salary_* says.
  assert.equal(payRange(row({ comp_source: "none", salary_min: 1, salary_max: 2 })), null);
});

test("roleFamily / locationLabel", () => {
  assert.equal(roleFamily("Senior Manager, AML Analytics"), "manager aml analytics");
  assert.equal(roleFamily("Sr. Manager - AML Analytics"), "manager aml analytics");
  assert.equal(roleFamily("AML Analyst with Mandarin - Remote, Kuala Lumpur"), "aml analyst with mandarin");
  assert.equal(roleFamily("Compliance Officer, Zimbabwe"), "compliance officer zimbabwe");
  assert.equal(roleFamily("Lead AML Analyst (Remote)"), "aml analyst");
  assert.equal(roleFamily("VP, Sanctions Screening Technology"), "sanctions screening technology");
  assert.equal(roleFamily(""), "");
  assert.equal(locationLabel("Chicago, IL; New York, NY"), "Chicago, IL");
  assert.equal(locationLabel(null), "");
});

test("salaryView: groups by role, company and location against the profile target", () => {
  const profile = profileComp({ target_range: "$180K - $240K", currency: "USD" });
  const rows = [
    row({ id: 1, company: "Acme", role: "Senior AML Analytics Manager", location: "Chicago, IL", comp_min: 180000, comp_max: 240000, status: "Evaluated" }),
    row({ id: 2, company: "Acme", role: "AML Analytics Manager", location: "Chicago, IL; Remote", comp_min: 150000, comp_max: 170000, status: "Applied" }),
    row({ id: 3, company: "Beta", role: "Sanctions Lead", location: "New York, NY", comp_min: 200000, comp_max: 260000, comp_source: "estimate" }),
    row({ id: 4, company: "Gamma", role: "Analyst", comp_source: "none" }),
    row({ id: 5, company: "Delta", role: "Analyst", comp_currency: "EUR", comp_min: 90000, comp_max: 100000 }),
  ];
  const v = salaryView(rows, profile);
  assert.equal(v.groupBy, "role");
  // The estimate row (Beta) is no pay value.
  assert.deepEqual(v.counts, { total: 5, withPay: 2, noPay: 2, notCompared: 0, otherCurrency: 1, filteredOut: 0 });
  assert.equal(v.floor, 180000);
  assert.equal(v.reachFloor, 1);
  assert.equal(v.meetTarget, 1);
  const mgr = v.groups.find((g) => g.key === "aml analytics manager");
  assert.equal(mgr.n, 2);
  assert.equal(mgr.min, 150000);
  assert.equal(mgr.max, 240000);
  assert.equal(mgr.median, 185000);
  assert.equal(mgr.gapToTarget, 5000);
  assert.equal(mgr.reachFloor, 1);

  const byCompany = salaryView(rows, profile, { groupBy: "company" });
  assert.deepEqual(byCompany.groups.map((g) => [g.key, g.n]), [["Acme", 2]]);
  const byLoc = salaryView(rows, profile, { groupBy: "location" });
  assert.deepEqual(byLoc.groups.map((g) => [g.key, g.n]), [["Chicago, IL", 2]]);

  const stated = salaryView(rows, profile, { source: SOURCE_FILTERS.posted });
  assert.equal(stated.shown, 2);
  assert.equal(stated.counts.filteredOut, 0);
  assert.equal(salaryView(rows, profile, { status: "applied" }).shown, 1);
  assert.equal(salaryView(rows, profile, { q: "beta" }).shown, 0);
  assert.equal(salaryView(rows, profile, { location: "new york" }).shown, 0);
  // Rows come back highest midpoint first.
  assert.deepEqual(v.rows.map((r) => r.id), ["1", "2"]);
});

test("posted ranges are one primary source in the UI", () => {
  assert.equal(SOURCE_BADGES.jd_stated.label, "posted");
  assert.equal(SOURCE_BADGES.jd_transparency_law.label, "posted");
  assert.equal(SOURCE_BADGES.estimate, undefined);
  assert.equal(sourceFilterKey("law"), "posted");
  assert.equal(sourceFilterKey("stated"), "posted");
  assert.equal(sourceFilterKey("est"), null);
  assert.equal(sourceFilterKey("bogus"), null);
  const wide = payRange(row({ comp_min: 100000, comp_max: 220000, salary_min: 100000, salary_max: 220000, salary_mid: 160000,
    salary_currency: "USD", salary_flags: "wide_range", comp_cited: "$100,000 - $220,000" }));
  assert.equal(wide.posted, true);
  assert.equal(wide.min, 100000);
  assert.equal(wide.max, 220000);
  assert.deepEqual(wide.flags, ["wide_range"]);
  assert.equal(wide.cited, "$100,000 - $220,000");
});

test("payRange carries the matched location band and every posted band", () => {
  const bands = [
    { label: "McLean, VA", min: 200700, max: 229100, period: "year", currency: "USD" },
    { label: "Riverwoods, IL", min: 182500, max: 208300, period: "year", currency: "USD" },
    { label: "New York, NY", min: 219000, max: 249900, period: "year", currency: "USD" },
  ];
  const r = payRange({
    comp_source: "jd_stated", comp_min: 182500, comp_max: 208300, comp_currency: "USD", comp_period: "year",
    salary_min: 182500, salary_max: 208300, salary_currency: "USD",
    pay_location: "Riverwoods, IL", pay_bands: JSON.stringify(bands),
  });
  assert.equal(formatPayRange(r), "$183K-$208K");
  assert.equal(r.location, "Riverwoods, IL");
  assert.equal(r.bands.length, 3);
  const plain = payRange({ comp_source: "jd_stated", comp_min: 150000, comp_max: 200000, comp_currency: "USD", comp_period: "year", pay_bands: "not json" });
  assert.equal(plain.location, null);
  assert.deepEqual(plain.bands, []);
});

test("payRange and postedPay reject pay that is not posted, and accept it once it is", () => {
  const row = { comp_min: 100000, comp_max: 120000, comp_currency: "USD", comp_period: "year" };
  for (const source of ["none", "estimate", null, undefined]) {
    assert.equal(payRange({ ...row, comp_source: source }), null, `payRange ignores source ${source}`);
    assert.equal(postedPay({ ...row, comp_source: source }), null, `postedPay ignores source ${source}`);
  }
  assert.equal(payRange({ ...row, comp_source: "jd_stated" }).mid, 110000);
  assert.equal(postedPay({ ...row, comp_source: "jd_stated" }).max, 120000);
});

test("posted pay that cannot be compared is not counted as unposted", () => {
  const out = compAnalytics([row({ comp_currency: null }), row({ comp_min: null, comp_max: null, comp_source: null })], profileComp(null));
  assert.equal(out.notCompared, 1);
  assert.equal(out.noPay, 1);
});

test("tracker rows take their location from the application with the same number", () => {
  const rows = withLocations([row({ id: 7 }), row({ id: 8 })], [{ n: "007", location: "Berlin" }, { n: "8", location: "" }]);
  assert.deepEqual(rows.map((r) => r.location), ["Berlin", null]);
});

test("only a missing profile falls back silently", () => {
  const fail = (code) => () => { throw Object.assign(new Error("boom"), { code }); };
  assert.deepEqual(readCompensation(fail("ENOENT")), { compensation: null, error: null });
  assert.match(readCompensation(fail("EACCES")).error, /boom/);
  assert.match(readCompensation(() => { throw new Error("bad yaml"); }).error, /bad yaml/);
  assert.deepEqual(readCompensation(() => ({ compensation: { currency: "EUR" } })), { compensation: { currency: "EUR" }, error: null });
});

test("profile amounts and thresholds agree with the core", () => {
  const amounts = [null, 120000, -1, "", "$180K-240K", "150000-200000", "$120K", "150-180K", "\u20ac90k to \u20ac110k", "negotiable", "4 weeks, $130,000", "70.000-80.000 \u20ac", "70k\u20ac-80k\u20ac", "70,5k-80k", "70 000 - 80 000", "70.000 EUR - 80.000 EUR", "$1.125M", "$120000.000"];
  for (const text of amounts) assert.deepEqual(parseProfileAmount(text), coreAmount(text), String(text));
  const profiles = [null, {}, { currency: "eur", target_range: "90k-110k" }, { target_range: "$150K-180K", minimum: "$140K" }, { currency: "dollars", minimum: "open", target_range: "$100K" }];
  const shared = ({ currency, targetMin, targetMax, floor }) => ({ currency, targetMin, targetMax, floor });
  for (const p of profiles) assert.deepEqual(shared(profileComp(p)), shared(profileTarget(p)), JSON.stringify(p));
});

test("withLocations leaves a duplicated tracker number without a location", () => {
  const rows = withLocations([row({ id: 7 })], [{ n: "7", location: "Berlin" }, { n: "007", location: "Oslo" }]);
  assert.equal(rows[0].location, null);
});

test("withLocations ignores a number whose company and role differ from the indexed row", () => {
  // The core keeps a short row the web parser skips; a later row reuses its number.
  const [first] = withLocations(
    [row({ id: 5, company: "Acme", role: "Engineer" })],
    [{ n: "5", company: "Globex", role: "Analyst", location: "Oslo" }],
  );
  assert.equal(first.location, null);
  const [same] = withLocations(
    [row({ id: 5, company: "Acme", role: "Engineer" })],
    [{ n: "5", company: "Acme", role: "Engineer", location: "Oslo" }],
  );
  assert.equal(same.location, "Oslo");
});

test("readCompRows passes the web's resolved profile path to the tracker query", () => {
  const src = readFileSync(new URL("../../src/lib/comp-server.ts", import.meta.url), "utf8");
  assert.match(src, /env: coreProfileEnv\(careerOpsRoot\(\)\)/);
});

test("compQueryResult: a failed or unreadable query is not an empty tracker", () => {
  assert.deepEqual(compQueryResult(null, "[]"), { rows: [], failed: false });
  assert.deepEqual(compQueryResult(new Error("timeout"), ""), { rows: [], failed: true });
  assert.deepEqual(compQueryResult(null, "not json"), { rows: [], failed: true });
  assert.equal(compQueryResult(null, JSON.stringify([row()])).rows.length, 1);
});

test("compAnalytics: a decimal-comma score counts like a decimal point", () => {
  const profile = profileComp({ minimum: "$300K" });
  for (const score of ["3.8/5", "3,8/5"]) {
    assert.equal(compAnalytics([row({ score })], profile, { fitThreshold: 3.5 }).fitYesPayNo.length, 1, score);
  }
});

test("compAnalytics: a wide span keeps the bucket count bounded", () => {
  const rows = [5_000_000, 20_000_000].map((n, id) => row({ id, comp_min: n, comp_max: n, comp_currency: "JPY" }));
  const a = compAnalytics(rows, profileComp({ currency: "JPY" }));
  assert.ok(a.buckets.length <= 24, String(a.buckets.length));
  assert.equal(a.buckets.reduce((sum, b) => sum + b.n, 0), 2);
});

test("a posted floor with no ceiling is not counted as below the profile floor", () => {
  const profile = profileComp({ minimum: "$150K" });
  const pay = { comp_min: 120000, comp_max: 120000, salary_min: 120000, salary_max: 120000 };
  for (const [flags, below, reaches] of [["floor_only", 0, null], ["", 1, false]]) {
    const rows = [row({ ...pay, salary_flags: flags })];
    const a = compAnalytics(rows, profile);
    assert.deepEqual([a.belowFloor, a.clearsFloor, a.fitYesPayNo.length], [below, 0, below], flags);
    assert.equal(salaryView(rows, profile).rows[0].reachesFloor, reaches, flags);
  }
});
