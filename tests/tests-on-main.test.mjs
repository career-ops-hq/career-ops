// tests/tests-on-main.test.mjs — the commit main lands on is checked by the same
// workflow a pull request runs (#8687).
//
// The merge queue verifies the entry it is about to land, so a queued merge is
// covered. A push to main is not: with the queue off, with a merge method that
// bypasses it, or with a commit pushed straight to main, the commit lands with
// nothing having run on it. tests-on-main.yml closes that by calling test.yml.
//
// The failure that matters here is a caller that quietly stops calling: a copy
// of the checks would drift from the pull-request run, and a caller that skips
// every push is green and useless. So these tests read the workflow as YAML and
// check the wiring, not the prose around it.
//
// Run:  node --test tests/tests-on-main.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { ROOT } from './helpers.mjs';

const read = (file) => load(readFileSync(join(ROOT, '.github', 'workflows', file), 'utf8'));
const MAIN = read('tests-on-main.yml');
const TESTS = read('test.yml');

// js-yaml reads a bare `on:` key as the boolean true.
const triggers = (wf) => wf.on ?? wf[true] ?? {};
const [job] = Object.values(MAIN.jobs);

test('a push to main runs the workflow, and nothing else triggers it', () => {
  const on = triggers(MAIN);
  assert.deepEqual(Object.keys(on), ['push'], 'only main pushes; a PR trigger would run every PR twice');
  assert.deepEqual(on.push.branches, ['main']);
});

test('the maintenance pushes to main do not start a run', () => {
  const ignored = triggers(MAIN).push['paths-ignore'];
  for (const path of ['SIGNATURES.md', 'HIRED.md', 'docs/hired-count.json']) {
    assert.ok(ignored.includes(path), `${path} is committed to main by a maintenance job and cannot change what runs`);
  }
  // A path that could change behaviour must not be ignored: one broad pattern
  // would take the run away from code.
  for (const path of ignored) {
    assert.doesNotMatch(path, /\*\*|^docs\/\*$|^\.github\//, `${path} is too broad to ignore`);
  }
});

test('the job calls the pull-request workflow instead of copying it', () => {
  assert.equal(job.uses, './.github/workflows/test.yml');
  assert.equal(job.steps, undefined, 'a job with steps would be a second copy of the checks');
  assert.equal(Object.keys(MAIN.jobs).length, 1);
  // The entry point it needs must exist, or the caller fails at startup.
  assert.ok(Object.hasOwn(triggers(TESTS), 'workflow_call'), 'test.yml needs a workflow_call trigger');
});

test('a commit the merge queue landed is not checked twice', () => {
  assert.match(job.if, /github\.actor != 'github-merge-queue\[bot\]'/);
});

test('a push to main does not cancel the run for the commit before it', () => {
  assert.equal(MAIN.concurrency['cancel-in-progress'], false);
  // The caller's concurrency is not the only one that applies: the called
  // workflow declares its own, and that one cancels by default on a ref.
  assert.match(String(TESTS.concurrency['cancel-in-progress']), /github\.event_name != 'push'/,
    'test.yml cancels superseded runs, which would cancel a main push when the next one starts');
});

test('the caller grants no more than the checks need', () => {
  assert.deepEqual(MAIN.permissions, { contents: 'read' });
});
