// Tests for jobErrorHint() using Node's built-in test runner.
// Imports directly from job-error-hint.mjs (the single source of truth) so the
// test and production code can never drift out of sync.
//
// Run:  node --test tests/lib/job-error-hint.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { jobErrorHint } from "../../src/lib/job-error-hint.mjs";
import { renderFailedMessage } from "../../src/lib/pdf-render.mjs";

/** Build a minimal error job whose terminal step carries `label`. */
function errorJob(label, text = "") {
  return {
    status: "error",
    text,
    steps: [
      { kind: "status", label: "Starting…", ts: 0 },
      { kind: "status", label, ts: 1 },
    ],
  };
}

test("no CLI configured -> auth hint", () => {
  const hint = jobErrorHint(errorJob("No CLI configured — open Config"));
  assert.equal(hint?.kind, "auth");
  assert.equal(hint?.text, "Sign your CLI in from Config, then re-run.");
});

test("raw CLI stderr mentioning auth -> auth hint", () => {
  const hint = jobErrorHint(errorJob("Invalid API key · please run `claude login`"));
  assert.equal(hint?.kind, "auth");
});

test("'is it installed and authenticated?' canned message -> auth hint", () => {
  const hint = jobErrorHint(errorJob("The CLI exited with an error — is it installed and authenticated?"));
  assert.equal(hint?.kind, "auth");
});

test("'no output' canned message -> auth hint", () => {
  const hint = jobErrorHint(
    errorJob("The CLI produced no output — is it installed and authenticated? (career-ops is best on Claude Code.)"),
  );
  assert.equal(hint?.kind, "auth");
});

test("a rate limit, an empty reply, and a Grok error are not a sign-in hint", () => {
  assert.equal(jobErrorHint(errorJob("Rate limit. Wait and try again. (429 rate limit exceeded, try again later)")), null);
  assert.equal(jobErrorHint(errorJob("Rate limit. Wait and try again. (429 rate limit exceeded for API key)")), null);
  assert.equal(jobErrorHint(errorJob("Rate limit. Wait and try again. (429 rate limit on login endpoint)")), null);
  assert.equal(jobErrorHint(errorJob("429 rate limit exceeded for API key")), null);
  assert.equal(
    jobErrorHint(errorJob("Authentication failed: invalid credentials (request ID req-429-abc)"))?.kind,
    "auth",
  );
  assert.equal(
    jobErrorHint(errorJob("The CLI exited with an error. (credentials loaded successfully; network connection failed)")),
    null,
  );
  assert.equal(jobErrorHint(errorJob("429 rate limit on login endpoint")), null);
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing.")), null);
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing. (API key loaded successfully)")), null);
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing. (API key loaded successfully) (career-ops is best on Claude Code.)")), null);
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing. (career-ops is best on Claude Code.)")), null);
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing. (API key configured)")), null);
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing. (API key configured; report not found)")), null);
  assert.equal(jobErrorHint(errorJob("The CLI exited with an error. (Error: proxy not configured)")), null);
  assert.equal(
    jobErrorHint(errorJob("This run hit an error before finishing, so it isn't recorded as a confident result — re-run it to verify. (API key loaded successfully)")),
    null,
  );
  assert.equal(
    jobErrorHint(errorJob(("This run hit an error before finishing, so it isn't recorded as a confident result — re-run it to verify. (API key loaded successfully; " + "x".repeat(120)).slice(0, 200))),
    null,
  );
  assert.equal(jobErrorHint(errorJob("The CLI exited with an error. (API key loaded successfully)")), null);
  assert.equal(jobErrorHint(errorJob("rate limit reached for this account")), null);
});

test("a real sign-in line still asks you to sign in", () => {
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing. (please login)"))?.kind, "auth");
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing. (please login) (career-ops is best on Claude Code.)"))?.kind, "auth");
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing. (No CLI configured; login required)"))?.kind, "auth");
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing. (API key configured; authentication failed)"))?.kind, "auth");
  assert.equal(
    jobErrorHint(errorJob("This run hit an error before finishing, so it isn't recorded as a confident result — re-run it to verify. (please login)"))?.kind,
    "auth",
  );
  assert.equal(
    jobErrorHint(errorJob("This run hit an error before finishing, so it isn't recorded as a confident result — re-run it to verify. (authentication failed (HTTP 401))"))?.kind,
    "auth",
  );
  assert.equal(jobErrorHint(errorJob("The CLI exited with an error. (Configuration loaded; please login)"))?.kind, "auth");
  assert.equal(jobErrorHint(errorJob("The CLI exited with an error. (not authenticated)"))?.kind, "auth");
  assert.equal(jobErrorHint(errorJob("The CLI exited with an error. (Invalid API key)"))?.kind, "auth");
  assert.equal(jobErrorHint(errorJob("The CLI returned nothing. (API key not configured)"))?.kind, "auth");
  assert.equal(jobErrorHint(errorJob("Invalid API key"))?.kind, "auth");
});

test("a raw 401 unauthorized label -> auth hint", () => {
  assert.equal(jobErrorHint(errorJob("401 unauthorized"))?.kind, "auth");
});

test("'author' in an unrelated terminal label -> NO auth hint (the bug this fixes)", () => {
  // career-ops evaluates AI/tech job postings, so a terminal label can
  // legitimately read something like "Failed to parse author metadata" —
  // a bare "auth" substring matched inside it and produced the sign-in prompt.
  assert.equal(jobErrorHint(errorJob("Failed to parse author metadata")), null);
});

test("authenticate/authentication match the pattern, authority does not", () => {
  assert.equal(jobErrorHint(errorJob("Please authenticate before continuing"))?.kind, "auth");
  assert.equal(jobErrorHint(errorJob("Authentication required"))?.kind, "auth");
  assert.equal(jobErrorHint(errorJob("Missing authority metadata in the JD")), null);
});

test("only the TERMINAL step is classified: an earlier auth label is ignored", () => {
  const job = {
    status: "error",
    text: "",
    steps: [
      { kind: "status", label: "The CLI exited with an error — is it installed and authenticated?", ts: 0 },
      { kind: "status", label: "No report was written", ts: 1 },
    ],
  };
  assert.equal(jobErrorHint(job), null);
});

test("connection error -> connection hint, NOT auth", () => {
  const hint = jobErrorHint(errorJob("Connection error"));
  assert.equal(hint?.kind, "connection");
  assert.equal(hint?.text, "Lost connection to the local server — re-run.");
});

test("page-reload interruption -> interrupted hint, NOT auth", () => {
  const hint = jobErrorHint(errorJob("Interrupted (page reloaded)"));
  assert.equal(hint?.kind, "interrupted");
  assert.equal(hint?.text, "The run was interrupted — re-run it.");
});

test("connection error with unrelated auth-flavored assistant text -> still connection, NOT auth (the bug this fixes)", () => {
  // Accumulated assistant output from a real evaluation routinely mentions
  // "credentials"/"sign-in"/"authenticate" as ordinary JD/CV prose — that
  // must never leak into the terminal-cause classification.
  const text =
    "The candidate holds strong professional credentials and the platform's sign-in flow requires OAuth authentication for API access.";
  const hint = jobErrorHint(errorJob("Connection error", text));
  assert.equal(hint?.kind, "connection");
});

test("interrupted with unrelated auth-flavored assistant text -> still interrupted, NOT auth", () => {
  const text = "This product requires the user to authenticate via SSO login with their corporate credentials.";
  const hint = jobErrorHint(errorJob("Interrupted (page reloaded)", text));
  assert.equal(hint?.kind, "interrupted");
});

test("other terminal errors -> no hint", () => {
  assert.equal(jobErrorHint(errorJob("Failed to start")), null);
  assert.equal(jobErrorHint(errorJob("This needs a complete career-ops checkout (modes/oferta.md).")), null);
  assert.equal(jobErrorHint(errorJob("Add your CV first so I can score this against you — drop it on the home page.")), null);
  assert.equal(
    jobErrorHint(errorJob("This evaluation didn't save a report, so it's not in your tracker. Full evaluation is verified on Claude Code.")),
    null,
  );
  assert.equal(
    jobErrorHint(errorJob("This run hit an error before finishing, so it isn't recorded as a confident result — re-run it to verify.")),
    null,
  );
});

test("a rejected CV's draft path does not decide the hint, its reason does", () => {
  const label = (error) => renderFailedMessage({ kind: "render-failed", error, draft: "/r/output/diagnostics/018-login-ventures-cv-draft-2027-01-02.html" });
  assert.match(label("x"), /login-ventures/);
  assert.equal(jobErrorHint(errorJob(label('❌ Voice check failed: "proven track record".'))), null);
  assert.equal(jobErrorHint(errorJob(label("The CLI exited with an error — is it installed and authenticated?")))?.kind, "auth");
});

test("running job -> no hint", () => {
  assert.equal(jobErrorHint({ status: "running", text: "", steps: [{ kind: "status", label: "Working", ts: 0 }] }), null);
});

test("done job -> no hint", () => {
  assert.equal(jobErrorHint({ status: "done", text: "", steps: [{ kind: "status", label: "Done", ts: 0 }] }), null);
});

test("error job with no steps -> no hint (defensive)", () => {
  assert.equal(jobErrorHint({ status: "error", text: "", steps: [] }), null);
});
