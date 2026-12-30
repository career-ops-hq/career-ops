import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMPTY_SCHEDULES_HINT,
  FILTER_FALLBACK_NOTE,
  SCHEDULED_SCANS_INTRO,
  scanEngineDetail,
  scanEngineLabel,
  scanScopeDetail,
  jobScopeLabel,
  scanScopeLabel,
  scheduleCadenceLabel,
  scheduleWeekdaysLabel,
} from "../../src/lib/schedule-label.mjs";

test("one day is Daily, two days stay counted, and seven days are Weekly", () => {
  assert.equal(scheduleCadenceLabel(1, "days"), "Daily");
  assert.equal(scheduleCadenceLabel(2, "days"), "Every 2 days");
  assert.equal(scheduleCadenceLabel(7, "days"), "Weekly");
  assert.equal(scheduleCadenceLabel(14, "days"), "Every 2 weeks");
});

test("hours and minutes get the same plain treatment", () => {
  assert.equal(scheduleCadenceLabel(1, "hours"), "Hourly");
  assert.equal(scheduleCadenceLabel(24, "hours"), "Daily");
  assert.equal(scheduleCadenceLabel(6, "hours"), "Every 6 hours");
  assert.equal(scheduleCadenceLabel(1, "minutes"), "Every minute");
  assert.equal(scheduleCadenceLabel(15, "minutes"), "Every 15 minutes");
});

test("a broken cadence does not print Every NaN", () => {
  assert.equal(scheduleCadenceLabel("nope", "days"), "On a schedule");
  assert.equal(scheduleCadenceLabel(0, "days"), "On a schedule");
});

test("scheduled-scan copy talks about checking job boards", () => {
  const copy = [
    SCHEDULED_SCANS_INTRO,
    EMPTY_SCHEDULES_HINT,
    scanEngineLabel("full"),
    scanEngineLabel("portals"),
    scanEngineDetail("full"),
    scanEngineDetail("portals"),
    scheduleCadenceLabel(1, "days"),
  ].join("\n");
  assert.match(copy, /check job boards/i);
  assert.equal(/crawler/i.test(copy), false);
  assert.equal(/zero-token/i.test(copy), false);
  assert.equal(/\bATS\b/.test(copy), false);
  assert.equal(copy.includes("Every 1 days"), false);
});

test("the saved-companies detail ties job boards to a broad search", () => {
  assert.match(scanEngineDetail("portals"), /broad search also checks its job boards/i);
});

test("weekday labels name the common sets and list the rest", () => {
  assert.equal(scheduleWeekdaysLabel(undefined), "");
  assert.equal(scheduleWeekdaysLabel([]), "");
  assert.equal(scheduleWeekdaysLabel([5, 4, 3, 2, 1]), "Mon-Fri");
  assert.equal(scheduleWeekdaysLabel([6, 0]), "Weekends");
  assert.equal(scheduleWeekdaysLabel([1, 3, 5]), "Mon, Wed, Fri");
});

test("the filter note says an empty list uses the portals.yml list", () => {
  assert.match(FILTER_FALLBACK_NOTE, /empty/i);
  assert.match(FILTER_FALLBACK_NOTE, /portals\.yml/);
  assert.match(FILTER_FALLBACK_NOTE, /keywords set here take precedence/i);
  assert.match(FILTER_FALLBACK_NOTE, /except when a saved company has its own positive title keywords/i);
  assert.match(FILTER_FALLBACK_NOTE, /always_allow is kept even when a block list matches it, but never when block_hard/);
  assert.match(FILTER_FALLBACK_NOTE, /scheduled full scan.*title_filter/i);
  assert.match(FILTER_FALLBACK_NOTE, /always_allow/);
  assert.doesNotMatch(FILTER_FALLBACK_NOTE, /stay excluded/);
});

test("each search scope has its own words", () => {
  assert.equal(scanScopeLabel("broad"), "Broad search");
  assert.equal(scanScopeLabel("company-only"), "Saved companies only");
  assert.equal(scanScopeLabel("no-web-search"), "No web searches");
  assert.equal(scanScopeLabel(undefined), "Broad search");
  assert.match(scanScopeDetail("broad"), /search_queries/);
  assert.match(scanScopeDetail("broad"), /with the claude CLI/i);
  assert.doesNotMatch(scanScopeDetail("broad"), /rank/);
  assert.doesNotMatch(scanScopeDetail("company-only"), /search_queries run/);
  assert.match(scanScopeDetail("no-web-search"), /job boards.*career-ops index/);
  assert.match(scanScopeDetail("no-web-search"), /search queries do not run/);
});

test("a full-board job reads as broad, and an unscoped saved-company job as no web searches", () => {
  assert.equal(jobScopeLabel({ engine: "full" }), "Broad search");
  assert.equal(jobScopeLabel({ engine: "portals" }), "No web searches");
  assert.equal(jobScopeLabel({ engine: "portals", scope: "company-only" }), "Saved companies only");
  assert.equal(jobScopeLabel({ engine: "portals", scope: "broad" }), "Broad search");
});
