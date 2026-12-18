/**
 * tests/report-rewrite-safety.test.mjs: what has to hold when a report file is
 * rewritten, and when two writers touch the same report.
 *
 * Two commands rewrite a report: debrief-sync (a confirmed dealbreaker) and the
 * job-facts cache invalidation (a closure marker). Each of them replaces the
 * whole file, so each has to keep the report's mode, refuse a write that would
 * drop the other's change, and say what it did when it could not finish.
 *
 * Run: node test-all.mjs --only report-rewrite-safety
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dump as yamlDump } from 'js-yaml';
import { invalidateJobFacts, lookupJobFacts } from '../evaluation-cache.mjs';
import * as identity from '../listing-fingerprint.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const NOW = Date.parse('2026-09-30T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const POSTING_URL = 'https://boards.greenhouse.io/example/jobs/12345';
const FACTS = { company: 'Example', role: 'Engineer', advertised_comp: 'EUR 80\u201390k', reports_to: 'VP of Engineering' };
const iso = (ms) => new Date(ms).toISOString();
const summary = (fields) => `# Evaluation\n\n## Machine Summary\n\n\`\`\`yaml\n${yamlDump(fields, { lineWidth: -1 })}\`\`\`\n\n## Private fit\nKeep this report text exactly.\n`;

// --- debrief-sync fixtures -------------------------------------------------
const SCRIPT = fileURLToPath(new URL('../debrief-sync.mjs', import.meta.url));
const SENTENCE = 'On-site relocation is not possible';
const DEBRIEF_SUMMARY = '## Machine Summary\n\n```yaml\ncompany: "Northwind"\nrole: "Platform Engineer"\nscore: 4.2\nfinal_decision: "Apply"\nhard_stops: []\n```\n';

function debriefFixture(report) {
  const root = mkdtempSync(join(tmpdir(), 'report-rewrite-safety-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  const tracker = join(root, 'data/applications.md');
  const reportPath = join(root, 'reports/007-northwind.md');
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 7 | 2026-01-05 | Northwind | Platform Engineer | 4.2/5 | Interview | \u2014 | [7](reports/007-northwind.md) | screen done |',
    '',
  ].join('\n'));
  writeFileSync(reportPath, report);
  return { root, tracker, reportPath };
}

function runDebrief(root) {
  return spawnSync(process.execPath, [SCRIPT, '--app', '7', '--dealbreaker', SENTENCE], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_DATA_DIR: '',
      CAREER_OPS_TRACKER: '',
      CAREER_OPS_FOLLOWUPS: '',
      CAREER_OPS_PROFILE: '',
    },
  });
}

// --- job-facts cache fixtures ----------------------------------------------
function cacheFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'report-rewrite-safety-cache-'));
  const reportsDir = join(root, 'reports');
  mkdirSync(reportsDir);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fingerprint = identity.computeListingFingerprint({
    url: POSTING_URL,
    strong: { ats_provider: 'greenhouse', board_slug: 'example', posting_id: '12345' },
  });
  const liveness = { url: POSTING_URL, result: 'active', checked_at: iso(NOW), listing_fingerprint: fingerprint };
  const args = { reportsDir, fingerprint, liveness, now: NOW };
  function write(name, overrides = {}, facts = FACTS) {
    const metadata = { schema_version: 1, listing_fingerprint: fingerprint, captured_at: iso(NOW - HOUR), invalidated_at: null, ...overrides };
    const path = join(reportsDir, name);
    writeFileSync(path, summary({ ...facts, job_facts_cache: metadata }));
    return path;
  }
  return { root, reportsDir, fingerprint, liveness, args, write };
}

function assertMiss(result) {
  assert.equal(result.status, 'miss');
  assert.equal(typeof result.reason, 'string');
}

// The replacement inode has to keep the report's mode, or an owner-only report
// becomes readable by other local users.
test('the rewritten report keeps its owner-only mode', { skip: process.platform === 'win32' ? 'POSIX mode bits are not meaningful on Windows' : false }, () => {
  const f = debriefFixture('# Evaluation: Northwind\n\n' + DEBRIEF_SUMMARY);
  try {
    chmodSync(f.reportPath, 0o600);
    const result = runDebrief(f.root);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(statSync(f.reportPath).mode & 0o777, 0o600, 'the report must stay owner-only');
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

// The refusal names the conflict between the two writers, not any edit.
test('the writer conflict is a dealbreaker or closure change, not any edit', async () => {
  const { summaryState } = await import('../debrief-sync.mjs');
  const base = '# R\n\n## Machine Summary\n\n```yaml\nfinal_decision: "Apply"\nhard_stops: []\n```\n';
  const prose = base + '\nA paragraph a person added.\n';
  const dealbreaker = base.replace('hard_stops: []', 'hard_stops:\n  - "On-site relocation is not possible"');
  assert.equal(summaryState(prose), summaryState(base), 'an unrelated edit is not a conflict');
  assert.notEqual(summaryState(dealbreaker), summaryState(base), 'a recorded dealbreaker is a conflict');
});

// A yaml-fenced summary that holds a JSON object is rewritten as JSON, and the
// body keeps the \r its last line ended with.
test('a JSON body keeps its trailing CR before the closing fence', () => {
  const crlf = '# Evaluation: Northwind\r\n\r\n## Machine Summary\r\n\r\n```yaml\r\n{"company":"Northwind","role":"Platform Engineer","score":4.2,"final_decision":"Apply","hard_stops":[]}\r\n```\r\n';
  const f = debriefFixture(crlf);
  try {
    const result = runDebrief(f.root);
    assert.equal(result.status, 0, result.stderr);
    const actual = readFileSync(f.reportPath, 'utf8');
    assert.ok(actual.includes('}\r\n```'), 'the closing fence follows a CRLF, not a bare LF');
    assert.ok(!/(^|[^\r])\n/.test(actual), 'no bare LF anywhere in a CRLF report');
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

// A cache block the writer cannot replace whole is never reused, and the sweep
// does not abort on it: the record keeps the tombstone it already has.
test('a record the writer cannot stamp is not reused and is left alone', async (t) => {
  const f = cacheFixture(t);
  const withComment = `# Evaluation\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: Example\nrole: Engineer\njob_facts_cache:\n  schema_version: 1\n  listing_fingerprint: ${JSON.stringify(f.fingerprint)}\n# a comment at column zero\n  captured_at: ${iso(NOW - HOUR)}\n  invalidated_at: null\n\`\`\`\n`;
  const path = join(f.reportsDir, 'comment.md');
  writeFileSync(path, withComment);
  assertMiss(await lookupJobFacts(f.args));
  const result = await invalidateJobFacts({ ...f.args, liveness: { ...f.liveness, result: 'expired', code: 'expired_body' } });
  assert.equal(result.status, 'invalidated-partial', 'the closure is reported as incomplete');
  assert.deepEqual(result.skipped.map((entry) => entry.path), [path], 'the unstampable copy is named');
  assert.match(result.skipped[0].reason, /cannot be replaced whole/);
  assert.match(result.reason, /only complete for the copies named in stamped/);
  assert.equal(readFileSync(path, 'utf8'), withComment, 'an unstampable record is left exactly as it was');
});

// The two writers refuse a conflicting change by name; another field is not one.
test('a dealbreaker or closure written by the other writer is a conflict, another field is not', async () => {
  const { summaryState } = await import('../evaluation-cache.mjs');
  const base = { final_decision: 'Apply', hard_stops: [], job_facts_cache: { invalidated_at: null } };
  assert.notEqual(summaryState({ ...base, hard_stops: ['On-site relocation is not possible'] }), summaryState(base), 'a dealbreaker is a conflict');
  assert.notEqual(summaryState({ ...base, job_facts_cache: { invalidated_at: iso(NOW) } }), summaryState(base), 'a closure marker is a conflict');
  assert.equal(summaryState({ ...base, company: 'Other' }), summaryState(base), 'another field is not a conflict');
});

// A concurrent debrief that lands between two stamps leaves the sweep half done:
// the result has to say which copies were stamped and which were not, not fail
// with a generic error.
test('a concurrent debrief mid-sweep names the stamped and the unstamped copies', async (t) => {
  const f = cacheFixture(t);
  const a = f.write('a.md');
  const b = f.write('b.md');
  const withDealbreaker = (path) => {
    const text = readFileSync(path, 'utf8').replace('job_facts_cache:', 'hard_stops:\n  - "On-site relocation is not possible"\njob_facts_cache:');
    writeFileSync(path, text);
  };
  const result = await invalidateJobFacts({
    ...f.args,
    liveness: { ...f.liveness, result: 'expired', code: 'expired_body' },
    beforeStamp: async (path) => { if (path === b) withDealbreaker(b); },
  });
  assert.equal(result.status, 'invalidated-partial');
  assert.deepEqual(result.stamped, [a], 'the copy stamped before the debrief is named');
  assert.ok(result.not_stamped.includes(b), 'the copy the debrief changed is named');
  assert.match(result.reason, /another writer changed this report/);
});

// A report removed while the sweep runs is partial progress, not a failure: the
// copies already stamped stay stamped, and the result says which copy went.
test('a report removed mid-sweep is partial progress with a reason', async (t) => {
  const f = cacheFixture(t);
  const a = f.write('a.md');
  const b = f.write('b.md');
  const result = await invalidateJobFacts({
    ...f.args,
    liveness: { ...f.liveness, result: 'expired', code: 'expired_body' },
    beforeStamp: async (path) => { if (path === b) rmSync(b, { force: true }); },
  });
  assert.equal(result.status, 'invalidated-partial');
  assert.deepEqual(result.stamped, [a]);
  assert.ok(result.skipped.some((entry) => entry.path === b && /removed while the invalidation ran/.test(entry.reason)));
});

// The debrief and the invalidation have to take the same lock: if they do not,
// one replaces the report from a copy taken before the other's change. The
// invalidation is shown waiting on the tracker lock the debrief holds.
test('the invalidation waits for the tracker lock the debrief holds', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'report-rewrite-safety-lock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  writeFileSync(join(root, 'data/applications.md'), '| # |\n|---|\n');
  const fingerprint = identity.computeListingFingerprint({
    url: POSTING_URL,
    strong: { ats_provider: 'greenhouse', board_slug: 'example', posting_id: '12345' },
  });
  const metadata = { schema_version: 1, listing_fingerprint: fingerprint, captured_at: iso(NOW - HOUR), invalidated_at: null };
  const reportPath = join(root, 'reports/007-northwind.md');
  writeFileSync(reportPath, summary({ ...FACTS, job_facts_cache: metadata }));

  const previousRoot = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previousRoot;
  });

  const { acquireTrackerLock, trackerLockDirFor } = await import('../tracker-utils.mjs');
  const { resolveTrackerPath } = await import('../path-resolver.mjs');
  const held = await acquireTrackerLock(trackerLockDirFor(resolveTrackerPath(root)), { timeoutMs: 5000 });
  let finished = false;
  const running = invalidateJobFacts({
    reportsDir: join(root, 'reports'),
    fingerprint,
    liveness: { url: POSTING_URL, result: 'expired', code: 'expired_body', checked_at: iso(NOW), listing_fingerprint: fingerprint },
    now: NOW,
  }).then((value) => {
    finished = true;
    return value;
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(finished, false, 'the invalidation must wait for the lock the debrief holds');
  held.release();
  const result = await running;
  assert.equal(result.status, 'invalidated');
  assert.match(readFileSync(reportPath, "utf8"), /"invalidated_at":"2026-09-30T10:00:00.000Z"/);
});

// A private correction that removes the cache block while the sweep runs takes
// the copy out of the cache; stamping it would put the enrollment back.
test('a correction that nulls the enrollment is not stamped back in', async (t) => {
  const f = cacheFixture(t);
  const a = f.write('a.md');
  const result = await invalidateJobFacts({
    ...f.args,
    liveness: { ...f.liveness, result: 'expired', code: 'expired_body' },
    beforeStamp: async () => {
      const text = readFileSync(a, 'utf8').replace(/job_facts_cache:.*\n/, '');
      writeFileSync(a, text);
    },
  });
  assert.equal(result.status, 'invalidated-partial');
  assert.ok(result.skipped.some((entry) => entry.path === a && /no longer enrolled|cache block was removed/.test(entry.reason)));
  assert.ok(!readFileSync(a, 'utf8').includes('job_facts_cache'), 'the enrollment stays removed');
});

// The reason a copy was skipped has to survive a later conflict in the same
// sweep, or the caller cannot tell what happened to it.
test('a conflict keeps the reasons of the copies skipped before it', async (t) => {
  const f = cacheFixture(t);
  const a = f.write('a.md');
  const b = f.write('b.md');
  const result = await invalidateJobFacts({
    ...f.args,
    liveness: { ...f.liveness, result: 'expired', code: 'expired_body' },
    beforeStamp: async (path) => {
      if (path === a) rmSync(a, { force: true });
      if (path === b) {
        const text = readFileSync(b, 'utf8').replace('job_facts_cache:', 'hard_stops:\n  - "On-site relocation is not possible"\njob_facts_cache:');
        writeFileSync(b, text);
      }
    },
  });
  assert.equal(result.status, 'invalidated-partial');
  assert.ok(result.not_stamped.includes(a) && result.not_stamped.includes(b));
  assert.ok(result.skipped.some((entry) => entry.path === a && /removed while the invalidation ran/.test(entry.reason)));
});

// A layout the writer cannot replace is a skipped copy, not an abort, even when
// it is discovered after the scan.
test('a late layout change is a skipped copy, not an abort', async (t) => {
  const f = cacheFixture(t);
  const a = f.write('a.md');
  const b = f.write('b.md');
  const result = await invalidateJobFacts({
    ...f.args,
    liveness: { ...f.liveness, result: 'expired', code: 'expired_body' },
    beforeStamp: async (path) => {
      if (path !== b) return;
      // A quoted key is a layout the writer refuses to replace: it cannot know
      // the block it would rewrite is the one it read.
      const text = readFileSync(b, 'utf8').replace('job_facts_cache:', '"job_facts_cache":');
      writeFileSync(b, text);
    },
  });
  assert.equal(result.status, 'invalidated-partial', 'the sweep reports partial progress instead of aborting');
  assert.ok(result.stamped.includes(a), 'the copy stamped before it stays stamped');
  assert.ok(result.skipped.some((entry) => entry.path === b && /could not be replaced safely/.test(entry.reason)));
});

// A CRLF report keeps CRLF when its cache block is replaced.
test('the cache block keeps the CRLF terminator', async (t) => {
  const f = cacheFixture(t);
  const a = f.write('a.md');
  const crlf = readFileSync(a, 'utf8').replace(/\n/g, '\r\n');
  writeFileSync(a, crlf);
  const result = await invalidateJobFacts({
    ...f.args,
    liveness: { ...f.liveness, result: 'expired', code: 'expired_body' },
  });
  assert.equal(result.status, 'invalidated');
  const after = readFileSync(a, 'utf8');
  assert.ok(!/(^|[^\r])\n/.test(after), 'no bare LF in a CRLF report');
});

// A skipped copy's reason is written to the CLI's stdout, so it must never carry
// parser output from the report it could not read.
test('a skipped-copy reason carries no parser diagnostics', async (t) => {
  const f = cacheFixture(t);
  const a = f.write('a.md');
  const result = await invalidateJobFacts({
    ...f.args,
    liveness: { ...f.liveness, result: 'expired', code: 'expired_body' },
    beforeStamp: async () => {
      // A key the writer will not replace, and a value YAML rejects: the parse
      // error names a line and a column.
      const text = readFileSync(a, 'utf8').replace('job_facts_cache:', '"job_facts_cache": [');
      writeFileSync(a, text);
    },
  });
  const reasons = (result.skipped ?? []).map((entry) => entry.reason).join(' ');
  assert.ok(reasons.length > 0, 'the copy is reported as skipped');
  assert.ok(!/line \d+|column \d+|bad indentation|unexpected end/i.test(reasons), 'no parser text in the reason');
});

// A hard_stops value that is not a list cannot be read as one: the writer must
// refuse rather than replace the stored text with a one-item list.
test('a scalar hard_stops is refused, not replaced', () => {
  const f = debriefFixture('# Evaluation: Northwind\n\n## Machine Summary\n\n```yaml\ncompany: "Northwind"\nrole: "Platform Engineer"\nfinal_decision: "Apply"\nhard_stops: "On-site travel required"\n```\n');
  try {
    const result = runDebrief(f.root);
    assert.notEqual(result.status, 0, 'the run refuses');
    assert.match(result.stderr, /hard_stops is not a list/);
    assert.match(readFileSync(f.reportPath, 'utf8'), /hard_stops: "On-site travel required"/, 'the stored value is untouched');
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
