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
import { applyInboxSkip } from '../../../lib/inbox-skip.mjs';
import * as yaml from 'js-yaml';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ADAPTER = pathToFileURL(path.join(ROOT, 'web/src/lib/core/pipeline.ts')).href;
const LOADER = pathToFileURL(path.join(ROOT, 'web/tests/helpers/web-ts-alias-loader.mjs')).href;

const code = `
  const { skipOffersToPipeline, addOffersToPipeline, closedOffersInPipeline } = await import(${JSON.stringify(ADAPTER)});
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  const input = JSON.parse(text);
  const out = input.closed
    ? await closedOffersInPipeline(input.closed)
    : input.add
      ? await addOffersToPipeline(input.offers)
      : await skipOffersToPipeline(input.offers);
  console.log(JSON.stringify(out));
`;

function childEnv(root) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('CAREER_OPS_')) delete env[key];
  return { ...env, CAREER_OPS_ROOT: root, CAREER_OPS_CODE_ROOT: ROOT };
}

function call(root, payload, extraEnv) {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--import', LOADER, '--input-type=module', '-e', code], {
    cwd: root, input: JSON.stringify(payload), env: { ...childEnv(root), ...extraEnv }, encoding: 'utf8', timeout: 30_000,
  });
  return result;
}

function withRoot(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-skip-'));
  try { return run(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const offer = (id, over = {}) => ({ company: 'Acme', title: 'Data Analyst ' + id, source: 'fixture', url: 'https://boards.greenhouse.io/acme/jobs/' + id, ...over });

// rows name what an undo has to reopen: the row's URL spelling and the line the
// skip wrote in pipeline.md. Most cases below assert the URLs and the count;
// the row-scoped undo has its own tests.
function assertSkipped(result, skipped, urls) {
  const out = JSON.parse(result.stdout);
  assert.equal(out.skipped, skipped);
  assert.deepEqual(out.rows.map((row) => row.url), urls);
  assert.ok(out.rows.every((row) => typeof row.row === 'string' && row.row.startsWith('- [x] ') && Number.isInteger(row.at) && row.at >= 0 && Number.isInteger(row.of) && row.of > row.at), 'each row carries the line it wrote, its ordinal and the identical-row count');
  return out;
}

test('a posting whose URL carries brackets is appended and closed: the row stores it escaped, the match reads it back', () => withRoot((root) => {
  // pipeline.md stores a URL with its brackets backslash-escaped; the offer
  // arrives plain. The key of the stored row is computed on the unescaped URL,
  // so the row this Skip just appended is the row it goes on to close.
  const url = 'https://boards.greenhouse.io/acme/jobs/[7]';
  const result = call(root, { offers: [offer('7', { url, title: 'Data Analyst 7' })] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip closes the bracketed row it appended'));
  // The handle names the URL the offer carried (the row is found by its line
  // text on undo); the row itself keeps the stored, escaped spelling.
  const out = assertSkipped(result, 1, [url]);
  assert.equal(out.rows[0].row, '- [x] https://boards.greenhouse.io/acme/jobs/\\[7\\] | Acme | Data Analyst 7');
  const text = fs.readFileSync(path.join(root, 'data/pipeline.md'), 'utf8');
  assert.match(text, /^- \[x\] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/\\\[7\\\] \| Acme \| Data Analyst 7$/m);
}));

test('a URL whose stored row would pass the 2048-character cap is refused before any write', () => withRoot((root) => {
  // sanitizePipelineUrl escapes a bracket (two more characters: 2050) and
  // percent-encodes a backtick or `<`, `>` or `|` (three characters for one:
  // 2050). The writer reads a cell back under the same 2048-character cap, so a
  // row over it could never be matched again to its offer: the offer is
  // refused with a clear error and nothing is written.
  for (const [name, url] of [
    ['brackets', 'https://example.com/[' + 'a'.repeat(2026) + ']'],
    ['backtick', 'https://example.com/' + 'a'.repeat(2027) + '`'],
  ]) {
    assert.equal(url.length, 2048, name);
    const result = call(root, { offers: [offer('8', { url, title: 'Data Analyst 8' })] });
    assert.equal(result.status, 0, describeSpawn(result, `Skip refuses a 2048-character URL with ${name}`));
    const out = JSON.parse(result.stdout);
    assert.equal(out.skipped, 0, name);
    assert.deepEqual(out.rows, [], name);
    assert.equal(out.code, 'url-too-long', name);
    assert.match(out.error, /too long to store in pipeline\.md/, name);
    assert.match(out.error, /2050 characters, the limit is 2048/, name);
    assert.equal(fs.existsSync(path.join(root, 'data/pipeline.md')), false, `${name}: nothing is written`);
  }
}));

test('a URL whose stored row fits the cap is still appended and closed', () => withRoot((root) => {
  // Two characters under the limit: the escaped cell is exactly 2048.
  const url = 'https://example.com/[' + 'a'.repeat(2024) + ']';
  assert.equal(url.length, 2046);
  const result = call(root, { offers: [offer('9', { url, title: 'Data Analyst 9' })] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip closes the row of a 2046-character URL with brackets'));
  const out = assertSkipped(result, 1, [url]);
  const BS = String.fromCharCode(92);
  const stored = '- [x] ' + url.replace(/[[\]]/g, (c) => BS + c) + ' | Acme | Data Analyst 9';
  assert.equal(out.rows[0].row, stored);
  const text = fs.readFileSync(path.join(root, 'data/pipeline.md'), 'utf8');
  assert.ok(text.includes(stored), text.slice(0, 200));
}));

test('a posting in a plain checklist keeps the rows it had in the writer scope when Skip adds the first Pending heading', () => withRoot((root) => {
  // A plain checklist (no `## Pending`) is a supported pipeline file. Skip of a
  // new posting appends a row, and appendToPipeline writes the rows under a new
  // `## Pending` heading without moving the rows the file already had — those
  // stay Pending rows the Inbox can still toggle.
  fs.mkdirSync(path.join(root, 'data'));
  const platform = path.join(root, 'data/pipeline.md');
  fs.writeFileSync(platform, ['# Pipeline', '', '- [ ] https://boards.greenhouse.io/acme/jobs/1 | Acme | Data Analyst 1', ''].join('\n'));
  const result = call(root, { offers: [offer('2')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip writes the Pending heading and closes its row'));
  assertSkipped(result, 1, ['https://boards.greenhouse.io/acme/jobs/2']);
  const text = fs.readFileSync(platform, 'utf8');
  assert.match(text, /^## Pending$/m);
  assert.match(text, /^- \[x\] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/2 \| Acme \| Data Analyst 2$/m);
  const toggled = applyInboxSkip(text, 'https://boards.greenhouse.io/acme/jobs/1', true);
  assert.equal(toggled.ok, true, 'the row the plain checklist already had is still in the writer scope');
  assert.equal(toggled.changed, 1);
}));

test('a posting with no pipeline row is written closed, and no scan-history row is recorded', () => withRoot((root) => {
  const result = call(root, { offers: [offer('1')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip writes a closed row'));
  assertSkipped(result, 1, ["https://boards.greenhouse.io/acme/jobs/1"]);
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
  const out = assertSkipped(result, 1, ["https://boards.greenhouse.io/acme/jobs/2?gh_src=abc123"]);
  assert.equal(out.rows[0].row, '- [x] https://boards.greenhouse.io/acme/jobs/2?gh_src=abc123 | Acme | Data Analyst 2');
  const text = fs.readFileSync(platform, 'utf8');
  assert.match(text, /^- \[x\] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/2\?gh_src=abc123 \| Acme \| Data Analyst 2$/m);
  assert.equal(text.split('\n').filter((line) => line.includes('greenhouse.io/acme/jobs/2')).length, 1, 'no second row for the same posting');
}));

test('a posting whose offer URL carries | closes the row stored with %7C in its place', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  const platform = path.join(root, 'data/pipeline.md');
  fs.writeFileSync(platform, [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [ ] https://example.com/jobs/a%7Cb | Acme | Engineer | Madrid', '',
    '## Processed', '',
  ].join('\n'));
  // The row stores the URL the way sanitizePipelineUrl writes it, | as %7C;
  // the offer arrives with the plain |. The lookup keys both spellings alike.
  const result = call(root, { offers: [{ company: 'Acme', title: 'Engineer', location: 'Madrid', source: 'fixture', url: 'https://example.com/jobs/a|b' }] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip closes the %7C row'));
  const out = assertSkipped(result, 1, ['https://example.com/jobs/a%7Cb']);
  assert.equal(out.rows[0].row, '- [x] https://example.com/jobs/a%7Cb | Acme | Engineer | Madrid');
  const text = fs.readFileSync(platform, 'utf8');
  assert.match(text, /^- \[x\] https:\/\/example\.com\/jobs\/a%7Cb \| Acme \| Engineer \| Madrid$/m);
  assert.equal(text.split('\n').filter((line) => line.includes('jobs/a%7Cb')).length, 1, 'the row closes in place, no second row');
}));

test('a posting whose offer URL carries | is appended closed when it has no row yet', () => withRoot((root) => {
  const url = 'https://example.com/jobs/a|b';
  const result = call(root, { offers: [offer('12', { url, company: 'Acme', title: 'Engineer' })] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip appends and closes the %7C row'));
  const out = assertSkipped(result, 1, ['https://example.com/jobs/a%7Cb']);
  assert.equal(out.rows[0].row, '- [x] https://example.com/jobs/a%7Cb | Acme | Engineer');
  const text = fs.readFileSync(path.join(root, 'data/pipeline.md'), 'utf8');
  assert.match(text, /^- \[x\] https:\/\/example\.com\/jobs\/a%7Cb \| Acme \| Engineer$/m);
  assert.equal(text.split('\n').filter((line) => line.includes('jobs/a%7Cb')).length, 1, 'one row, stored with %7C and closed');
}));

test('a failed Skip leaves an existing row in place when the append wrote nothing', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  const platform = path.join(root, 'data/pipeline.md');
  const before = [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [ ] https://example.com/jobs/a | Acme | Engineer | Madrid', '',
    '## Processed', '',
  ].join('\n');
  fs.writeFileSync(platform, before);
  // The writer reads the URL as its first token (https://example.com/jobs/a),
  // so the append finds the existing row a duplicate and writes nothing; the
  // lookup keyed the whole URL and proposed the same line. Nothing was
  // written, so the failed Skip must not take the existing row back out.
  const result = call(root, { offers: [{ company: 'Acme', title: 'Engineer', location: 'Madrid', source: 'fixture', url: 'https://example.com/jobs/a extra' }] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip reports the missing Pending row'));
  const out = JSON.parse(result.stdout);
  assert.equal(out.skipped, 0);
  assert.match(out.error, /no Pending pipeline row to close/);
  assert.deepEqual(out.rows, []);
  assert.equal(fs.readFileSync(platform, 'utf8'), before, 'the existing row is left byte-identical');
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
  assertSkipped(result, 2, []);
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
  assertSkipped(result, 1, ["https://boards.greenhouse.io/acme/jobs/5"]);
  const text = fs.readFileSync(path.join(root, 'data/pipeline.md'), 'utf8');
  assert.match(text, /^- \[x\] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/5 \| Acme \| Data Analyst 5/m);
}));

test('an offer without an http(s) posting URL writes nothing', () => withRoot((root) => {
  const result = call(root, { offers: [{ company: 'Acme', title: 'X', url: 'javascript:alert(1)' }] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip drops a non-posting URL'));
  assertSkipped(result, 0, []);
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
  const out = assertSkipped(result, 1, ["https://boards.greenhouse.io/acme/jobs/6"]);
  assert.equal(out.rows[0].row, '- [x] https://boards.greenhouse.io/acme/jobs/6 | Acme | Data Analyst 6', 'the open row, not the struck-through one above it');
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
  const out = assertSkipped(result, 1, ['local:jds/acme-7.md']);
  assert.equal(out.rows[0].row, '- [x] local:jds/acme-7.md | Acme | Data Analyst 7');
  const text = fs.readFileSync(platform, 'utf8');
  assert.match(text, /^- \[x\] local:jds\/acme-7\.md \| Acme \| Data Analyst 7$/m);
  assert.equal(text.split('\n').filter((line) => line.includes('acme-7')).length, 1, 'no second row for the posting');
}));

test('a URL quoted in a local row note neither closes that row nor counts the posting closed', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.mkdirSync(path.join(root, 'jds'));
  fs.writeFileSync(path.join(root, 'jds/acme-70.md'), '---\nurl: https://boards.greenhouse.io/acme/jobs/70\ncompany: Acme\n---\n\nJob text.\n');
  const platform = path.join(root, 'data/pipeline.md');
  const before = [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [ ] local:jds/acme-70.md | Acme | Data Analyst 70 | note: related to https://boards.greenhouse.io/acme/jobs/7',
    '', '## Processed', '',
  ].join('\n');
  fs.writeFileSync(platform, before);
  // The quoted link is a note, not the posting the row names: the row is keyed
  // by its cached JD's frontmatter URL, so the posting is not closed...
  const closedRead = call(root, { closed: [offer('7').url] });
  assert.equal(closedRead.status, 0, describeSpawn(closedRead, 'the closed read ignores a URL quoted in a note'));
  assert.deepEqual(JSON.parse(closedRead.stdout), { closed: [] }, 'a note URL does not count the posting closed');
  // ...and Skip does not close the local row for it either: it adds and closes
  // its own row for the posting the note quotes, leaving the local /70 row as
  // it was.
  const skipResult = call(root, { offers: [offer('7')] });
  assert.equal(skipResult.status, 0, describeSpawn(skipResult, 'Skip writes its own closed row for a note URL'));
  const out = assertSkipped(skipResult, 1, [offer('7').url]);
  assert.equal(out.rows[0].row, '- [x] https://boards.greenhouse.io/acme/jobs/7 | Acme | Data Analyst 7');
  const text = fs.readFileSync(platform, 'utf8');
  assert.match(text, /^- \[ \] local:jds\/acme-70\.md \| Acme \| Data Analyst 70 \| note: related to https:\/\/boards\.greenhouse\.io\/acme\/jobs\/7$/m, 'the local row is left open and unchanged');
  assert.match(text, /^- \[x\] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/7 \| Acme \| Data Analyst 7$/m, 'Skip added and closed its own row');
}));

test('a cached-JD row is matched by its own frontmatter URL, not a link quoted in its note', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.mkdirSync(path.join(root, 'jds'));
  fs.writeFileSync(path.join(root, 'jds/acme-7.md'), '---\nurl: https://boards.greenhouse.io/acme/jobs/7\ncompany: Acme\n---\n\nJob text.\n');
  const platform = path.join(root, 'data/pipeline.md');
  fs.writeFileSync(platform, [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [ ] local:jds/acme-7.md | Acme | Data Analyst 7 | note: reposted at https://boards.greenhouse.io/acme/jobs/70',
    '', '## Processed', '',
  ].join('\n'));
  // The note's link does not make the row the posting it quotes...
  const closedRead = call(root, { closed: [offer('70').url] });
  assert.equal(closedRead.status, 0, describeSpawn(closedRead, 'the closed read keys a local row by its frontmatter'));
  assert.deepEqual(JSON.parse(closedRead.stdout), { closed: [] });
  // ...and the posting its frontmatter names closes that row.
  const result = call(root, { offers: [offer('7')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip closes the cached-JD row by its frontmatter URL'));
  const out = assertSkipped(result, 1, ['local:jds/acme-7.md']);
  assert.equal(out.rows[0].row, '- [x] local:jds/acme-7.md | Acme | Data Analyst 7 | note: reposted at https://boards.greenhouse.io/acme/jobs/70');
  const text = fs.readFileSync(platform, 'utf8');
  assert.match(text, /^- \[x\] local:jds\/acme-7\.md \| Acme \| Data Analyst 7 \| note: reposted at https:\/\/boards\.greenhouse\.io\/acme\/jobs\/70$/m);
}));

test('a mixed batch fails and names the posting it could not close, keeping the rows it did close', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  const platform = path.join(root, 'data/pipeline.md');
  fs.writeFileSync(platform, [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [ ] https://boards.greenhouse.io/acme/jobs/20 | Acme | Data Analyst 20', '',
    '## Watching', '',
    '- [ ] https://boards.greenhouse.io/acme/jobs/21 | Acme | Data Analyst 21', '',
    '## Processed', '',
  ].join('\n'));
  // jobs/20 closes in Pending; jobs/21 has a row only outside the Pending
  // scope, which Skip may not edit: the batch is an error naming jobs/21,
  // and the row it did close keeps its undo handle.
  const result = call(root, { offers: [offer('20'), offer('21')] });
  assert.equal(result.status, 0, describeSpawn(result, 'the mixed batch reports the posting it could not close'));
  const out = JSON.parse(result.stdout);
  assert.equal(out.skipped, 1, 'the posting that closed is still counted');
  assert.deepEqual(out.rows.map((row) => row.url), ['https://boards.greenhouse.io/acme/jobs/20'], 'its undo handle travels with the error');
  assert.match(out.error, /could not close https:\/\/boards\.greenhouse\.io\/acme\/jobs\/21: no Pending pipeline row to close/);
  const text = fs.readFileSync(platform, 'utf8');
  assert.match(text, /^- \[x\] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/20 \| Acme \| Data Analyst 20$/m);
  assert.match(text, /^- \[ \] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/21 \| Acme \| Data Analyst 21$/m, 'the row outside Pending is left alone');
}));

test('the undo reopens the line Skip closed and leaves an already checked row with the same URL checked', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  const platform = path.join(root, 'data/pipeline.md');
  fs.writeFileSync(platform, [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [x] https://boards.greenhouse.io/acme/jobs/8 | Acme | Data Analyst 8',
    '- [ ] https://boards.greenhouse.io/acme/jobs/8 | Acme | Data Analyst 8 (re-posted)', '',
    '## Processed', '',
  ].join('\n'));
  const result = call(root, { offers: [offer('8')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip closes the open duplicate'));
  const out = assertSkipped(result, 1, ['https://boards.greenhouse.io/acme/jobs/8']);
  assert.equal(out.rows.length, 1, 'only the open row was closed');
  assert.equal(out.rows[0].row, '- [x] https://boards.greenhouse.io/acme/jobs/8 | Acme | Data Analyst 8 (re-posted)');
  const closed = fs.readFileSync(platform, 'utf8');
  assert.match(closed.split('\n')[4], /^- \[x\]/, 'the row the user had checked is untouched');
  assert.match(closed.split('\n')[5], /^- \[x\]/);

  const undo = applyInboxSkip(closed, 'https://boards.greenhouse.io/acme/jobs/8', false, { row: out.rows[0].row });
  assert.equal(undo.ok, true);
  assert.equal(undo.changed, 1);
  assert.match(undo.text.split('\n')[4], /^- \[x\]/, 'the already checked row stays checked');
  assert.match(undo.text.split('\n')[5], /^- \[ \]/, 'the row Skip closed is open again');
}));

test('an unchecked row only outside the Pending section is not a row Skip can close', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  const platform = path.join(root, 'data/pipeline.md');
  const before = [
    '# Pipeline — Pending URLs', '', '## Pending', '', '## Watching', '',
    '- [ ] https://boards.greenhouse.io/acme/jobs/9 | Acme | Data Analyst 9', '',
    '## Processed', '',
  ].join('\n');
  fs.writeFileSync(platform, before);
  const result = call(root, { offers: [offer('9')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip reports the missing Pending row'));
  const out = JSON.parse(result.stdout);
  assert.equal(out.skipped, 0);
  assert.match(out.error, /no Pending pipeline row to close/);
  assert.equal(fs.readFileSync(platform, 'utf8'), before, 'the file is left alone');
}));

test('the undo finds the row by its line text even after another row above it is removed (reconcile)', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  const platform = path.join(root, 'data/pipeline.md');
  fs.writeFileSync(platform, [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [ ] https://boards.greenhouse.io/acme/jobs/10 | Acme | Data Analyst 10',
    '- [x] https://boards.greenhouse.io/acme/jobs/11 | Acme | Data Analyst 11 (original)',
    '- [ ] https://boards.greenhouse.io/acme/jobs/11 | Acme | Data Analyst 11 (re-posted)', '',
    '## Processed', '',
  ].join('\n'));
  const result = call(root, { offers: [offer('11')] });
  assert.equal(result.status, 0, describeSpawn(result, 'Skip closes the open re-post'));
  const out = assertSkipped(result, 1, ['https://boards.greenhouse.io/acme/jobs/11']);
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].row, '- [x] https://boards.greenhouse.io/acme/jobs/11 | Acme | Data Analyst 11 (re-posted)');

  // Reconcile drops the unrelated row above: the checked twin now sits on the
  // line the skip closed. The undo names the row text, so it still reopens the
  // re-post and leaves the twin checked.
  const closed = fs.readFileSync(platform, 'utf8');
  const shifted = closed.split('\n').filter((line) => !line.includes('jobs/10')).join('\n');
  const undo = applyInboxSkip(shifted, 'https://boards.greenhouse.io/acme/jobs/11', false, { row: out.rows[0].row });
  assert.equal(undo.ok, true);
  assert.equal(undo.changed, 1);
  const lines = undo.text.split('\n');
  assert.equal(lines[4], '- [x] https://boards.greenhouse.io/acme/jobs/11 | Acme | Data Analyst 11 (original)', 'the checked twin stays checked');
  assert.equal(lines[5], '- [ ] https://boards.greenhouse.io/acme/jobs/11 | Acme | Data Analyst 11 (re-posted)', 'the row the skip closed is open again');
  assert.equal(applyInboxSkip(closed, 'https://boards.greenhouse.io/acme/jobs/11', false, { row: '- [x] something else entirely' }).error, 'unmatched');
}));


test('a locked pipeline file fails Skip as busy and appends nothing: no open row is queued behind the lock', async () => {
  // The append and the close are one transaction under one pipeline lock: a
  // file someone else is writing must stop the click before a row is appended,
  // not append an open row and then fail to close it.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-skip-'));
  const platform = path.join(root, 'data/pipeline.md');
  const before = ['# Pipeline — Pending URLs', '', '## Pending', ''].join('\n');
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(platform, before);
  const { acquirePipelineLock } = await import(pathToFileURL(path.join(ROOT, 'pipeline-lock.mjs')).href);
  const held = await acquirePipelineLock(platform);
  try {
    // Contention timing, the way the other lock tests set it: the file stays
    // held, so Skip must give up quickly instead of waiting out its 8s budget.
    const result = call(root, { offers: [offer('12')] }, {
      CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS: '400',
      CAREER_OPS_PIPELINE_LOCK_MAX_WAIT_MS: '800',
    });
    assert.equal(result.status, 0, describeSpawn(result, 'Skip reports the busy pipeline'));
    const out = JSON.parse(result.stdout);
    assert.equal(out.skipped, 0);
    assert.equal(out.code, 'busy');
    assert.equal(out.error, 'Your pipeline file is being updated. Try Skip again in a moment.');
    assert.deepEqual(out.rows, []);
    assert.equal(fs.readFileSync(platform, 'utf8'), before, 'nothing was appended while the lock was held');
  } finally {
    held.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// The read Explore's restore reconciles its sessionStorage Skip markers with
// (closedOffersInPipeline): a posting is closed while the file still holds a
// row for that posting closed — by posting identity, not by the spelling of the
// link, and with a struck-through row counting as closed. These are the cases
// the Inbox list gets wrong, which is why the answer is the core's own.

test('the closed read answers a ticked row, a struck-through row and leaves a reopened one out', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(path.join(root, 'data/pipeline.md'), [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [x] https://boards.greenhouse.io/acme/jobs/5 | Acme | Data Analyst 5',
    '- [ ] ~~https://boards.greenhouse.io/acme/jobs/6 | Acme | Data Analyst 6~~ — posting expired (liveness sweep)',
    '- [ ] https://boards.greenhouse.io/acme/jobs/7 | Acme | Data Analyst 7', '',
    '## Processed', '',
  ].join('\n'));
  const result = call(root, { closed: [offer('5').url, offer('6').url, offer('7').url, offer('8').url] });
  assert.equal(result.status, 0, describeSpawn(result, 'the closed read answers'));
  assert.deepEqual(JSON.parse(result.stdout), {
    closed: [offer('5').url, offer('6').url],
  }, 'ticked and struck through are closed, an open row and a posting with no row are not');
}));

test('the closed read matches a posting by identity, so a link carrying ?gh_src= names the same posting', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(path.join(root, 'data/pipeline.md'), [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [x] https://boards.greenhouse.io/acme/jobs/2?gh_src=abc123 | Acme | Data Analyst 2', '',
    '## Processed', '',
  ].join('\n'));
  // The marker names the offer's own URL; the row holds the tracked spelling.
  // canonicalJobKey folds both to one posting, so the marker stays.
  const result = call(root, { closed: [offer('2').url] });
  assert.equal(result.status, 0, describeSpawn(result, 'the closed read folds the posting identity'));
  assert.deepEqual(JSON.parse(result.stdout), { closed: [offer('2').url] });
}));

test('the closed read resolves a cached-JD row through its frontmatter url', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.mkdirSync(path.join(root, 'jds'));
  fs.writeFileSync(path.join(root, 'jds/acme-7.md'), '---\nurl: https://boards.greenhouse.io/acme/jobs/7\ncompany: Acme\n---\n\nJob text.\n');
  fs.writeFileSync(path.join(root, 'data/pipeline.md'), [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [x] local:jds/acme-7.md | Acme | Data Analyst 7', '',
    '## Processed', '',
  ].join('\n'));
  const result = call(root, { closed: [offer('7').url] });
  assert.equal(result.status, 0, describeSpawn(result, 'the closed read resolves the cached-JD row'));
  assert.deepEqual(JSON.parse(result.stdout), { closed: [offer('7').url] });
}));

test('the closed read follows the Skip scope: an open row outside Pending does not close the posting', () => withRoot((root) => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(path.join(root, 'data/pipeline.md'), [
    '# Pipeline — Pending URLs', '', '## Pending', '',
    '- [x] https://boards.greenhouse.io/acme/jobs/9 | Acme | Data Analyst 9', '',
    '## Processed', '',
    '- [ ] https://boards.greenhouse.io/acme/jobs/9 | Acme | Data Analyst 9', '',
  ].join('\n'));
  const result = call(root, { closed: [offer('9').url] });
  assert.equal(result.status, 0, describeSpawn(result, 'the closed read follows the Skip scope'));
  assert.deepEqual(JSON.parse(result.stdout), { closed: [offer('9').url] },
    'the in-scope row decides while it exists: it is closed, so Skip would leave the posting skipped');
}));

test('the closed read answers nothing for an empty ask and reports an error instead of guessing', () => withRoot((root) => {
  const empty = call(root, { closed: [] });
  assert.equal(empty.status, 0, describeSpawn(empty, 'an empty ask reads nothing'));
  assert.deepEqual(JSON.parse(empty.stdout), { closed: [] });

  // A checkout with no scan.mjs is data-only: no reader, no answer — never a
  // made-up closed set, and never a silent "nothing is closed" garbled as one.
  const dataOnly = call(root, { closed: [offer('5').url] }, { CAREER_OPS_CODE_ROOT: path.join(root, 'nowhere') });
  assert.equal(dataOnly.status, 0, describeSpawn(dataOnly, 'a data-only checkout still answers'));
  const out = JSON.parse(dataOnly.stdout);
  assert.deepEqual(out.closed, []);
  assert.match(out.error, /data-only/);
}));
