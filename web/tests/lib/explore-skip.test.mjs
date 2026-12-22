// Explore's Skip writes one thing: the posting's row in data/pipeline.md, closed.
// The cases below are the ones the feature has to hold (#9682): a posting with no
// row, a posting already in the pipeline under another spelling of its link, a
// row already closed (ticked or struck through), and a role the workplace-geography
// policy keeps out of the Inbox — Skip still rules it out, Add stays blocked.
//
// Run (from web/, as `npm test` does):  node --test tests/lib/explore-skip.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from '../../../tests/helpers/describe-spawn.mjs';
import * as yaml from 'js-yaml';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ADAPTER = pathToFileURL(path.join(ROOT, 'web/src/lib/core/pipeline.ts')).href;
const LOADER = pathToFileURL(path.join(ROOT, 'web/tests/helpers/web-ts-alias-loader.mjs')).href;

const code = `
  const { skipOffersToPipeline, addOffersToPipeline } = await import(${JSON.stringify(ADAPTER)});
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  const input = JSON.parse(text);
  const out = input.add
    ? await addOffersToPipeline(input.offers)
    : await skipOffersToPipeline(input.offers);
  console.log(JSON.stringify(out));
`;

function childEnv(root) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('CAREER_OPS_')) delete env[key];
  return { ...env, CAREER_OPS_ROOT: root, CAREER_OPS_CODE_ROOT: ROOT };
}

function call(root, payload) {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--import', LOADER, '--input-type=module', '-e', code], {
    cwd: root, input: JSON.stringify(payload), env: childEnv(root), encoding: 'utf8', timeout: 30_000,
  });
  return result;
}

function withRoot(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-skip-'));
  try { return run(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const offer = (id, over = {}) => ({ company: 'Acme', title: 'Data Analyst ' + id, source: 'fixture', url: 'https://boards.greenhouse.io/acme/jobs/' + id, ...over });

test('a posting with no pipeline row is written closed, and no scan-history row is recorded', () => withRoot((root) => {
  const result = call(root, { offers: [offer('1')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip writes a closed row'));
  assert.deepEqual(JSON.parse(result.stdout), { skipped: 1, rows: ["https://boards.greenhouse.io/acme/jobs/1"] });
  const text = fs.readFileSync(path.join(root, 'data/pipeline.md'), 'utf8');
  assert.match(text, /^- \[x\] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/1 \| Acme \| Data Analyst 1$/m);
  assert.equal(fs.existsSync(path.join(root, 'data/scan-history.tsv')), false, 'skip records no scan-history row');
}));

test('a posting already in the pipeline under another spelling of its link closes that row and adds no second one', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  const platform = path.join(root, 'data/pipeline.md');
  fs.writeFileSync(platform, [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [ ] https://boards.greenhouse.io/acme/jobs/2?gh_src=abc123 | Acme | Data Analyst 2', '',
    '## Processed', '',
  ].join('\n'));
  const result = call(root, { offers: [offer('2')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip closes the existing row'));
  assert.deepEqual(JSON.parse(result.stdout), { skipped: 1, rows: ["https://boards.greenhouse.io/acme/jobs/2?gh_src=abc123"] });
  const text = fs.readFileSync(platform, 'utf8');
  assert.match(text, /^- \[x\] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/2\?gh_src=abc123 \| Acme \| Data Analyst 2$/m);
  assert.equal(text.split('\n').filter((line) => line.includes('greenhouse.io/acme/jobs/2')).length, 1, 'no second row for the same posting');
}));

test('a row already closed, ticked or struck through, counts as skipped and the file is left alone', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  const platform = path.join(root, 'data/pipeline.md');
  const before = [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [x] https://boards.greenhouse.io/acme/jobs/3 | Acme | Data Analyst 3',
    '- [ ] ~~https://boards.greenhouse.io/acme/jobs/4 | Acme | Data Analyst 4~~ — posting expired (liveness sweep)', '',
    '## Processed', '',
  ].join('\n');
  fs.writeFileSync(platform, before);
  const result = call(root, { offers: [offer('3'), offer('4')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip leaves closed rows alone'));
  assert.deepEqual(JSON.parse(result.stdout), { skipped: 2, rows: [] });
  assert.equal(fs.readFileSync(platform, 'utf8'), before);
}));

test('a role the workplace-geography policy keeps out of the Inbox can still be skipped', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(path.join(root, 'portals.yml'), yaml.dump({
    location_filter: { workplace_policy: { onsite_locations: ['Barcelona'], remote_countries: ['Spain'] } },
  }));
  const blocked = offer('5', { location: 'Remote Australia' });
  const added = call(root, { offers: [blocked], add: true });
  assert.equal(added.status, 0, describeSpawn(added, 'Add still refuses a policy-blocked role'));
  assert.equal(JSON.parse(added.stdout).added, 0);
  assert.equal(fs.existsSync(path.join(root, 'data/pipeline.md')), false, 'Add wrote nothing');

  const result = call(root, { offers: [blocked] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip works outside the policy'));
  assert.deepEqual(JSON.parse(result.stdout), { skipped: 1, rows: ["https://boards.greenhouse.io/acme/jobs/5"] });
  const text = fs.readFileSync(path.join(root, 'data/pipeline.md'), 'utf8');
  assert.match(text, /^- \[x\] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/5 \| Acme \| Data Analyst 5/m);
}));

test('an offer without an http(s) posting URL writes nothing', () => withRoot((root) => {
  const result = call(root, { offers: [{ company: 'Acme', title: 'X', url: 'javascript:alert(1)' }] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip drops a non-posting URL'));
  assert.deepEqual(JSON.parse(result.stdout), { skipped: 0, rows: [] });
  assert.equal(fs.existsSync(path.join(root, 'data/pipeline.md')), false);
}));

test('a closed row for the posting does not hide an open row of the same posting', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  const platform = path.join(root, 'data/pipeline.md');
  fs.writeFileSync(platform, [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [x] ~~https://boards.greenhouse.io/acme/jobs/6?gh_src=abc | Acme | Data Analyst 6~~ — posting expired (liveness sweep)',
    '- [ ] https://boards.greenhouse.io/acme/jobs/6 | Acme | Data Analyst 6', '',
    '## Processed', '',
  ].join('\n'));
  const result = call(root, { offers: [offer('6')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip closes the open row'));
  assert.deepEqual(JSON.parse(result.stdout), { skipped: 1, rows: ["https://boards.greenhouse.io/acme/jobs/6"] });
  const text = fs.readFileSync(platform, 'utf8');
  assert.match(text, /^- \[x\] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/6 \| Acme \| Data Analyst 6$/m);
}));

test('a posting the pipeline holds as a local:jds/ row is closed by that reference', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.mkdirSync(path.join(root, 'jds'));
  fs.writeFileSync(path.join(root, 'jds/acme-7.md'), '---\nurl: https://boards.greenhouse.io/acme/jobs/7\ncompany: Acme\n---\n\nJob text.\n');
  const platform = path.join(root, 'data/pipeline.md');
  fs.writeFileSync(platform, [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [ ] local:jds/acme-7.md | Acme | Data Analyst 7', '',
    '## Processed', '',
  ].join('\n'));
  const result = call(root, { offers: [offer('7')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip closes the cached-JD row'));
  assert.deepEqual(JSON.parse(result.stdout), { skipped: 1, rows: ['local:jds/acme-7.md'] });
  const text = fs.readFileSync(platform, 'utf8');
  assert.match(text, /^- \[x\] local:jds\/acme-7\.md \| Acme \| Data Analyst 7$/m);
  assert.equal(text.split('\n').filter((line) => line.includes('acme-7')).length, 1, 'no second row for the posting');
}));
