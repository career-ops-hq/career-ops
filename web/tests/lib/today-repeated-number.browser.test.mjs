// Optional live regression: use the disposable pipeline-status fixture and a
// localhost server, then set TODAY_REPEATED_TEST_URL and TODAY_REPEATED_TEST_ROOT.
//
// A tracker can hold two applications with one number. Today told the cards under
// "Awaiting your decision" apart by number alone, so after a decision on another
// job one of the two showed twice, or stayed after its row was gone. The page
// reads the disposable tracker. The status save and the follow-ups are answered
// here, not by the server.
//
// What a card says about its job comes from that job's own report, posting and
// CV. Looked up by the number, one of the two jobs showed the other's.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.TODAY_REPEATED_TEST_URL;
const root = process.env.TODAY_REPEATED_TEST_ROOT;

const job = (n, company, role, score) => ({ n, company, role, score });
const TOP = job(13, "Fixture Gamma", "Analyst", 4.8);
const FIRST = job(12, "Fixture Alpha", "Engineer", 4.5);
const LAST = job(14, "Fixture Delta", "Writer", 4.1);
const TWINS = [
  ["another company", job(12, "Fixture Beta", "Designer", 4.3)],
  ["the same company and another role", job(12, "Fixture Alpha", "Designer", 4.3)],
  ["the same company and role", job(12, "Fixture Alpha", "Engineer", 4.3)],
];
const tracker = (jobs) => `# Fictional browser fixture

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
${jobs.map((j) => `| ${j.n} | 2026-10-02 | ${j.company} | ${j.role} | ${j.score}/5 | Evaluated | — | ${j.report ? `[${parseInt(j.report.file, 10)}](../reports/${j.report.file})` : ""} | Fictional fixture only |`).join("\n")}
`;
// A job with a report of its own, which its Report cell links to. The report
// numbers are ones no job here has: a job with an empty Report cell finds a
// report by its own number.
const reported = (one, file, { call, legitimacy, posting, plus, minus }) => ({
  ...one,
  posting,
  report: {
    file,
    text: `# ${one.company} — ${one.role}

${posting ? `**URL:** ${posting}\n` : ""}**Legitimacy:** ${legitimacy}

## Machine Summary

\`\`\`yaml
final_decision: "${call}"
top_strengths:
  - "${plus}"
soft_gaps:
  - "${minus}"
\`\`\`
`,
  },
});
// Two jobs under number 12. Only the first one's report says Apply.
const APPLY = reported(job(12, "Fixture Alpha", "Engineer", 4.5), "031-fixture-alpha.md", {
  call: "Apply", legitimacy: "High Confidence", posting: "https://jobs.example.com/alpha", plus: "ALPHA strength", minus: "ALPHA gap",
});
const SKIP = reported(job(12, "Fixture Beta", "Designer", 4.3), "032-fixture-beta.md", {
  call: "Skip", legitimacy: "Suspicious", posting: "https://jobs.example.com/beta", plus: "BETA strength", minus: "BETA gap",
});
const NEEDS_CV = (one) => `${one.company}. This offer needs a tailored CV on disk before you can apply.`;
const shows = (jobs) => jobs.map((j) => `${j.company} · ${j.role} · ${j.score}/5`);

test("Today tells two scored jobs with one number apart", {
  skip: liveServerSkip("TODAY_REPEATED_TEST_URL", "TODAY_REPEATED_TEST_ROOT"),
  timeout: 120_000,
}, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inline-status-fixture"), "utf8").trim(), "fictional-only");
  // The reports of the jobs in the tracker, and none this test wrote for an earlier one.
  const reports = new Set();
  const save = (jobs) => {
    const kept = new Set(jobs.filter((j) => j.report).map((j) => j.report.file));
    for (const file of reports) if (!kept.has(file)) fs.rmSync(path.join(root, "reports", file), { force: true });
    for (const j of jobs) if (j.report) fs.writeFileSync(path.join(root, "reports", j.report.file), j.report.text);
    for (const file of kept) reports.add(file);
    fs.writeFileSync(path.join(root, "data", "applications.md"), tracker(jobs));
  };
  t.after(() => {
    for (const file of reports) fs.rmSync(path.join(root, "reports", file), { force: true });
  });
  // A file of the fixture for one test only.
  const put = (t, name, text) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    t.after(() => fs.rmSync(file, { force: true }));
  };

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());

  async function openToday(t, jobs) {
    save(jobs);
    let afterSkip = null;
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => page.close());
    page.setDefaultTimeout(15_000);
    await page.route((u) => u.pathname === "/api/followups", (route) => route.fulfill({
      json: { available: true, entries: [], upcoming: [], metadata: { overdue: 0, urgent: 0 }, followupsEnabled: true },
    }));
    // Refused, unless the test says what the tracker holds after the save.
    await page.route((u) => u.pathname === "/api/status", (route) => {
      if (!afterSkip) return route.fulfill({ status: 409, json: { error: "Fixture refusal" } });
      save(afterSkip);
      return route.fulfill({ json: { ok: true, status: "Discarded" } });
    });
    // The cards are in the page before it reacts to anything. It asks for the new
    // matches in the step that also makes it listen for a finished job.
    const listening = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/whats-new");
    await page.goto(origin.origin);
    await listening;
    // Skip sits in the card's row of buttons, so the card is two levels up.
    const cards = page.getByRole("button", { name: "Skip", exact: true }).filter({ visible: true }).locator("xpath=../..");
    const card = (one) => cards.filter({ hasText: one.company }).filter({ hasText: one.role }).filter({ hasText: `${one.score}/5` });
    const listed = () => cards.evaluateAll((all) => all.map((el) => [...el.querySelectorAll("p.truncate, span.tabular-nums")].map((part) => part.textContent.trim()).join(" · ")));
    const skip = (one, next = null) => {
      afterSkip = next;
      return card(one).getByRole("button", { name: "Skip", exact: true }).click();
    };
    // The page reads the tracker again when a background job ends.
    const reload = (next) => {
      save(next);
      return page.evaluate(() => window.dispatchEvent(new Event("co-job-done")));
    };
    await card(jobs[0]).waitFor();
    // The card's own lines from its report, and the heading of the group it stands under.
    const says = (one) => card(one).getByTestId("card-reason").innerText();
    const group = (one) => card(one).locator("xpath=../../h3").innerText();
    return { page, card, listed, skip, reload, says, group };
  }

  for (const [name, twin] of TWINS) {
    await t.test(`${name}: each is listed once after a decision on another job`, async (t) => {
      const today = await openToday(t, [TOP, FIRST, twin, LAST]);
      assert.deepEqual(await today.listed(), shows([TOP, FIRST, twin, LAST]));
      // LAST gets a new score in the same step, so the test can see that the new list is there.
      const rest = [FIRST, twin, { ...LAST, score: 4.2 }];
      await today.skip(TOP, rest);
      await today.card(rest[2]).waitFor();
      assert.deepEqual(await today.listed(), shows(rest));
    });

    await t.test(`${name}: both go away when they leave the tracker`, async (t) => {
      const today = await openToday(t, [TOP, FIRST, twin, LAST]);
      const rest = [{ ...LAST, score: 4.2 }];
      await today.reload(rest);
      await today.card(rest[0]).waitFor();
      assert.deepEqual(await today.listed(), shows(rest));
    });
  }

  await t.test("a failed save does not move to the other role's card when its own row leaves", async (t) => {
    const twin = job(12, "Fixture Alpha", "Designer", 4.3);
    const today = await openToday(t, [FIRST, twin, LAST]);
    await today.skip(FIRST);
    await today.card(FIRST).getByText("Fixture refusal").waitFor();
    const rest = [twin, { ...LAST, score: 4.2 }];
    await today.reload(rest);
    await today.card(rest[1]).waitFor();
    assert.deepEqual(await today.listed(), shows(rest));
    assert.equal(await today.page.getByText("Fixture refusal").count(), 0);
  });

  await t.test("a failed save does not move to the other role's card that takes its place in the list", async (t) => {
    // Six cards are shown, so the other role is not on the page at first.
    const others = [4.4, 4.3, 4.2, 4.1, 4.1].map((score, i) => job(20 + i, `Fixture Other ${i}`, "Analyst", score));
    const twin = job(12, "Fixture Alpha", "Designer", 4);
    const today = await openToday(t, [FIRST, ...others, twin]);
    assert.deepEqual(await today.listed(), shows([FIRST, ...others]));
    await today.skip(FIRST);
    await today.card(FIRST).getByText("Fixture refusal").waitFor();
    await today.reload([...others, twin]);
    await today.card(twin).waitFor();
    assert.equal(await today.page.getByText("Fixture refusal").count(), 0);
  });

  await t.test("a failed save still shows after its row was edited in the tracker", async (t) => {
    const today = await openToday(t, [FIRST, LAST]);
    await today.skip(FIRST);
    await today.card(FIRST).getByText("Fixture refusal").waitFor();
    const edited = { ...FIRST, company: "Fixture Alpha Labs", role: "Lead" };
    await today.reload([edited, LAST]);
    await today.card(edited).waitFor();
    assert.equal(await today.card(edited).getByText("Fixture refusal").count(), 1);
  });

  await t.test("a card that starts over while its save is on its way takes no second choice", async (t) => {
    const twin = job(12, "Fixture Beta", "Designer", 4.3);
    const today = await openToday(t, [FIRST, twin, LAST]);
    let answer;
    const held = new Promise((resolve) => { answer = resolve; });
    await today.page.route((u) => u.pathname === "/api/status", async (route) => {
      await held;
      return route.fulfill({ status: 409, json: { error: "Fixture refusal" } });
    });
    await today.skip(FIRST);
    const rest = [FIRST, { ...LAST, score: 4.2 }];
    await today.reload(rest);
    await today.card(rest[1]).waitFor();
    const enabled = () => today.card(FIRST).getByRole("button").evaluateAll((all) => all.map((button) => !button.disabled));
    assert.deepEqual(await enabled(), [false, false]);
    assert.deepEqual(await today.card(rest[1]).getByRole("button").evaluateAll((all) => all.map((button) => !button.disabled)), [true, true]);
    answer();
    await today.card(FIRST).locator("button:enabled").first().waitFor();
    assert.deepEqual(await enabled(), [true, true]);
  });

  for (const [name, skipScore] of [["the lower score", 4.3], ["the higher score", 4.6]]) {
    await t.test(`each card shows the call of its own report when the Skip has ${name}`, async (t) => {
      const skip = { ...SKIP, score: skipScore };
      const today = await openToday(t, [APPLY, skip, LAST]);
      const apply = await today.says(APPLY);
      assert.match(apply, /Apply/);
      assert.match(apply, /ALPHA strength/);
      assert.match(apply, /ALPHA gap/);
      const skipped = await today.says(skip);
      assert.match(skipped, /Skip/);
      assert.match(skipped, /BETA strength/);
      assert.match(skipped, /BETA gap/);
      assert.equal(await today.group(APPLY), "Recommended");
      assert.equal(await today.group(skip), "Check the posting first");
      await today.page.getByText(NEEDS_CV(APPLY)).waitFor();
    });
  }

  await t.test("Apply next keeps its card when the other job with its number is among the six", async (t) => {
    const others = [4.9, 4.8, 4.7, 4.6, 4.5].map((score, i) => job(20 + i, `Fixture Other ${i}`, "Analyst", score));
    const apply = { ...APPLY, score: 4 };
    const skip = { ...SKIP, score: 4.4 };
    const today = await openToday(t, [...others, skip, apply]);
    await today.page.getByText(NEEDS_CV(apply)).waitFor();
    // Seven cards, by group: the flagged Skip stands under "Check the posting first", after Recommended.
    assert.deepEqual(await today.listed(), shows([...others, apply, skip]));
    assert.match(await today.says(apply), /Apply/);
    assert.match(await today.says(skip), /Skip/);
  });

  for (const [name, closed, open, openGroup] of [["the second", SKIP, APPLY, "Recommended"], ["the first", APPLY, SKIP, "Check the posting first"]]) {
    await t.test(`only ${name} job's card says Closed when only its posting closed`, async (t) => {
      put(t, "data/liveness-checks.tsv", `url\tchecked_at\tresult\n${closed.posting}\t2026-10-03\texpired\n`);
      const today = await openToday(t, [APPLY, SKIP, LAST]);
      assert.equal(await today.group(closed), "Closed");
      assert.equal(await today.group(open), openGroup);
      assert.match(await today.card(closed).getByTestId("card-age").innerText(), /Closed/);
      assert.doesNotMatch(await today.card(open).getByTestId("card-age").innerText(), /Closed/);
      // A closed posting is not the next one to apply to.
      assert.equal(await today.page.getByText(NEEDS_CV(APPLY)).count(), closed === APPLY ? 0 : 1);
    });
  }

  await t.test("Apply next is ready when its own job has the CV, not the other job with its number", async (t) => {
    put(t, "output/cv-fixture-alpha.pdf", "%PDF-1.1\n");
    put(t, "data/pdf-index.tsv", "31\toutput/cv-fixture-alpha.pdf\t\t\t2026-10-02\tcv\n");
    const today = await openToday(t, [APPLY, SKIP, LAST]);
    await today.page.getByRole("button", { name: `Apply next · ${APPLY.company} ${APPLY.score}/5` }).waitFor();
    assert.equal(await today.page.getByText(NEEDS_CV(APPLY)).count(), 0);
  });

  await t.test("Apply next opens its own job's posting when the other job with its number has no link", async (t) => {
    // Both have the CV, so only the link decides. The other job's report names no posting.
    put(t, "output/cv-fixture-alpha.pdf", "%PDF-1.1\n");
    put(t, "output/cv-fixture-beta.pdf", "%PDF-1.1\n");
    put(t, "data/pdf-index.tsv", "31\toutput/cv-fixture-alpha.pdf\t\t\t2026-10-02\tcv\n33\toutput/cv-fixture-beta.pdf\t\t\t2026-10-02\tcv\n");
    const unlinked = reported(job(12, "Fixture Beta", "Designer", 4.3), "033-fixture-beta-unlinked.md", {
      call: "Skip", legitimacy: "Suspicious", plus: "BETA strength", minus: "BETA gap",
    });
    const today = await openToday(t, [APPLY, unlinked, LAST]);
    await today.page.getByRole("button", { name: `Apply next · ${APPLY.company} ${APPLY.score}/5` }).waitFor();
    assert.equal(await today.page.getByText("This offer has no application link", { exact: false }).count(), 0);
  });

  await t.test("Apply next is not ready when only the other job with its number has the CV", async (t) => {
    put(t, "output/cv-fixture-beta.pdf", "%PDF-1.1\n");
    put(t, "data/pdf-index.tsv", "32\toutput/cv-fixture-beta.pdf\t\t\t2026-10-02\tcv\n");
    const today = await openToday(t, [APPLY, SKIP, LAST]);
    await today.page.getByText(NEEDS_CV(APPLY)).waitFor();
    assert.equal(await today.page.getByRole("button", { name: /^Apply next/ }).count(), 0);
  });
});
