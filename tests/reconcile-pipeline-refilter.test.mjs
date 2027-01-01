// reconcile-pipeline.mjs --refilter (#9103): replay the current portals.yml
// filters and data/blacklist.md over the Pending rows of pipeline.md.
//
// A tightened filter used to leave rows it now rejects in Pending, where they
// could still reach scoring. Every fixture lives in a temp data root; the
// batch state file points at a path that does not exist, so only the refilter
// decides what moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'reconcile-pipeline.mjs');

const ROWS = {
  keep: '- [ ] https://jobs.example.test/1 | Example Company | Senior Engineer | Remote',
  blacklisted: '- [ ] https://jobs.example.test/2 | Blocked Example | Senior Engineer | Remote',
  title: '- [ ] https://jobs.example.test/3 | Example Company | Sales Manager | Remote',
  block: '- [ ] https://jobs.example.test/4 | Example Company | Senior Engineer | Sao Paulo, Brazil',
  alwaysAllow: '- [ ] https://jobs.example.test/5 | Example Company | Senior Engineer | Lisbon, Portugal; Brazil',
  blockHard: '- [ ] https://jobs.example.test/6 | Example Company | Senior Engineer | Porto Alegre, Brazil',
  entryFilter: '- [ ] https://jobs.example.test/7 | Example Labs | Product Designer | Remote',
  noLocation: '- [ ] https://jobs.example.test/8 | Example Company | Staff Engineer',
};

const PIPELINE = `# Pipeline\n\n## Pending\n\n${Object.values(ROWS).join('\n')}\n\n## Processed\n\n`;

const PORTALS = `title_filter:
  positive: ["Engineer"]
location_filter:
  always_allow: ["Lisbon", "Porto"]
  block: ["Brazil"]
  block_hard: ["Porto Alegre"]
tracked_companies:
  - name: Example Labs
    careers_url: https://careers.example.test/labs
    title_filter:
      positive: ["Designer"]
`;

const BLACKLIST = `| Company | Since | Scope | Reason |
|---|---|---|---|
| Blocked Example | 2026-01-01 | company | not a fit |
`;

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-refilter-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  const pipeline = join(root, 'data', 'pipeline.md');
  writeFileSync(pipeline, PIPELINE);
  writeFileSync(join(root, 'portals.yml'), PORTALS);
  writeFileSync(join(root, 'data', 'blacklist.md'), BLACKLIST);
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  for (const key of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_PORTALS', 'CAREER_OPS_PIPELINE']) delete env[key];
  const run = (...args) => {
    const r = spawnSync(process.execPath,
      [SCRIPT, '--pipeline', pipeline, '--state', join(root, 'data', 'no-batch-state.tsv'), ...args],
      { cwd: root, env, encoding: 'utf-8', timeout: 30_000 });
    assert.equal(r.error, undefined, r.error?.message);
    return r;
  };
  return { root, pipeline, env, run };
}

test('--refilter --dry-run lists the rejected rows and writes nothing', (t) => {
  const f = fixture(t);
  const r = f.run('--refilter', '--dry-run');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /4 pending entries removed/);
  assert.match(r.stdout, /Blocked Example — Senior Engineer \(blacklist: not a fit\)/);
  assert.match(r.stdout, /Sales Manager \(title_filter\)/);
  assert.match(r.stdout, /\(dry-run — no changes written\)/);
  assert.equal(readFileSync(f.pipeline, 'utf-8'), PIPELINE);
  assert.equal(existsSync(`${f.pipeline}.pre-reconcile.bak`), false);
});

test('--refilter drops what the current rules reject, and a second run is a no-op', (t) => {
  const f = fixture(t);
  const r = f.run('--refilter');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const written = readFileSync(f.pipeline, 'utf-8');
  for (const name of ['blacklisted', 'title', 'block', 'blockHard']) {
    assert.ok(!written.includes(ROWS[name]), `${name} row should leave Pending`);
  }
  // always_allow beats block; an entry's own title_filter replaces the global
  // one; a row without a location cell has nothing to judge.
  for (const name of ['keep', 'alwaysAllow', 'entryFilter', 'noLocation']) {
    assert.ok(written.includes(ROWS[name]), `${name} row should stay in Pending`);
  }
  assert.equal(readFileSync(`${f.pipeline}.pre-reconcile.bak`, 'utf-8'), PIPELINE);

  const again = f.run('--refilter');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /already in sync/);
  assert.equal(readFileSync(f.pipeline, 'utf-8'), written);
});

test('without block_hard, always_allow "Porto" keeps a Porto Alegre row that block would drop', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'portals.yml'), PORTALS.replace('  block_hard: ["Porto Alegre"]\n', ''));
  const r = f.run('--refilter');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const written = readFileSync(f.pipeline, 'utf-8');
  assert.ok(written.includes(ROWS.blockHard), 'always_allow beats block');
  assert.ok(!written.includes(ROWS.block), 'block still drops a row always_allow does not name');
});

test('without --refilter, rows the filters reject stay in Pending', (t) => {
  const f = fixture(t);
  const r = f.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(f.pipeline, 'utf-8'), PIPELINE);
});

test('--refilter without portals.yml fails and changes nothing', (t) => {
  const f = fixture(t);
  rmSync(join(f.root, 'portals.yml'));
  const r = f.run('--refilter');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /needs portals\.yml/);
  assert.equal(readFileSync(f.pipeline, 'utf-8'), PIPELINE);
});

test('a title the scanner stored with Markdown escapes is matched unescaped', (t) => {
  const f = fixture(t);
  const row = '- [ ] https://jobs.example.test/9 | Example Company | Platform \\[Backend\\] | Remote';
  writeFileSync(f.pipeline, `# Pipeline\n\n## Pending\n\n${row}\n\n## Processed\n\n`);
  writeFileSync(join(f.root, 'portals.yml'), 'title_filter:\n  positive: ["Platform [Backend]"]\n');
  const r = f.run('--refilter');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(readFileSync(f.pipeline, 'utf-8').includes(row), r.stdout);
});

test('a title whose `|` the scanner stored as `/` is not dropped', (t) => {
  const f = fixture(t);
  const row = '- [ ] https://jobs.example.test/10 | Example Company | Platform / Backend | Remote';
  writeFileSync(f.pipeline, `# Pipeline\n\n## Pending\n\n${row}\n\n## Processed\n\n`);
  writeFileSync(join(f.root, 'portals.yml'), 'title_filter:\n  positive: ["Platform | Backend"]\n');
  const r = f.run('--refilter');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(readFileSync(f.pipeline, 'utf-8').includes(row), r.stdout);
});

test('entries that share a name keep a row any one of them accepts', (t) => {
  const f = fixture(t);
  const row = '- [ ] https://jobs.example.test/11 | Example Labs | Product Designer | Remote';
  const reject = '- [ ] https://jobs.example.test/12 | Example Labs | Sales Manager | Remote';
  writeFileSync(f.pipeline, `# Pipeline\n\n## Pending\n\n${row}\n${reject}\n\n## Processed\n\n`);
  writeFileSync(join(f.root, 'portals.yml'), `tracked_companies:
  - name: Example Labs
    careers_url: https://careers.example.test/labs-a
    title_filter:
      positive: ["Engineer"]
  - name: Example Labs
    careers_url: https://careers.example.test/labs-b
    title_filter:
      positive: ["Designer"]
`);
  const r = f.run('--refilter');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const written = readFileSync(f.pipeline, 'utf-8');
  assert.ok(written.includes(row), r.stdout);
  assert.ok(!written.includes(reject), r.stdout);
});

test('a job_boards entry with its own title_filter keeps the rows it accepts', (t) => {
  const f = fixture(t);
  const row = '- [ ] https://jobs.example.test/13 | Example Board Employer | Product Designer | Remote';
  const reject = '- [ ] https://jobs.example.test/14 | Example Board Employer | Sales Manager | Remote';
  writeFileSync(f.pipeline, `# Pipeline\n\n## Pending\n\n${row}\n${reject}\n\n## Processed\n\n`);
  writeFileSync(join(f.root, 'portals.yml'), `title_filter:
  positive: ["Engineer"]
job_boards:
  - name: Example Board
    careers_url: https://board.example.test/jobs
    title_filter:
      positive: ["Designer"]
`);
  const r = f.run('--refilter');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const written = readFileSync(f.pipeline, 'utf-8');
  assert.ok(written.includes(row), r.stdout);
  assert.ok(!written.includes(reject), r.stdout);
});

test('a batch-completed row whose report is missing is still refiltered', (t) => {
  const f = fixture(t);
  const state = join(f.root, 'data', 'batch-state.tsv');
  writeFileSync(state, 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
    + '1\thttps://jobs.example.test/3\tcompleted\t-\t-\t77\t3.1\t-\t0\n');
  // The `=` form wins over the fixture's own space-separated --state.
  const r = f.run(`--state=${state}`, '--refilter');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!readFileSync(f.pipeline, 'utf-8').includes(ROWS.title), r.stdout);
  assert.match(r.stdout, /Sales Manager \(title_filter\)/);
});

// Writes one Pending section and portals.yml, runs a live --refilter, and
// returns the written pipeline.md with the run's output.
function refilterRows(t, rows, portals) {
  const f = fixture(t);
  writeFileSync(f.pipeline, `# Pipeline\n\n## Pending\n\n${rows.join('\n')}\n\n## Processed\n\n`);
  writeFileSync(join(f.root, 'portals.yml'), portals);
  const r = f.run('--refilter');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { ...f, r, written: readFileSync(f.pipeline, 'utf-8') };
}

test('a title whose `/` and `|` the scanner both stored as `/` is not dropped', (t) => {
  const row = '- [ ] https://jobs.example.test/15 | Example Company | Platform / Backend / Hybrid | Remote';
  const reject = '- [ ] https://jobs.example.test/16 | Example Company | Sales / Ops | Remote';
  const { r, written } = refilterRows(t, [row, reject], 'title_filter:\n  positive: ["Platform / Backend | Hybrid"]\n');
  assert.ok(written.includes(row), r.stdout);
  assert.ok(!written.includes(reject), r.stdout);
});

test('a location whose `|` the scanner stored as `/` is not dropped', (t) => {
  const row = '- [ ] https://jobs.example.test/17 | Example Company | Senior Engineer | Berlin / Munich';
  const reject = '- [ ] https://jobs.example.test/18 | Example Company | Senior Engineer | Paris / Lyon';
  const { r, written } = refilterRows(t, [row, reject], 'location_filter:\n  allow: ["Berlin | Munich"]\n');
  assert.ok(written.includes(row), r.stdout);
  assert.ok(!written.includes(reject), r.stdout);
});

test('a tracked company row is kept when a job_boards entry accepts its title', (t) => {
  const row = '- [ ] https://jobs.example.test/19 | Example Labs | Product Designer | Remote';
  const reject = '- [ ] https://jobs.example.test/20 | Example Labs | Sales Manager | Remote';
  const { r, written } = refilterRows(t, [row, reject], `tracked_companies:
  - name: Example Labs
    careers_url: https://careers.example.test/labs
    title_filter:
      positive: ["Engineer"]
job_boards:
  - name: Example Board
    careers_url: https://board.example.test/jobs
    title_filter:
      positive: ["Designer"]
`);
  assert.ok(written.includes(row), r.stdout);
  assert.ok(!written.includes(reject), r.stdout);
});

test('a row a local parser may have named is judged by that entry too', (t) => {
  const row = '- [ ] https://jobs.example.test/21 | Example Employer | Product Designer | Remote';
  const reject = '- [ ] https://jobs.example.test/22 | Example Employer | Sales Manager | Remote';
  const { r, written } = refilterRows(t, [row, reject], `title_filter:
  positive: ["Engineer"]
tracked_companies:
  - name: Example Feed
    careers_url: https://feed.example.test/jobs
    parser:
      command: node local/feed-parser.mjs
    title_filter:
      positive: ["Designer"]
`);
  assert.ok(written.includes(row), r.stdout);
  assert.ok(!written.includes(reject), r.stdout);
});

test('a live --refilter logs each removed row to data/discard.log', (t) => {
  const f = fixture(t);
  const log = join(f.root, 'data', 'discard.log');
  assert.equal(f.run('--refilter', '--dry-run').status, 0);
  assert.equal(existsSync(log), false, 'a dry run logs nothing');

  const r = f.run('--refilter');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const rows = readFileSync(log, 'utf-8').trimEnd().split('\n').map(line => line.split('\t'));
  // modes/pipeline.md: `{ISO8601 timestamp}\t{url}\t{reason}`.
  assert.deepEqual(rows.map(([, url, reason]) => [url, reason]), [
    ['https://jobs.example.test/2', 'refilter: blacklist: not a fit'],
    ['https://jobs.example.test/3', 'refilter: title_filter'],
    ['https://jobs.example.test/4', 'refilter: location_filter'],
    ['https://jobs.example.test/6', 'refilter: location_filter'],
  ]);
  for (const [at, ...rest] of rows) {
    assert.equal(rest.length, 2);
    assert.ok(!Number.isNaN(Date.parse(at)) && at === new Date(at).toISOString(), at);
  }

  const before = readFileSync(log, 'utf-8');
  assert.equal(f.run('--refilter').status, 0);
  assert.equal(readFileSync(log, 'utf-8'), before, 'a second run logs nothing new');
});

test('a live --refilter that cannot write data/discard.log changes nothing', (t) => {
  const f = fixture(t);
  mkdirSync(join(f.root, 'data', 'discard.log'));
  const r = f.run('--refilter');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /could not write .*discard\.log.*pipeline\.md was not changed/);
  assert.equal(readFileSync(f.pipeline, 'utf-8'), PIPELINE);
  assert.equal(existsSync(`${f.pipeline}.pre-reconcile.bak`), false);
});

test('a live --refilter that cannot make its backup logs no row, and the next run logs each once', (t) => {
  const f = fixture(t);
  const log = join(f.root, 'data', 'discard.log');
  const backup = `${f.pipeline}.pre-reconcile.bak`;
  mkdirSync(backup);
  for (let i = 0; i < 2; i++) {
    const r = f.run('--refilter');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /pre-reconcile\.bak/);
    assert.equal(readFileSync(f.pipeline, 'utf-8'), PIPELINE);
    assert.equal(existsSync(log) ? readFileSync(log, 'utf-8') : '', '', 'rows still pending are not logged as removed');
  }

  rmSync(backup, { recursive: true });
  const r = f.run('--refilter');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const urls = readFileSync(log, 'utf-8').trimEnd().split('\n').map(line => line.split('\t')[1]);
  assert.deepEqual(urls, [2, 3, 4, 6].map(n => `https://jobs.example.test/${n}`));
});

test('a live --refilter that cannot write data/discard.log keeps the last backup', (t) => {
  const f = fixture(t);
  const backup = `${f.pipeline}.pre-reconcile.bak`;
  writeFileSync(backup, 'the last backup\n');
  mkdirSync(join(f.root, 'data', 'discard.log'));
  const r = f.run('--refilter');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(readFileSync(backup, 'utf-8'), 'the last backup\n');
  assert.equal(readFileSync(f.pipeline, 'utf-8'), PIPELINE);
});

test('a live --refilter whose log lines cannot be written after the backup removes no row', (t) => {
  const f = fixture(t);
  // Only the append that carries the rows fails, as on a disk that fills up.
  const preload = `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const append = fs.appendFileSync;
fs.appendFileSync = (path, text, ...rest) => {
  if (text && String(path).endsWith('discard.log')) throw new Error('ENOSPC: simulated');
  return append(path, text, ...rest);
};
syncBuiltinESMExports();`;
  f.env.NODE_OPTIONS = `--import=data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`;
  const r = f.run('--refilter');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /could not write .*discard\.log \(ENOSPC: simulated\)\. pipeline\.md was not changed/);
  assert.equal(readFileSync(f.pipeline, 'utf-8'), PIPELINE);
  assert.equal(readFileSync(`${f.pipeline}.pre-reconcile.bak`, 'utf-8'), PIPELINE, 'the backup was made first');
});
