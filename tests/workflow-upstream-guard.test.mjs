// tests/workflow-upstream-guard.test.mjs: the project's own maintenance jobs
// run only in career-ops-hq/career-ops.
//
// update-system.mjs ships .github/ to every install (lib/update-manifest.mjs),
// so a fork, or an install pushed to a repo of its own, carries every workflow.
// There a scheduled job has no queue to work and no project secrets: the
// every-30-minutes CI approver alone starts 48 jobs a day, and each fails or
// does nothing (#4616). Release jobs fail on every push to main without the
// release app's secrets. Each such job carries the repository guard that
// readme-badges.yml already uses.
//
// The same holds for the bots that act on the project's own issues, PRs,
// discussions and Discord channel: in a copy they greet, label and post as if
// the copy were career-ops, or fail for want of the project's secrets. They
// are listed in MAINTAINER_ONLY, since no trigger marks them.
//
// CodeQL is the exception: it also runs on pull requests, and a fork that
// enables Actions should keep its code scanning. Only its weekly scan is the
// project's own, so its guard skips the schedule event alone.
//
// Run:  node --test tests/workflow-upstream-guard.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { ROOT } from './helpers.mjs';

const DIR = join(ROOT, '.github/workflows');
const GUARD = "github.repository == 'career-ops-hq/career-ops'";
const EXEMPT = new Set(['codeql.yml']);
const ALWAYS_GUARDED = new Set(['release.yml', 'sbom.yml', 'manifesto-guestbook.yml', 'tests-on-main.yml', 'cv-visual-image.yml']);
const MAINTAINER_ONLY = new Set([
  'auto-triage-scan-output.yml',
  'depends-on.yml',
  'direction-gate.yml',
  'gh-events-feed.yml',
  'hired-wall.yml',
  'label-bot.yml',
  'labeler.yml',
  'ledger-bot.yml',
  'welcome.yml',
]);

// The guard must be a top-level `&&` conjunct. A substring match would accept
// `guard || github.event_name == 'push'`, which still lets fork pushes run.
export function requiresGuard(expr) {
  const src = String(expr ?? '').trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1').trim();
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && c === '&' && src[i + 1] === '&') { parts.push(src.slice(start, i)); start = i + 2; i++; }
    else if (depth === 0 && c === '|' && src[i + 1] === '|') return false;
  }
  parts.push(src.slice(start));
  return parts.some((p) => p.trim() === GUARD);
}

const workflows = readdirSync(DIR)
  .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
  .map((file) => {
    const wf = load(readFileSync(join(DIR, file), 'utf8'));
    // js-yaml reads a bare `on:` key as the boolean true.
    const on = wf.on ?? wf[true] ?? {};
    const triggers = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on);
    return { file, wf, triggers };
  });

const guarded = workflows.filter(
  ({ file, triggers }) =>
    !EXEMPT.has(file) && (ALWAYS_GUARDED.has(file) || MAINTAINER_ONLY.has(file) || triggers.includes('schedule')),
);

test('finds the scheduled workflows', () => {
  assert.ok(guarded.some(({ file }) => file === 'ci-approve.yml'), 'ci-approve.yml must be in scope');
});

test('every listed workflow exists', () => {
  const files = new Set(workflows.map(({ file }) => file));
  for (const file of [...ALWAYS_GUARDED, ...MAINTAINER_ONLY]) assert.ok(files.has(file), `${file} is listed but not in .github/workflows`);
});

test('codeql.yml: the weekly scan runs only in the upstream repository', () => {
  const { wf, triggers } = workflows.find(({ file }) => file === 'codeql.yml');
  assert.ok(triggers.includes('schedule'), 'codeql.yml no longer has a schedule: drop this test and its EXEMPT entry');
  for (const [id, job] of Object.entries(wf.jobs)) {
    assert.equal(job.if, `github.event_name != 'schedule' || ${GUARD}`, `codeql.yml job "${id}" must skip the schedule event outside upstream`);
  }
});

for (const { file, wf } of guarded) {
  test(`${file}: every job runs only in the upstream repository`, () => {
    for (const [id, job] of Object.entries(wf.jobs)) {
      assert.ok(requiresGuard(job.if), `${file} job "${id}" needs ${GUARD} as a required && conjunct of its if`);
    }
  });
}

test('requiresGuard rejects a guard an OR branch bypasses', () => {
  assert.equal(requiresGuard(GUARD), true);
  assert.equal(requiresGuard(`\${{ ${GUARD} && github.event_name == 'push' }}`), true);
  assert.equal(requiresGuard(`${GUARD} && (a || b)`), true);
  assert.equal(requiresGuard(`${GUARD} || github.event_name == 'push'`), false);
  assert.equal(requiresGuard(`github.event_name == 'push' || ${GUARD}`), false);
  assert.equal(requiresGuard(`!(${GUARD})`), false);
  assert.equal(requiresGuard(undefined), false);
});
