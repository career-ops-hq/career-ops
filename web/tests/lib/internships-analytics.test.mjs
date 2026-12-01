import { test } from "node:test";
import assert from "node:assert/strict";
import { computeInternshipFunnel } from "../../src/lib/internships-analytics.mjs";

test("computeInternshipFunnel: empty or missing input returns all zeros", () => {
  assert.deepEqual(computeInternshipFunnel([]), {
    applied: 0,
    interviewing: 0,
    offered: 0,
    accepted: 0,
  });
  assert.deepEqual(computeInternshipFunnel(), {
    applied: 0,
    interviewing: 0,
    offered: 0,
    accepted: 0,
  });
  assert.deepEqual(computeInternshipFunnel(null), {
    applied: 0,
    interviewing: 0,
    offered: 0,
    accepted: 0,
  });
});

test("computeInternshipFunnel: current-status-only rows without statusLog", () => {
  const result = computeInternshipFunnel([
    { status: "wishlist" },
    { status: "not_posted" },
    { status: "unknown" },
    { status: "closed" },
    { status: "applied" },
    { status: "rejected" },
    { status: "interviewing" },
  ]);

  assert.deepEqual(result, {
    applied: 3, // applied + rejected + interviewing
    interviewing: 1,
    offered: 0,
    accepted: 0,
  });
});

test("computeInternshipFunnel: offered and accepted propagate to earlier stages", () => {
  const result = computeInternshipFunnel([
    { status: "offered" },
    { status: "accepted" },
  ]);

  assert.deepEqual(result, {
    applied: 2,
    interviewing: 2,
    offered: 2,
    accepted: 1,
  });
});

test("computeInternshipFunnel: rejected after interviewing via statusLog still counts as interviewing", () => {
  const result = computeInternshipFunnel([
    {
      status: "rejected",
      statusLog: [
        { date: "2026-10-01", from: "wishlist", to: "applied" },
        { date: "2026-10-05", from: "applied", to: "interviewing" },
        { date: "2026-10-12", from: "interviewing", to: "rejected" },
      ],
    },
    {
      status: "closed",
      statusLog: [
        { date: "2026-10-02", from: "applied", to: "offered" },
        { date: "2026-10-10", from: "offered", to: "closed" },
      ],
    },
  ]);

  assert.deepEqual(result, {
    applied: 2,
    interviewing: 2,
    offered: 1,
    accepted: 0,
  });
});
