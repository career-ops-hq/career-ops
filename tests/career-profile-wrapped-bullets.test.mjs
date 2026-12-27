// `career-profile.mjs import` must read a soft-wrapped bullet (a `- ` item whose
// text goes on over indented lines, as markdown allows) as one item, not one
// item per line, in Experience, Projects and Education.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'career-profile.mjs');

function importAll(cv) {
  const root = mkdtempSync(join(tmpdir(), 'career-profile-wrapped-'));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    writeFileSync(join(root, 'cv.md'), cv);
    const result = spawnSync(process.execPath, [CLI, 'import', 'cv.md', '--review'], {
      cwd: ROOT,
      env: { ...process.env, CAREER_OPS_ROOT: root },
      encoding: 'utf8', input: 'y\n'.repeat(200), timeout: 10000,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, describeSpawn(result));
    return yaml.load(readFileSync(join(root, 'data', 'career-profile.yml'), 'utf8'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const shape = (entries) => entries.map((entry) => ({ label: entry.label, facts: entry.facts.map((fact) => fact.text) }));

test('a wrapped bullet under a ### job is one fact', () => {
  const profile = importAll('## Experience\n### Acme -- Remote\n- Built the data platform that served\n  forty internal teams\n  across three regions.\n- Led hiring.\n');
  assert.deepEqual(shape(profile.experiences), [
    { label: 'Acme -- Remote', facts: ['Built the data platform that served forty internal teams across three regions.', 'Led hiring.'] },
  ]);
  const fact = profile.experiences[0].facts[0];
  assert.equal(fact.evidence.line, 3);
  assert.equal(fact.evidence.quote, '- Built the data platform that served forty internal teams across three regions.');
});

test('a wrapped bullet entry in Projects opens no phantom entry', () => {
  const profile = importAll('## Projects\n- **Tracker**: a job search tool that\n  scores postings.\n- Other project\n');
  assert.deepEqual(shape(profile.projects), [
    { label: 'Tracker: a job search tool that scores postings.', facts: [] },
    { label: 'Other project', facts: [] },
  ]);
});

test('a wrapped bullet entry in Education is one entry, tab-indented continuation included', () => {
  const profile = importAll('## Education\n- BSc Computer Science, State\n\tUniversity, 2018\n- MSc Data Science, 2020\n');
  assert.deepEqual(shape(profile.education), [
    { label: 'BSc Computer Science, State University, 2018', facts: [] },
    { label: 'MSc Data Science, 2020', facts: [] },
  ]);
});

test('a wrapped sub-bullet joins its own line, and stays a fact of the entry above', () => {
  const profile = importAll('## Projects\n- Project A\n  - Shipped the first release\n    in two weeks.\n- Project B\n');
  assert.deepEqual(shape(profile.projects), [
    { label: 'Project A', facts: ['Shipped the first release in two weeks.'] },
    { label: 'Project B', facts: [] },
  ]);
});

test('a blank line or a heading ends the wrap', () => {
  const profile = importAll('## Experience\n### Acme\n- Led hiring.\n\n  Remote team.\n### Beta\n- Built tools.\n');
  assert.deepEqual(shape(profile.experiences), [
    { label: 'Acme', facts: ['Led hiring.', 'Remote team.'] },
    { label: 'Beta', facts: ['Built tools.'] },
  ]);
});
