// The pipeline.md writers and readers agree on the Pending and Processed
// headings every modes/*/pipeline.md tells an agent to write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendToPipeline } from '../scan.mjs';
import { parsePending } from '../sync-batch-input.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DONE = 'https://jobs.example.com/done';
const OPEN = 'https://jobs.example.com/open';

function sandbox(t, pipelineText) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-sections-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['data', 'batch', 'reports']) mkdirSync(join(root, dir));
  const pipeline = join(root, 'data', 'pipeline.md');
  writeFileSync(pipeline, pipelineText);
  return { root, pipeline };
}

function reconcile(t, pipelineText) {
  const { root, pipeline } = sandbox(t, pipelineText);
  const state = join(root, 'batch', 'batch-state.tsv');
  writeFileSync(state, `id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n1\t${DONE}\tcompleted\t2026-10-01\t2026-10-01\t7\t4.1\t-\t0\n`);
  writeFileSync(join(root, 'reports', '007-acme-2026-10-01.md'), '**Score:** 4.1/5\n**PDF:** not generated\n');
  const result = spawnSync(process.execPath, [join(ROOT, 'reconcile-pipeline.mjs'), '--pipeline', pipeline, '--state', state], {
    cwd: root,
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root, CAREER_OPS_TRACKER: '' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, describeSpawn(result));
  return readFileSync(pipeline, 'utf8');
}

function section(text, heading) {
  const lines = text.split('\n');
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, `missing ${heading} in:\n${text}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return rest.slice(0, end < 0 ? undefined : end).filter((line) => line.startsWith('- ['));
}

// Sandboxed scan history and an empty policy, so the developer's own
// data/scan-history.tsv and portals.yml never reach these tests.
async function appendNew(pipeline) {
  await appendToPipeline(
    [{ url: 'https://jobs.example.com/new', company: 'Globex', title: 'Data Engineer', location: 'Remote' }],
    { pipelinePath: pipeline, scanHistoryPath: join(dirname(pipeline), 'scan-history.tsv'), historyPolicy: {} },
  );
}

const pipelineIn = (pending, processed) =>
  `# Pipeline\n\n## ${pending}\n\n- [ ] ${DONE} | Acme | Engineer\n- [ ] ${OPEN} | Initech | Analyst\n${processed ? `\n## ${processed}\n\n` : ''}`;

for (const [pending, processed] of [['Pending', 'Processed'], ['Offen', 'Verarbeitet'], ['En attente', 'Traitees'], ['Oczekujące', 'Przetworzone']]) {
  test(`reconcile moves a finished entry from ${pending} to ${processed}`, (t) => {
    const out = reconcile(t, pipelineIn(pending, processed));
    assert.deepEqual(section(out, `## ${pending}`), [`- [ ] ${OPEN} | Initech | Analyst`]);
    assert.equal(section(out, `## ${processed}`).length, 1);
    assert.match(section(out, `## ${processed}`)[0], /\[7\]\(\.\.\/reports\/007-acme-2026-10-01\.md\) \| https:\/\/jobs\.example\.com\/done \|/);
  });
}

test('reconcile names a missing processed section in the pending section language', (t) => {
  const out = reconcile(t, pipelineIn('Pendentes', null));
  assert.equal(section(out, '## Processadas').length, 1);
});

test('scan adds new postings to a German Offen section, not a second Pending section', async (t) => {
  const { pipeline } = sandbox(t, pipelineIn('Offen', 'Verarbeitet'));
  await appendNew(pipeline);
  const out = readFileSync(pipeline, 'utf8');
  assert.doesNotMatch(out, /^## Pending$/m);
  assert.equal(section(out, '## Offen').length, 3);
  assert.match(section(out, '## Offen')[2], /jobs\.example\.com\/new \| Globex \| Data Engineer/);
});

test('scan starts a Pending section before a localized processed section', async (t) => {
  const { pipeline } = sandbox(t, '# Pipeline\n\n## Verwerkt\n\n- [x] #1 | https://jobs.example.com/old | Acme | Engineer | 3.0/5 | PDF ❌\n');
  await appendNew(pipeline);
  const out = readFileSync(pipeline, 'utf8');
  assert.ok(out.indexOf('## Pending') < out.indexOf('## Verwerkt'), out);
  assert.equal(section(out, '## Verwerkt').length, 1);
});

test('scan appends to Pending when a tab separates the next heading from its ##', async (t) => {
  const { pipeline } = sandbox(t, `## Pending\n\n- [ ] ${OPEN} | Acme | One\n\n##\tProcessed\n\n- [x] ${DONE} | Initech | Two\n`);
  await appendNew(pipeline);
  const out = readFileSync(pipeline, 'utf8');
  const added = out.indexOf('jobs.example.com/new');
  assert.ok(added >= 0 && added < out.indexOf('##\tProcessed'), out);
});

function runTool(script, root, args, env = {}) {
  return spawnSync(process.execPath, [join(ROOT, script), ...args], {
    cwd: root,
    // A blank aggregator override falls back to the shipped domain list, not the developer's.
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root, CAREER_OPS_TRACKER: '', CAREER_OPS_PIPELINE: '', CAREER_OPS_AGGREGATOR_DOMAINS: '', ...env },
    encoding: 'utf8',
  });
}

test('reconcile is a no-op in a data root with no data/ directory', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-sections-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = join(root, 'batch-state.tsv');
  writeFileSync(state, 'id\turl\tstatus\n');
  const result = runTool('reconcile-pipeline.mjs', root, ['--state', state]);
  assert.equal(result.status, 0, describeSpawn(result));
  assert.match(result.stdout, /No pipeline\.md found/);
});

test('reconcile and sync-batch-input read a CAREER_OPS_PIPELINE lane outside the data root', (t) => {
  const { root } = sandbox(t, '');
  const lane = mkdtempSync(join(tmpdir(), 'career-ops-lane-'));
  t.after(() => rmSync(lane, { recursive: true, force: true }));
  const pipeline = join(lane, 'pipeline.md');
  writeFileSync(pipeline, pipelineIn('Pending', 'Processed'));
  const state = join(root, 'batch', 'batch-state.tsv');
  writeFileSync(state, `id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n1\t${DONE}\tcompleted\t2026-10-01\t2026-10-01\t7\t4.1\t-\t0\n`);
  writeFileSync(join(root, 'reports', '007-acme-2026-10-01.md'), '**Score:** 4.1/5\n**PDF:** not generated\n');
  const reconciled = runTool('reconcile-pipeline.mjs', root, ['--state', state, '--dry-run'], { CAREER_OPS_PIPELINE: pipeline });
  assert.equal(reconciled.status, 0, describeSpawn(reconciled));
  assert.match(reconciled.stdout, /1 processed entry moved[\s\S]*#7 Acme — Engineer/, 'the dry run reports the lane row it would move');
  const synced = runTool('sync-batch-input.mjs', root, ['--dry-run', '--input', join(root, 'batch', 'batch-input.tsv'), '--state', state], { CAREER_OPS_PIPELINE: pipeline });
  assert.equal(synced.status, 0, describeSpawn(synced));
  assert.match(synced.stdout, /jobs\.example\.com\/open/);
});

test('reconcile writes through a symlinked CAREER_OPS_PIPELINE to its target', { skip: process.platform === 'win32' && 'file symlinks need a privilege on Windows' }, (t) => {
  const { root } = sandbox(t, '');
  const lane = mkdtempSync(join(tmpdir(), 'career-ops-lane-'));
  t.after(() => rmSync(lane, { recursive: true, force: true }));
  const target = join(lane, 'pipeline.md');
  writeFileSync(target, pipelineIn('Pending', 'Processed'));
  chmodSync(target, 0o600);
  const link = join(root, 'lane-link.md');
  symlinkSync(target, link);
  const state = join(root, 'batch', 'batch-state.tsv');
  writeFileSync(state, `id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n1\t${DONE}\tcompleted\t2026-10-01\t2026-10-01\t7\t4.1\t-\t0\n`);
  writeFileSync(join(root, 'reports', '007-acme-2026-10-01.md'), '**Score:** 4.1/5\n**PDF:** not generated\n');
  const result = runTool('reconcile-pipeline.mjs', root, ['--state', state], { CAREER_OPS_PIPELINE: link });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
  assert.equal(statSync(target).mode & 0o777, 0o600, 'the target keeps its mode');
  const out = readFileSync(target, 'utf8');
  assert.deepEqual(section(out, '## Pending'), [`- [ ] ${OPEN} | Initech | Analyst`]);
  const report = section(out, '## Processed')[0].match(/\]\(([^)]+)\)/)[1];
  assert.ok(existsSync(join(realpathSync(lane), report)), `the report link opens from the target's directory: ${report}`);
});

test('reconcile does not copy a local-ref row that Processed already holds', (t) => {
  const ref = 'local:jds/2026-10-01_acme_engineer_1a2b3c4d5e6f7a8b.md';
  const text = `# Pipeline\n\n## Pending\n\n- [ ] ${ref} | Acme | Engineer\n\n## Processed\n\n- [x] ${ref} | Acme | Engineer\n`;
  const { root, pipeline } = sandbox(t, text);
  const state = join(root, 'batch', 'batch-state.tsv');
  writeFileSync(state, `id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n1\t${ref}\tcompleted\t2026-10-01\t2026-10-01\t7\t4.1\t-\t0\n`);
  writeFileSync(join(root, 'reports', '007-acme-2026-10-01.md'), '**Score:** 4.1/5\n**PDF:** not generated\n');
  const result = runTool('reconcile-pipeline.mjs', root, ['--pipeline', pipeline, '--state', state]);
  assert.equal(result.status, 0, describeSpawn(result));
  const out = readFileSync(pipeline, 'utf8');
  assert.equal(section(out, '## Processed').length, 1);
  assert.deepEqual(section(out, '## Pending'), []);
});

test('sync-batch-input reads a Dutch pending section', () => {
  assert.deepEqual(parsePending(pipelineIn('In afwachting', 'Verwerkt')).map((e) => e.url), [DONE, OPEN]);
});
