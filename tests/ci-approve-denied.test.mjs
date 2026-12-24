// tests/ci-approve-denied.test.mjs — one run the token cannot approve must not
// stop the pass or turn it red.
//
// GitHub only lets a person with write access approve the runs of a PR opened
// by its Copilot coding agent, so the workflow token gets a 403 on them every
// time. ci-approve used to stop the whole pass on the first 403 and exit 1,
// which held back every SHA queued after it and sent a red run every 30 min.
// Now:
//   - runs on a `copilot/…` branch (or triggered by the Copilot agent) are not
//     attempted: they are listed in the job summary as "approved by hand";
//   - a 403 on one run is recorded with its PR and the pass moves on;
//   - only a pass where EVERY approval attempt got a 403 stays red, since then
//     the token cannot approve anything.
//
// OFFLINE: main() is driven against a stubbed `fetch`; no token, no network.
//
// Run:  node --test tests/ci-approve-denied.test.mjs

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main, isCopilotRun, deniedEverywhere } from '../.github/scripts/ci-approve.mjs';

const REPO = 'owner/repo';
const NOW = new Date().toISOString();

/** An open PR whose head is `sha`, opened by a person, touching one safe file. */
function openPr(number, sha) {
  return { number, state: 'open', created_at: NOW, head: { sha }, user: { login: `user${number}`, type: 'User' } };
}
function heldRun(id, sha, extra = {}) {
  return { id, name: `job${id}`, event: 'pull_request', head_sha: sha, head_branch: 'feature', actor: { login: 'someone' }, triggering_actor: { login: 'someone' }, ...extra };
}

/**
 * Stub GitHub. `prs` = open PRs, `runs` = held runs, `approve(id)` = HTTP status
 * for the approval POST (201 by default). Returns the list of approval POSTs.
 */
function stubGitHub({ prs, runs, approve = () => 201 }) {
  const posted = [];
  const json = (status, body, headers = {}) => new Response(body == null ? '' : JSON.stringify(body), { status, headers });
  globalThis.fetch = async (url, { method = 'GET' } = {}) => {
    const u = new URL(url);
    const p = u.pathname.replace(`/repos/${REPO}/`, '');
    if (method === 'POST') {
      const id = Number(/^actions\/runs\/(\d+)\/approve$/.exec(p)?.[1]);
      posted.push(id);
      const status = approve(id);
      if (status === 403) return json(403, { message: 'Resource not accessible by integration' });
      if (status === 'rate') return json(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' });
      return json(status, null);
    }
    if (p === 'pulls') return json(200, prs);
    if (p === 'actions/runs') return json(200, { total_count: runs.length, workflow_runs: runs });
    const detail = /^pulls\/(\d+)$/.exec(p);
    if (detail) {
      const pr = prs.find((x) => x.number === Number(detail[1]));
      return json(200, { base: { sha: 'base' }, head: { sha: pr.head.sha }, changed_files: 1 });
    }
    if (p.startsWith('compare/')) return json(200, { status: 'ahead', files: [{ filename: 'README.md' }] });
    return json(404, { message: `unexpected ${method} ${p}` });
  };
  return posted;
}

let summary, saved;
beforeEach(() => {
  saved = { fetch: globalThis.fetch, env: { ...process.env }, exitCode: process.exitCode, write: process.stdout.write };
  summary = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ci-approve-')), 'summary.md');
  Object.assign(process.env, { GITHUB_TOKEN: 'test', GITHUB_REPOSITORY: REPO, GITHUB_STEP_SUMMARY: summary, DRY_RUN: '' });
  delete process.env.CI_APPROVE_TOKEN; delete process.env.CI_APPROVE_MAX;
  process.stdout.write = () => true; // main() logs every line; keep the test output readable
});
afterEach(() => {
  globalThis.fetch = saved.fetch; process.env = saved.env; process.stdout.write = saved.write;
  process.exitCode = saved.exitCode;
});

/** Run main() and return the exit code it set, then clear it so the test runner stays green. */
async function run() {
  process.exitCode = undefined;
  await main();
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  return { code, summary: fs.readFileSync(summary, 'utf8') };
}

test('isCopilotRun: copilot/ branch or Copilot actor, nothing else', () => {
  assert.equal(isCopilotRun(heldRun(1, 'a', { head_branch: 'copilot/fix-something' })), true);
  assert.equal(isCopilotRun(heldRun(1, 'a', { actor: { login: 'Copilot' } })), true);
  assert.equal(isCopilotRun(heldRun(1, 'a', { triggering_actor: { login: 'copilot-swe-agent[bot]' } })), true);
  assert.equal(isCopilotRun(heldRun(1, 'a')), false);
  assert.equal(isCopilotRun(heldRun(1, 'a', { head_branch: 'fix/copilot-docs' })), false);
  assert.equal(isCopilotRun(heldRun(1, 'a', { actor: { login: 'copilotfan' } })), false);
  assert.equal(isCopilotRun(null), false);
});

test('deniedEverywhere: red only when every attempt was a 403', () => {
  assert.equal(deniedEverywhere({ attempted: 3, denied: 3 }), true);
  assert.equal(deniedEverywhere({ attempted: 9, denied: 1 }), false);
  assert.equal(deniedEverywhere({ attempted: 0, denied: 0 }), false);
});

test('a Copilot run is never attempted, is listed for a person, and the pass stays green', async () => {
  const posted = stubGitHub({
    prs: [openPr(1, 'sha1'), openPr(2, 'sha2')],
    runs: [heldRun(11, 'sha1', { head_branch: 'copilot/reproduce-bug' }), heldRun(12, 'sha1', { head_branch: 'copilot/reproduce-bug' }), heldRun(21, 'sha2')],
    approve: (id) => (id === 11 || id === 12 ? 403 : 201),
  });
  const { code, summary: md } = await run();
  assert.deepEqual(posted, [21], 'only the non-Copilot run is posted');
  assert.equal(code, 0);
  assert.match(md, /#1 sha1: 2 runs del agente Copilot: los aprueba una persona a mano/);
  assert.match(md, /a mano \(agente Copilot[^)]*\): #1 \(2 runs\)/);
  assert.match(md, /1 SHAs aprobados \(1 runs\)/);
});

test('a 403 on one run is recorded with its PR and the next SHAs are still approved', async () => {
  // The 403 SHA comes first: before the fix, everything after it waited forever.
  const posted = stubGitHub({
    prs: [openPr(1, 'sha1'), openPr(2, 'sha2'), openPr(3, 'sha3')],
    runs: [heldRun(11, 'sha1'), heldRun(12, 'sha1'), heldRun(21, 'sha2'), heldRun(31, 'sha3')],
    approve: (id) => (id === 11 ? 403 : 201),
  });
  const { code, summary: md } = await run();
  assert.deepEqual(posted, [11, 21, 31], 'run 12 shares SHA and PR with the denied run, so it is not attempted');
  assert.equal(code, 0, 'one denied run must not turn the pass red');
  assert.match(md, /run 11 \(job11, #1\): 403 al aprobar: lo aprueba una persona a mano; 1 runs más de este SHA no se intentan/);
  assert.match(md, /403 al aprobar, a mano: run 11 \(#1\)/);
  assert.match(md, /2 SHAs aprobados \(2 runs\); 1 con 403, a mano/);
  assert.doesNotMatch(md, /no puede aprobar runs de forks/);
});

test('when every attempt is a 403 the token cannot approve anything: red', async () => {
  stubGitHub({
    prs: [openPr(1, 'sha1'), openPr(2, 'sha2')],
    runs: [heldRun(11, 'sha1'), heldRun(21, 'sha2')],
    approve: () => 403,
  });
  const { code, summary: md } = await run();
  assert.equal(code, 1);
  assert.match(md, /GITHUB_TOKEN no puede aprobar runs de forks \(403\)/);
  assert.match(md, /todos los intentos dieron 403/);
});

test('only Copilot runs held: nothing attempted, nothing red', async () => {
  const posted = stubGitHub({ prs: [openPr(1, 'sha1')], runs: [heldRun(11, 'sha1', { head_branch: 'copilot/x' })] });
  const { code } = await run();
  assert.deepEqual(posted, []);
  assert.equal(code, 0);
});

test('a rate limit still stops the pass without turning it red', async () => {
  const posted = stubGitHub({
    prs: [openPr(1, 'sha1'), openPr(2, 'sha2')],
    runs: [heldRun(11, 'sha1'), heldRun(21, 'sha2')],
    approve: () => 'rate',
  });
  const { code, summary: md } = await run();
  assert.deepEqual(posted, [11], 'the pass stops at the first rate limit');
  assert.equal(code, 0);
  assert.match(md, /límite de tasa de GitHub \(403\): se para la pasada/);
  assert.doesNotMatch(md, /no puede aprobar runs de forks/);
});
