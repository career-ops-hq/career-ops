// sync-batch-input.mjs queues new URL(raw).href, which lowercases the host and
// adds a bare origin's trailing slash, and batch-state.tsv records that spelling.
// reconcile-pipeline.mjs compared it to pipeline.md as a raw string, so an offer
// the batch had finished stayed in Pending for good, at exit 0, and was queued
// for evaluation again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OVERRIDES = ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_PORTALS', 'CAREER_OPS_PROFILE', 'CAREER_OPS_FOLLOWUPS', 'CAREER_OPS_REPORTS', 'CAREER_OPS_CV', 'CAREER_OPS_JDS', 'CAREER_OPS_ADDITIONS'];

const REPORT = '# Evaluation: Acme -- Engineer\n\n**Score:** 4.2/5\n**URL:** https://example.com/\n';

function reconcile(pipelineUrl, stateUrl, processedRows = '') {
  const root = mkdtempSync(join(tmpdir(), 'reconcile-url-spelling-'));
  try {
    for (const dir of ['batch', 'reports', 'data']) mkdirSync(join(root, dir));
    const pipeline = join(root, 'data', 'pipeline.md');
    const pendingRows = [pipelineUrl].flat().map(url => `- [ ] ${url} | Acme | Engineer`).join('\n');
    writeFileSync(pipeline, `# Pipeline\n\n## Pending\n\n${pendingRows}\n\n## Processed\n${processedRows}`);
    const state = join(root, 'batch', 'batch-state.tsv');
    writeFileSync(state, [
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
      `1\t${stateUrl}\tcompleted\t2026-10-01\t2026-10-01\t042\t4.2\t-\t0`,
      '',
    ].join('\n'));
    writeFileSync(join(root, 'reports', '042-acme-2026-10-01.md'), REPORT);
    const env = { ...process.env, CAREER_OPS_ROOT: root };
    for (const key of OVERRIDES) env[key] = '';
    const result = spawnSync(process.execPath, [join(ROOT, 'reconcile-pipeline.mjs'), '--pipeline', pipeline, '--state', state], { cwd: root, encoding: 'utf8', timeout: 30000, env });
    assert.equal(result.status, 0, describeSpawn(result));
    return readFileSync(pipeline, 'utf8');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const isMoved = (text) => {
  const [pending, processed] = text.split('## Processed');
  return !pending.includes('- [ ]') && processed.includes('- [x]');
};

test('control: the same spelling moves to Processed', () => {
  assert.ok(isMoved(reconcile('https://jobs.example.com/acme/1', 'https://jobs.example.com/acme/1')));
});

test('a mixed-case host still matches the href the batch recorded', () => {
  const url = 'https://Jobs.Example.com/acme/1';
  assert.ok(isMoved(reconcile(url, new URL(url).href)));
});

test('a bare origin still matches the trailing slash the batch added', () => {
  const url = 'https://careers.example.com';
  assert.ok(isMoved(reconcile(url, new URL(url).href)));
});

test('a different posting stays Pending', () => {
  assert.equal(isMoved(reconcile('https://jobs.example.com/acme/2', 'https://jobs.example.com/acme/1')), false);
});

for (const reverse of [false, true]) {
  test(`distinct hash postings retain their own completion, reverse=${reverse}`, () => {
    const done = 'https://Careers.Acme.test/#/position/101';
    const pending = 'https://careers.acme.test/#/position/202';
    const urls = reverse ? [pending, done] : [done, pending];
    const text = reconcile(urls, new URL(done).href);
    const [remaining, processed] = text.split('## Processed');
    assert.deepEqual(remaining.split('\n').filter(line => line.startsWith('- [ ]')), [
      `- [ ] ${pending} | Acme | Engineer`,
    ]);
    const moved = processed.split('\n').filter(line => line.startsWith('- [x]'));
    assert.equal(moved.length, 1);
    assert.ok(moved[0].includes(`| ${done} |`), moved[0]);
    assert.ok(moved[0].includes('[42](../reports/042-acme-2026-10-01.md)'), moved[0]);
    assert.ok(!processed.includes(pending), processed);
  });
}

for (const reverse of [false, true]) {
  test(`postings named in the query of a #/jobs/ route retain their own completion, reverse=${reverse}`, () => {
    const done = 'https://careers.acme.test/#/jobs/detail?id=101';
    const pending = 'https://careers.acme.test/#/jobs/detail?id=202';
    const [remaining, processed] = reconcile(reverse ? [pending, done] : [done, pending], done).split('## Processed');
    assert.deepEqual(remaining.split('\n').filter(line => line.startsWith('- [ ]')), [
      `- [ ] ${pending} | Acme | Engineer`,
    ]);
    assert.ok(processed.includes(`| ${done} |`), processed);
    assert.ok(!processed.includes(pending), processed);
  });
}

test('another spelling of a posting named in the query of a #/jobs/ route still matches', () => {
  const done = 'https://careers.acme.test/#/jobs/detail?id=101&team=a&lang=en';
  for (const same of ['#/jobs/detail?id=101&team=a&lang=en&utm_source=x', '#!/job/%64etail/?team=a&Lang=en&id=101', '?lang=en#/jobs/detail?id=101&team=a']) {
    assert.ok(isMoved(reconcile(`https://careers.acme.test/${same}`, done)), same);
  }
  assert.equal(isMoved(reconcile(done.replace('lang=en', 'lang=de'), done)), false);
});

test('a view query after a #/jobs/{id} route still matches the bare posting', () => {
  assert.ok(isMoved(reconcile('https://careers.acme.test/#/jobs/123?tab=a', 'https://careers.acme.test/#/jobs/123')));
});

test('an existing processed hash posting does not suppress a different completed posting', () => {
  const old = 'https://careers.acme.test/#/position/101';
  const done = 'https://careers.acme.test/#/position/202';
  const text = reconcile(done, done, `\n- [x] SKIP | ${old} | Acme | Engineer | N/A | PDF ❌\n`);
  const [remaining, processed] = text.split('## Processed');
  assert.ok(!remaining.includes('- [ ]'), remaining);
  assert.equal(processed.split('\n').filter(line => line.startsWith('- [x]')).length, 2);
  assert.ok(processed.includes(`| ${done} |`), processed);
  assert.ok(processed.includes(`| ${old} |`), processed);
});

test('tracking aliases of an unknown hash route consume the same completion', () => {
  const done = 'https://careers.acme.test/?utm_source=batch#/position/101';
  const same = 'https://careers.acme.test/?utm_source=inbox#/position/101';
  const other = 'https://careers.acme.test/?utm_source=inbox#/position/202';
  const [pending, processed] = reconcile([same, other], done).split('## Processed');
  assert.deepEqual(pending.split('\n').filter(line => line.startsWith('- [ ]')), [
    `- [ ] ${other} | Acme | Engineer`,
  ]);
  assert.ok(processed.includes(`| ${same} |`), processed);
  assert.ok(!processed.includes(other), processed);
});

test('tracking aliases do not add a second Processed hash posting', () => {
  const old = 'https://careers.acme.test/?utm_source=old#/position/101';
  const done = 'https://careers.acme.test/?utm_source=new#/position/101';
  const oldRow = `- [x] SKIP | ${old} | Acme | Engineer | N/A | PDF ❌`;
  const [pending, processed] = reconcile(done, done, `\n${oldRow}\n`).split('## Processed');
  assert.ok(!pending.includes('- [ ]'), pending);
  assert.deepEqual(processed.split('\n').filter(line => line.startsWith('- [x]')), [oldRow]);
});

test('unknown fragment queries and functional outer queries remain distinct', () => {
  for (const [pending, done] of [
    ['https://careers.acme.test/#/position/101?utm_source=a', 'https://careers.acme.test/#/position/101?utm_source=b'],
    ['https://careers.acme.test/?tenant=a#/position/101', 'https://careers.acme.test/?tenant=b#/position/101'],
  ]) assert.equal(isMoved(reconcile(pending, done)), false);
});

test('local JD references match only as written', () => {
  assert.ok(isMoved(reconcile('local:jds/acme-101.md', 'local:jds/acme-101.md')));
  assert.equal(isMoved(reconcile('local:jds/acme-202.md', 'local:jds/acme-101.md')), false);
});

test('a URL scan.mjs stored with escapes matches the URL the batch recorded, and is moved as stored', () => {
  for (const [stored, url] of [
    [String.raw`https://jobs.example.com/acme/\[eng\]/5`, 'https://jobs.example.com/acme/[eng]/5'],
    [String.raw`https://jobs.example.com/acme?team\[\]=eng&id=5`, 'https://jobs.example.com/acme?team[]=eng&id=5'],
  ]) {
    // The second one is what an older sync-batch-input.mjs queued.
    for (const recorded of [url, stored]) {
      const text = reconcile(stored, new URL(recorded).href);
      assert.ok(isMoved(text), recorded);
      assert.ok(text.includes(`| ${stored} |`), text);
    }
  }
});

test('finishing one opening on a numbered page leaves the other openings on it Pending', () => {
  const page = 'https://careers.acme.test/2026/openings';
  assert.equal(isMoved(reconcile(`${page}#frontend`, `${page}#backend`)), false);
});
