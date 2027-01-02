// tests/merge-tracker-failed-offer-row.test.mjs — a row that links no report
// does not reach the tracker when its batch offer failed.
//
// A batch worker that stops on one of the user's hard rules writes a SKIP row
// and no report. merge-tracker refused a failed offer's row by the report
// number in its link, so this one got past: the runner recorded the offer as
// failed and the merge at the end of the same run added it as SKIP.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { NODE, ROOT, fail, getBash, installHeadlessLaunch, pass, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

console.log('\nmerge-tracker — the row of a failed batch offer is refused without a report link');

const TRACKER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|-----|',
  '',
].join('\n');
const STATE_HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
const state = (id, status, num) => `${id}\thttps://jobs.example.test/${id}\t${status}\t-\t-\t${num}\t-\t-\t1`;
const skipRow = (id, num) => 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl\n'
  + `${num}\t2026-12-01\tCompany${id}\tDesigner\tSKIP\tN/A\t❌\t-\tDealbreaker: "rule" vs "line"\thttps://jobs.example.test/${id}\n`;

// The runner and the merge read these from the environment of whoever starts them.
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('CAREER_OPS_')) delete env[key];

function workspace(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'cops-failed-offer-row-'));
  try {
    const adds = join(dir, 'batch/tracker-additions');
    for (const d of [adds, join(dir, 'data'), join(dir, 'reports'), join(dir, 'bin')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(dir, 'data/applications.md'), TRACKER);
    const list = (d) => (existsSync(join(dir, d)) ? readdirSync(join(dir, d)).filter((f) => f.endsWith('.tsv')).sort() : []);
    fn({
      dir,
      adds,
      list,
      tracked: () => [...readFileSync(join(dir, 'data/applications.md'), 'utf8').matchAll(/\| (Company\d+) \|/g)].map((m) => m[1]).sort(),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const check = (name, fn) => { try { workspace(fn); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

/** Run the real merge over `files` with these batch-state rows. */
function merge({ dir, adds }, files, rows) {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(adds, name), text);
  writeFileSync(join(dir, 'batch/batch-state.tsv'), [STATE_HEADER, ...rows, ''].join('\n'));
  const r = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs')], {
    encoding: 'utf8', timeout: 30000,
    env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_BATCH_STATE: join(dir, 'batch/batch-state.tsv') },
  });
  assert.equal(r.status, 0, describeSpawn(r));
  return `${r.stdout}${r.stderr}`;
}

check('a failed offer\'s row is refused, named and kept; a finished offer\'s row merges', (ws) => {
  const out = merge(ws, { '1.tsv': skipRow(1, 1), '2.tsv': skipRow(2, 2) }, [state(1, 'failed', '001'), state(2, 'skipped', '002')]);
  assert.deepEqual(ws.tracked(), ['Company2'], out);
  assert.match(out, /Skipping 1\.tsv: offer #1 is marked "failed" in batch-state\.tsv/);
  assert.deepEqual(ws.list('batch/tracker-additions'), ['1.tsv'], 'the refused row stays where it was');
});

check('only the failed offer\'s own file is refused', (ws) => {
  // Offer 1 has a finished row as well, so its result is real. A row saved by
  // hand is named {num}-{slug}.tsv, and its number is not an offer id.
  const files = { '1.tsv': skipRow(1, 1), '5-company6.tsv': skipRow(6, 5) };
  const out = merge(ws, files, [state(1, 'failed', '001'), state(1, 'skipped', '001'), state(5, 'failed', '009')]);
  assert.deepEqual(ws.tracked(), ['Company1', 'Company6'], out);
});

check('the real batch runner: three ways to fail after writing a SKIP row leave the tracker alone', ({ dir, list, tracked }) => {
  writeFileSync(join(dir, 'batch/batch-runner.sh'), readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n'));
  installHeadlessLaunch(dir);
  writeFileSync(join(dir, 'batch/batch-prompt.md'), 'Fixture prompt\n');
  writeFileSync(join(dir, 'batch/batch-input.tsv'), `id\turl\tsource\tnotes\n${[1, 2, 3, 4].map((id) => `${id}\thttps://jobs.example.test/${id}\ttest\tfixture\n`).join('')}`);
  writeFileSync(join(dir, 'reserve-report-num.mjs'), [
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "if (!process.argv.includes('--release')) {",
    "  const n = (existsSync('counter') ? Number(readFileSync('counter', 'utf8')) : 0) + 1;",
    "  writeFileSync('counter', String(n));",
    "  console.log(String(n).padStart(3, '0'));",
    '}', '',
  ].join('\n'));
  for (const script of ['reconcile-pipeline', 'verify-pipeline']) writeFileSync(join(dir, `${script}.mjs`), '');
  // The runner starts the merge beside itself; hand that over to the real one.
  writeFileSync(join(dir, 'merge-tracker.mjs'), [
    "import { spawnSync } from 'node:child_process';",
    `const r = spawnSync(process.execPath, [${JSON.stringify(join(ROOT, 'merge-tracker.mjs'))}], { stdio: 'inherit', env: { ...process.env, CAREER_OPS_ROOT: process.env.FIXTURE_DIR } });`,
    'process.exitCode = r.status ?? 1;', '',
  ].join('\n'));
  // Every worker writes the same kind of row; only offer 4 hands it over as
  // a finished skip, and in the second run offer 1 does too.
  writeFileSync(join(dir, 'bin/worker.mjs'), [
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "const id = Number(/Batch ID: (\\d+)/.exec(process.argv.at(-1))[1]);",
    "const num = Number(readFileSync('counter', 'utf8'));",
    'const url = `https://jobs.example.test/${id}`;',
    `writeFileSync(\`batch/tracker-additions/\${id}.tsv\`, (${skipRow.toString()})(id, num));`,
    "const fence = '`'.repeat(3);",
    "const hand = (o) => console.log(`${fence}json\\n${JSON.stringify(o)}\\n${fence}`);",
    "if (id === 4 || existsSync('second-run')) hand({ status: 'skipped', reason: 'dealbreaker', id: String(id), url, rule: 'rule' });",
    "else if (id === 1) { console.log('connection lost'); process.exitCode = 1; }",
    "else if (id === 3) hand({ status: 'failed', error: 'could not finish' });",
    '',
  ].join('\n'));
  writeFileSync(join(dir, 'bin/claude'), '#!/usr/bin/env bash\nexec node "$FIXTURE_DIR/bin/worker.mjs" "$@"\n');
  writeFileSync(join(dir, 'bin/curl'), '#!/usr/bin/env bash\nexit 1\n');
  for (const f of ['bin/claude', 'bin/curl', 'batch/batch-runner.sh']) chmodSync(join(dir, f), 0o755);
  const run = (...args) => {
    const r = spawnSync(getBash(), ['batch/batch-runner.sh', '--parallel', '1', '--model', 'fixture', ...args], {
      cwd: dir, encoding: 'utf8', timeout: 90000,
      env: { ...env, PATH: `${join(dir, 'bin')}${delimiter}${process.env.PATH}`, FIXTURE_DIR: dir },
    });
    assert.equal(r.status, 0, describeSpawn(r));
    return `${r.stdout}${r.stderr}`;
  };
  const statuses = () => readFileSync(join(dir, 'batch/batch-state.tsv'), 'utf8').trim().split('\n').slice(1).map((l) => l.split('\t')[2]);

  const first = run();
  assert.deepEqual(statuses(), ['failed', 'failed', 'failed', 'skipped'], first);
  assert.deepEqual(tracked(), ['Company4'], first);
  assert.deepEqual(list('batch/tracker-additions'), ['1.tsv', '2.tsv', '3.tsv']);

  // Offer 1 runs again: its old row moves aside and the new one is merged.
  writeFileSync(join(dir, 'second-run'), '');
  const second = run('--limit', '1');
  assert.deepEqual(statuses(), ['skipped', 'failed', 'failed', 'skipped'], second);
  assert.deepEqual(tracked(), ['Company1', 'Company4'], second);
  assert.deepEqual(list('batch/logs/quarantine'), ['1-rerun-001-1.tsv']);
});
