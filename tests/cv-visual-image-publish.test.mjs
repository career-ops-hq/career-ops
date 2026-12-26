// tests/cv-visual-image-publish.test.mjs
//
// cv-visual-image.yml publishes the cv-visual image and two test.yml jobs pull
// it. A failed pull builds the image instead, so if the two files named
// different images, every run would go back to building and stay green (#6555).
//
// Run:  node --test tests/cv-visual-image-publish.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { ROOT } from './helpers.mjs';

const DIR = join(ROOT, '.github/workflows');
const workflow = (file) => load(readFileSync(join(DIR, file), 'utf8'));
const imageOf = (job) => job.steps.map((step) => step.env?.IMAGE).filter(Boolean);

const published = imageOf(workflow('cv-visual-image.yml').jobs.publish);

test('the published tag is the hash of the Dockerfile', () => {
  assert.deepEqual(published, [
    "ghcr.io/career-ops-hq/career-ops-cv-visual:${{ hashFiles('tests/cv-visual/Dockerfile') }}",
  ]);
});

for (const id of ['cv-visual', 'tool-suites']) {
  test(`${id} pulls the image cv-visual-image.yml publishes`, () => {
    assert.deepEqual(imageOf(workflow('test.yml').jobs[id]), published);
  });
}

test('only the publish job can write packages', () => {
  const writers = [];
  for (const file of readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f))) {
    const wf = workflow(file);
    const writes = (p) => p === 'write-all' || p?.packages === 'write';
    if (writes(wf.permissions)) writers.push(file);
    for (const [id, job] of Object.entries(wf.jobs)) {
      if (writes(job.permissions)) writers.push(`${file}:${id}`);
    }
  }
  assert.deepEqual(writers, ['cv-visual-image.yml:publish']);
});
