// tests/batch-runner-removed-offer.test.mjs — a run does not start an offer that
// was taken out of batch-input.tsv while it waited.
//
// The runner reads the whole queue when it starts. `sync-batch-input.mjs --prune`
// can remove a waiting offer after that, and the next sync then gives its id to a
// new posting. The run evaluated the removed offer and recorded the id as
// completed, so the new posting was never evaluated.
//
// Run:  node --test tests/batch-runner-removed-offer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { ROOT, getBash, ownRootEnv, rmSync, installHeadlessLaunch } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const STATE_HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n';
const url = (name) => `https://jobs.example.com/roles/${name}`;
const queue = (...names) => `id\turl\tsource\tnotes\n${names.map((name, i) => `${i + 1}\t${url(name)}\ttest\t-\n`).join('')}`;
const pipeline = (...names) => `## Pending\n\n${names.map((name) => `- [ ] ${url(name)} | Acme | Engineer\n`).join('')}\n## Processed\n`;

// Each worker logs the offer it got. Offer 1's worker first applies `edit`, so
// the queue changes while the later offers are still waiting. With `editOn:
// 'reserve'`, the second report-number reservation applies it instead, and with
// `editOn: 'blacklist'` the blacklist check of offer b, which matches: offer 2
// has then passed its first check and has no state row yet. `recovery` is a state
// row an earlier run could not write.
function fixture(edit, { offers = ['a', 'b'], state = '', recovery = '', editOn = 'worker' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'batch-removed-offer-'));
  const file = (name) => join(root, name);
  for (const dir of ['batch', 'bin', 'data', 'reports']) mkdirSync(file(dir));
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), file('batch/batch-runner.sh'));
  installHeadlessLaunch(root);
  writeFileSync(file('batch/batch-prompt.md'), 'Test prompt');
  writeFileSync(file('batch/batch-input.tsv'), queue(...offers));
  if (state) writeFileSync(file('batch/batch-state.tsv'), STATE_HEADER + state);
  if (recovery) {
    mkdirSync(file('batch/batch-state-recovery.d'));
    writeFileSync(file('batch/batch-state-recovery.d/rec-test01'), recovery);
  }
  if (editOn === 'blacklist') {
    writeFileSync(file('data/blacklist.md'), '');
    // Without the resolver the runner has no list, and so no blacklist check.
    mkdirSync(file('lib'), { recursive: true });
    writeFileSync(file('lib/blocklist-path.mjs'), `export * from ${JSON.stringify(pathToFileURL(join(ROOT, 'lib/blocklist-path.mjs')).href)};\n`);
    writeFileSync(file('batch/company-scope.mjs'), "export const companyOfNotes = () => '';\n");
    writeFileSync(file('scan.mjs'), [
      "import { spawnSync } from 'node:child_process';",
      'export const loadBlacklist = () => [];',
      'export const findBlacklistEntry = (list, company, url) => {',
      `  if (url !== ${JSON.stringify(url('b'))}) return null;`,
      "  if (spawnSync(process.execPath, ['edit.mjs']).status !== 0) throw new Error('edit failed');",
      "  return { company: 'Acme' };",
      '};',
      '',
    ].join('\n'));
  }
  writeFileSync(file('reserve-report-num.mjs'), [
    "import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "if (process.argv.includes('--release')) {",
    "  appendFileSync('released.log', `${process.argv.at(-1)}\\n`);",
    '} else {',
    "  const n = (existsSync('counter.txt') ? Number(readFileSync('counter.txt', 'utf8')) : 0) + 1;",
    "  writeFileSync('counter.txt', String(n));",
    ...(editOn === 'reserve' ? ["  if (n === 2) await import('./edit.mjs');"] : []),
    "  console.log(String(n).padStart(3, '0'));",
    '}',
    '',
  ].join('\n'));
  for (const name of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) writeFileSync(file(`${name}.mjs`), '');
  writeFileSync(file('edit.mjs'), [
    "import { spawnSync } from 'node:child_process';",
    "import { mkdirSync, rmSync, writeFileSync } from 'node:fs';",
    "const queue = (text) => writeFileSync('batch/batch-input.tsv', text);",
    'const sync = (pending, ...args) => {',
    "  writeFileSync('data/pipeline.md', pending);",
    `  const r = spawnSync(process.execPath, [${JSON.stringify(join(ROOT, 'sync-batch-input.mjs'))}, '--pipeline', 'data/pipeline.md', '--input', 'batch/batch-input.tsv', '--state', 'batch/batch-state.tsv', ...args], { encoding: 'utf8' });`,
    '  if (r.status !== 0) throw new Error(`sync failed: ${r.stdout}${r.stderr}`);',
    '};',
    edit,
    '',
  ].join('\n'));
  writeFileSync(file('bin/curl'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
  // While the file `awk-fails` exists, the next read of the state file fails.
  writeFileSync(file('bin/awk'), [
    '#!/usr/bin/env bash',
    'if [[ -f awk-fails && "$*" == *batch-state.tsv* ]]; then rm awk-fails; exit 2; fi',
    'PATH="${PATH#*:}"',
    'exec awk "$@"',
    '',
  ].join('\n'), { mode: 0o755 });
  writeFileSync(file('bin/claude'), [
    '#!/usr/bin/env bash',
    'all="$*"',
    'id=$(grep -oE "Batch ID: [0-9]+" <<< "$all" | head -1 | grep -oE "[0-9]+")',
    'num=$(grep -oE "Report number: [0-9]+" <<< "$all" | head -1 | grep -oE "[0-9]+")',
    'name=$(grep -oE "jobs\\.example\\.com/roles/[a-z]+" <<< "$all" | head -1)',
    'echo "$id ${name##*/}" >> workers.log',
    'if [[ "$id" == 1 && ! -f edited ]]; then',
    ...(editOn === 'worker' ? ['  node edit.mjs || echo "edit failed" >> workers.log'] : []),
    '  : > edited',
    'fi',
    // In a parallel run, the other worker holds its place until the edit is done.
    'for ((i = 0; i < 200; i++)); do [[ -f edited ]] && break; sleep 0.1; done',
    'echo "# Fictional report" > "reports/$num-acme-2026-01-31.md"',
    'printf \'{"status":"completed","id":"%s","report_num":"%s","company":"Acme","role":"Engineer","score":4.2,"error":null}\\n\' "$id" "$num"',
    '',
  ].join('\n'), { mode: 0o755 });
  return {
    root,
    run(...args) {
      // No time limit for the worker: the runner looks at it once a second, so
      // each stand-in worker would take a full second.
      const r = spawnSync(getBash(), [file('batch/batch-runner.sh'), '--model', 'test-model', '--worker-timeout', '0', '--parallel', '1', ...args], {
        cwd: root, encoding: 'utf8', timeout: 90_000,
        env: ownRootEnv({ PATH: file('bin') + delimiter + process.env.PATH, CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '', CAREER_OPS_BATCH_STATE: '', CAREER_OPS_BLOCKLIST: '', CAREER_OPS_BLACKLIST: '' }),
      });
      assert.ifError(r.error);
      assert.equal(r.status, 0, describeSpawn(r));
      return r.stdout;
    },
    workers: () => (existsSync(file('workers.log')) ? readFileSync(file('workers.log'), 'utf8').trim().split('\n') : []),
    // id -> [link, status]
    state: () => Object.fromEntries(readFileSync(file('batch/batch-state.tsv'), 'utf8').trim().split('\n').slice(1)
      .map((line) => line.split('\t')).map(([id, link, status]) => [id, [link, status]])),
    input: () => readFileSync(file('batch/batch-input.tsv'), 'utf8'),
    released: () => (existsSync(file('released.log')) ? readFileSync(file('released.log'), 'utf8').trim().split('\n') : []),
  };
}

function withFixture(edit, options, check) {
  const f = fixture(edit, options);
  try {
    check(f);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
}

const SKIPPED_B = `SKIP #2: no longer in batch-input.tsv with this id and link (${url('b')})`;

test('a posting that got the id of a pruned offer is evaluated by the next run', () => {
  const edit = `sync(${JSON.stringify(pipeline('a'))}, '--prune');\nsync(${JSON.stringify(pipeline('a', 'c'))});`;
  withFixture(edit, {}, (f) => {
    const out = f.run();
    assert.match(f.input(), new RegExp(`^2\t${url('c')}\t`, 'm'), 'the sync gives id 2 to the new posting');
    assert.deepEqual(f.workers(), ['1 a']);
    assert.ok(out.includes(SKIPPED_B), out);
    assert.deepEqual(f.state(), { 1: [url('a'), 'completed'] });

    f.run();
    assert.deepEqual(f.workers(), ['1 a', '2 c']);
    assert.deepEqual(f.state(), { 1: [url('a'), 'completed'], 2: [url('c'), 'completed'] });
  });
});

for (const [editOn, when] of [['reserve', 'its report number is reserved'], ['blacklist', 'the blacklist check holds it']]) {
  test(`an offer pruned while ${when} does not take the id either`, () => {
    const edit = `sync(${JSON.stringify(pipeline('a'))}, '--prune');\nsync(${JSON.stringify(pipeline('a', 'c'))});`;
    withFixture(edit, { editOn }, (f) => {
      const out = f.run();
      assert.match(f.input(), new RegExp(`^2\t${url('c')}\t`, 'm'), 'the sync gives id 2 to the new posting');
      assert.deepEqual(f.workers(), ['1 a']);
      assert.ok(out.includes(SKIPPED_B), out);
      assert.doesNotMatch(out, /Needs confirmation: http/);
      assert.deepEqual(f.state(), { 1: [url('a'), 'completed'] });
      if (editOn === 'reserve') assert.ok(f.released().includes('002'), 'the reserved report number is given back');

      f.run();
      assert.deepEqual(f.workers(), ['1 a', '2 c']);
      assert.deepEqual(f.state(), { 1: [url('a'), 'completed'], 2: [url('c'), 'completed'] });
    });
  });
}

test('a hold an earlier run could not write is kept when its row is missing from the queue for a moment', () => {
  const recovery = `2\t${url('b')}\tneeds_confirmation\t-\t-\t-\t-\tblacklist\t0\n`;
  withFixture(`queue(${JSON.stringify(queue('a', 'b'))});`, { offers: ['a'], recovery }, (f) => {
    f.run();
    assert.match(f.run(), /^HOLD #2: /m);
    assert.deepEqual(f.workers(), ['1 a']);
    assert.deepEqual(f.state(), { 1: [url('a'), 'completed'], 2: [url('b'), 'needs_confirmation'] });
  });
});

test('a waiting offer whose row is deleted by hand is not evaluated', () => {
  withFixture(`queue(${JSON.stringify(queue('a'))});`, {}, (f) => {
    assert.ok(f.run().includes(SKIPPED_B));
    assert.deepEqual(f.workers(), ['1 a']);
    assert.deepEqual(f.state(), { 1: [url('a'), 'completed'] });
  });
});

test('a parallel run skips a removed offer too', () => {
  withFixture(`queue(${JSON.stringify(queue('a', 'b'))});`, { offers: ['a', 'b', 'c'] }, (f) => {
    const out = f.run('--parallel', '2');
    assert.ok(out.includes(`SKIP #3: no longer in batch-input.tsv with this id and link (${url('c')})`), out);
    assert.deepEqual(f.workers().sort(), ['1 a', '2 b']);
  });
});

// Its id is in batch-state.tsv, so no sync gives it to another posting, and the
// rerun is what sets aside the files the last attempt left.
test('a removed offer that already has a state row still runs', () => {
  const state = `2\t${url('b')}\tprocessing\t-\t-\t-\t-\t-\t0\n`;
  withFixture(`queue(${JSON.stringify(queue('a'))});`, { state }, (f) => {
    assert.doesNotMatch(f.run(), /no longer in/);
    assert.deepEqual(f.workers(), ['1 a', '2 b']);
  });
});

// Git Bash can put its own awk before the stand-in, so not on Windows.
test('a finished offer that left the queue is saved when the state file cannot be read', { skip: process.platform === 'win32' }, () => {
  withFixture(`queue(${JSON.stringify(queue())});\nwriteFileSync('awk-fails', '');`, { offers: ['a'] }, (f) => {
    f.run();
    assert.deepEqual(f.state(), { 1: [url('a'), 'completed'] });
    assert.ok(!existsSync(join(f.root, 'awk-fails')), 'one read of the state file failed');
  });
});

for (const [name, edit] of [
  ['only its id and link, with no newline at the end', `queue(${JSON.stringify(queue('a', 'b').replace(/\ttest\t-\n$/, ''))});`],
  ['only its id and link, with Windows line ends', `queue(${JSON.stringify(queue('a', 'b').replace(/\ttest\t-\n/g, '\r\n'))});`],
  ['an empty file', "queue('');"],
  ['no file', "rmSync('batch/batch-input.tsv');"],
  // A folder opens like a file, and then every read fails.
  ['nothing that can be read', "rmSync('batch/batch-input.tsv');\nmkdirSync('batch/batch-input.tsv');"],
]) {
  test(`a waiting offer still runs when the queue now has ${name}`, () => {
    withFixture(edit, {}, (f) => {
      assert.doesNotMatch(f.run(), /no longer in/);
      assert.deepEqual(f.workers(), ['1 a', '2 b']);
    });
  });
}
