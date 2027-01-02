// tests/employers-pick.test.mjs: employers-pick.mjs picks boards from the
// employer registry into portals.yml: filters (AND), retired boards and
// excluded systems left out, dedupe against portals.yml, preview by default, --write with a
// backup, the --max cap, and a file whose comments survive.
//
// Every test works on a registry and a portals.yml in a temporary directory.
//
// Run:  node --test tests/employers-pick.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadYaml } from '../lib/yaml-document.mjs';
import { withPipelineLock } from '../pipeline-lock.mjs';
import { run, nameMatches, parseArgs, backupStamp, EXCLUDED_ATS, USAGE } from '../employers-pick.mjs';

const SCRIPT = fileURLToPath(new URL('../employers-pick.mjs', import.meta.url));

const row = (ats, board, careersUrl, name, extra = {}) => ({ ats, board, careers_url: careersUrl, name, ...extra, source: 'community', contribution: '2026-11-08-test', added: '2026-11-08' });
const gh = (board, name, extra) => row('greenhouse', board, `https://job-boards.greenhouse.io/${board}`, name, { region: 'us', ...extra });
const lever = (board, name, extra) => row('lever', board, `https://jobs.lever.co/${board}`, name, { region: 'us', ...extra });
const ashby = (board, name, extra) => row('ashby', board, `https://jobs.ashbyhq.com/${board}`, name, extra);

const ROWS = [
  gh('vercel', 'Vercel', { website: 'vercel.com' }),
  gh('acmerobotics', 'Acme Robotics', { website: 'acme-robotics.com', countries: ['US'] }),
  gh('acmegone', 'Acme Gone', { retired: true, retired_reason: 'gone' }),
  gh('twinco', 'Twin Co'),
  gh('telefonica', 'Telefónica', { website: 'telefonica.com', countries: ['ES', 'BR'] }),
  lever('acmelabs', 'Acme Labs', { website: 'acmelabs.io', countries: ['ES'] }),
  lever('twinco', 'Twin Co'),
  row('rippling', 'acmerip', 'https://ats.rippling.com/acmerip/jobs', 'Acme Payroll'),
  row('phenom', 'careers.bigcorp.com', 'https://careers.bigcorp.com', 'Big Corp', { own_domain_mark: { mark: 'phenompeople-assets', checked_on: '2026-12-04' } }),
  ...Array.from({ length: 30 }, (_, i) => ashby(`bulk${String(i + 1).padStart(2, '0')}`, `Bulk ${String(i + 1).padStart(2, '0')}`)),
];

const PORTALS = `# My portals: a comment that must survive.
title_filter:
  positive: ["Engineer"]  # keep this comment too

tracked_companies:
  # Vercel, written on the legacy host under another name.
  - name: Vercel Inc
    careers_url: https://boards.greenhouse.io/vercel
    enabled: true

  - name: Acme Labs
    careers_url: https://example.com/careers
    enabled: true

# Trailing comment after the block.
search_queries: []
`;

/** A registry and a portals.yml in a fresh temporary directory. */
function fixture({ portals = PORTALS, rows = ROWS } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'employers-pick-'));
  const boardsDir = join(dir, 'boards');
  const byFile = new Map();
  for (const r of rows) {
    const f = join(boardsDir, r.ats, `${r.board[0].toLowerCase()}.ndjson`);
    byFile.set(f, [...(byFile.get(f) ?? []), JSON.stringify(r)]);
  }
  for (const [f, lines] of byFile) { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, lines.join('\n') + '\n'); }
  const portalsPath = join(dir, 'portals.yml');
  if (portals !== null) writeFileSync(portalsPath, portals);
  const deps = { boardsDir, portalsPath, blacklistPath: join(dir, 'blacklist.md'), now: () => new Date('2026-12-11T10:20:30.456Z') };
  return { dir, deps, portalsPath, go: (...args) => run(args, deps), done: () => rmSync(dir, { recursive: true, force: true }) };
}

const json = async (fx, ...args) => {
  const r = await fx.go(...args, '--json');
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const urls = (list) => list.map((e) => e.careers_url);

test('names match at the start of a word, ignoring case and accents', () => {
  assert.ok(nameMatches('Telefónica', 'telefonica'));
  assert.ok(nameMatches('Grupo Telefónica', 'TELEFÓNICA'));
  assert.ok(nameMatches('Mistral AI', 'ai'));
  assert.ok(nameMatches('Mistral AI', 'mistral ai'));
  assert.ok(!nameMatches('Retail Co', 'ai'));
  assert.ok(nameMatches('株式会社メルカリ', 'メルカリ'));
});

test('each filter selects, and several filters must all match', async () => {
  const fx = fixture();
  try {
    assert.deepEqual(urls((await json(fx, '--name', 'acme')).new), ['https://job-boards.greenhouse.io/acmerobotics']);
    assert.deepEqual(urls((await json(fx, '--website', 'https://www.telefonica.com/es')).new), ['https://job-boards.greenhouse.io/telefonica']);
    assert.deepEqual(urls((await json(fx, '--ats', 'lever')).new), ['https://jobs.lever.co/twinco']);
    // AND: acme + greenhouse is only Acme Robotics; acme + lever is only Acme Labs, which portals.yml has.
    assert.deepEqual(urls((await json(fx, '--name', 'acme', '--ats', 'greenhouse')).new), ['https://job-boards.greenhouse.io/acmerobotics']);
    const acmeLever = await json(fx, '--name=acme', '--ats=lever');
    assert.deepEqual(urls(acmeLever.new), []);
    assert.deepEqual(urls(acmeLever.already_in_portals), ['https://jobs.lever.co/acmelabs']);
    assert.deepEqual(urls((await json(fx, 'telefonica', '--ats', 'lever')).new), []);
    // Positional names: any of them.
    assert.deepEqual(urls((await json(fx, 'telefonica', 'big corp')).new), ['https://careers.bigcorp.com', 'https://job-boards.greenhouse.io/telefonica']);
  } finally { fx.done(); }
});

test('retired boards and boards on an excluded system are left out, and the output says so', async () => {
  assert.deepEqual(Object.keys(EXCLUDED_ATS).sort(), ['bamboohr', 'icims', 'rippling', 'ukg', 'ultipro']);
  const fx = fixture();
  try {
    const j = await json(fx, '--name', 'acme');
    assert.equal(j.left_out.retired, 1);
    assert.equal(j.left_out.terms, 1);
    assert.deepEqual(j.left_out.terms_ats, ['rippling']);
    const all = [...j.new, ...j.already_in_portals].map((e) => e.careers_url);
    for (const left of ['https://job-boards.greenhouse.io/acmegone', 'https://ats.rippling.com/acmerip/jobs']) {
      assert.equal(all.filter((u) => u === left).length, 0, `${left} is left out`);
    }
    const text = await fx.go('--name', 'acme');
    assert.match(text.stdout, /Left out 1 board on Rippling: its terms of use do not allow automated access\./);
    const ripOnly = await fx.go('--ats', 'rippling');
    assert.equal(ripOnly.code, 0);
    assert.match(ripOnly.stdout, /Nothing to add\./);
  } finally { fx.done(); }
});

test('--country is not an option: no text names it, and the command refuses it', () => {
  assert.doesNotMatch(USAGE, /country|countries|[Pp]rohibit|Retired rows|on rippling/);
  assert.match(USAGE, /Rippling, iCIMS, UKG\nor BambooHR/);
  const r = spawnSync(process.execPath, [SCRIPT, '--country', 'es'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--country/);
});

test('boards already in portals.yml are skipped by canonical board and by name; one board per name', async () => {
  const fx = fixture();
  try {
    const v = await json(fx, 'vercel');
    assert.deepEqual(urls(v.already_in_portals), ['https://job-boards.greenhouse.io/vercel'], 'legacy boards.greenhouse.io URL is the same board');
    const twins = await json(fx, 'twin co');
    assert.deepEqual(urls(twins.new), ['https://job-boards.greenhouse.io/twinco'], 'stable order: name, then careers_url');
    assert.deepEqual(urls(twins.left_out.same_name), ['https://jobs.lever.co/twinco']);
    assert.deepEqual(twins.already_in_portals, []);
  } finally { fx.done(); }
});

test('an own-domain board gets its provider, so the scanner reads it with the right one', async () => {
  const fx = fixture();
  try {
    const j = await json(fx, 'big corp');
    assert.deepEqual(j.new, [{ name: 'Big Corp', ats: 'phenom', careers_url: 'https://careers.bigcorp.com', provider: 'phenom' }]);
    const plain = await json(fx, 'telefonica');
    assert.equal(plain.new[0].provider, undefined);
  } finally { fx.done(); }
});

test('a row whose careers_url is not its canonical board URL, or that no provider reads, is never picked', async () => {
  const fx = fixture({ rows: [
    ...ROWS,
    row('greenhouse', 'probemeta', 'http://169.254.169.254/latest/meta-data/', 'Probe Meta', { region: 'us' }),
    row('phenom', 'careers.probelocal.com', 'http://127.0.0.1:8080/', 'Probe Local'),
  ] });
  try {
    const j = await json(fx, 'probe');
    assert.deepEqual(j.new, []);
    assert.deepEqual(urls(j.left_out.no_reader).sort(), ['http://127.0.0.1:8080/', 'http://169.254.169.254/latest/meta-data/']);
    assert.ok(j.left_out.no_reader.every((e) => e.provider === undefined));
  } finally { fx.done(); }
});

test('preview is the default and writes nothing', async () => {
  const fx = fixture();
  try {
    const r = await fx.go('acme', 'telefonica');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^4 boards match\. 1 is already in portals\.yml\. 2 would be added \(run again with --write\)\.$/m);
    assert.match(r.stdout, /^Left out 1 board on Rippling: its terms of use do not allow automated access\.$/m);
    assert.match(r.stdout, /\+ Acme Robotics {2}greenhouse {2}https:\/\/job-boards\.greenhouse\.io\/acmerobotics/);
    assert.equal(readFileSync(fx.portalsPath, 'utf8'), PORTALS);
    assert.deepEqual(readdirSync(fx.dir).sort(), ['boards', 'portals.yml']);
  } finally { fx.done(); }
});

test('--write adds the entries, keeps every comment, leaves a backup, and a second run adds nothing', async () => {
  const fx = fixture();
  try {
    const r = await fx.go('acme', 'telefonica', 'big corp', '--write');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /3 added to portals\.yml\./);
    const text = readFileSync(fx.portalsPath, 'utf8');
    for (const c of ['# My portals: a comment that must survive.', '# keep this comment too', '# Vercel, written on the legacy host under another name.', '# Trailing comment after the block.']) assert.ok(text.includes(c), c);
    const doc = loadYaml(text);
    assert.deepEqual(doc.tracked_companies.map((e) => e.name), ['Vercel Inc', 'Acme Labs', 'Acme Robotics', 'Big Corp', 'Telefónica']);
    assert.deepEqual(doc.tracked_companies[3], { name: 'Big Corp', careers_url: 'https://careers.bigcorp.com', provider: 'phenom', enabled: true });
    assert.deepEqual(doc.search_queries, []);
    const bak = join(fx.dir, `portals.yml.bak-${backupStamp(new Date('2026-12-11T10:20:30.456Z'))}`);
    assert.equal(backupStamp(new Date('2026-12-11T10:20:30.456Z')), '2026-12-11T102030456Z');
    assert.equal(readFileSync(bak, 'utf8'), PORTALS);
    assert.ok(!readdirSync(fx.dir).some((f) => f.includes('.tmp')), 'no temp file left behind');

    const again = await fx.go('acme', 'telefonica', 'big corp', '--write', '--json');
    assert.equal(again.code, 0, again.stderr);
    const j = JSON.parse(again.stdout);
    assert.equal(j.new.length, 0);
    assert.equal(j.written, false);
    assert.equal(readFileSync(fx.portalsPath, 'utf8'), text);
  } finally { fx.done(); }
});

/** Make portals.yml a link, or skip where this account cannot create one (Windows, EPERM). */
function linkPortals(t, target, link) {
  try { symlinkSync(target, link, 'file'); return true; } catch (e) {
    if (/** @type {any} */ (e)?.code !== 'EPERM') throw e;
    t.skip('needs a file symlink, which this account cannot create (EPERM)');
    return false;
  }
}

test('--write through a linked portals.yml changes the file it leads to and keeps the link', async (t) => {
  const fx = fixture({ portals: null });
  // Outside the workspace, reached by a relative link to a second link.
  const shared = mkdtempSync(join(tmpdir(), 'employers-pick-shared-'));
  try {
    const target = join(shared, 'my-portals.yml');
    writeFileSync(target, PORTALS);
    if (process.platform !== 'win32') chmodSync(target, 0o600);
    if (!linkPortals(t, target, join(fx.dir, 'second-link.yml'))) return;
    if (!linkPortals(t, 'second-link.yml', fx.portalsPath)) return;

    const r = await fx.go('acme', '--write');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /1 added to portals\.yml\./);
    assert.ok(lstatSync(fx.portalsPath).isSymbolicLink(), 'portals.yml is still a link');
    assert.ok(lstatSync(join(fx.dir, 'second-link.yml')).isSymbolicLink(), 'so is the link it leads to');
    assert.deepEqual(loadYaml(readFileSync(target, 'utf8')).tracked_companies.map((e) => e.name), ['Vercel Inc', 'Acme Labs', 'Acme Robotics']);
    if (process.platform !== 'win32') assert.equal(statSync(target).mode & 0o777, 0o600, 'the file keeps its permissions');

    // The copy is beside the real file, and the output names it there.
    const bak = `my-portals.yml.bak-${backupStamp(new Date('2026-12-11T10:20:30.456Z'))}`;
    assert.deepEqual(readdirSync(shared).sort(), ['my-portals.yml', bak]);
    assert.equal(readFileSync(join(shared, bak), 'utf8'), PORTALS);
    assert.ok(r.stdout.includes(bak), r.stdout);
    assert.deepEqual(readdirSync(fx.dir).sort(), ['boards', 'portals.yml', 'second-link.yml'], 'nothing new beside the link');
  } finally { fx.done(); rmSync(shared, { recursive: true, force: true }); }
});

/**
 * Start the command while something else holds the lock on `lockPath`, and run
 * `during` once the command waits for that lock. The pause between two tries for
 * the lock is the only timer the command sets, so a command that never waits
 * finishes first, and fails here however slow the machine is.
 */
async function whileLocked(t, lockPath, go, during) {
  let going;
  await withPipelineLock(lockPath, async () => {
    const realSetTimeout = globalThis.setTimeout;
    const waits = new Promise((resolve) => {
      t.mock.method(globalThis, 'setTimeout', (...args) => { resolve('waits'); return realSetTimeout(...args); });
    });
    going = go();
    const first = await Promise.race([waits, going.then(() => 'finished')]);
    t.mock.restoreAll();
    assert.equal(first, 'waits', 'the command waits for the lock');
    during();
  });
  return going;
}

test('a link that changes while the command waits: the lock and the write are both for the file it led to', async (t) => {
  const fx = fixture({ portals: null });
  try {
    const first = join(fx.dir, 'first.yml');
    const second = join(fx.dir, 'second.yml');
    for (const f of [first, second]) writeFileSync(f, PORTALS);
    if (!linkPortals(t, first, fx.portalsPath)) return;
    const r = await whileLocked(t, first, () => fx.go('acme', '--write'), () => {
      rmSync(fx.portalsPath);
      symlinkSync(second, fx.portalsPath, 'file');
      writeFileSync(first, `${PORTALS}# Added by the lock holder.\n`);
    });
    assert.equal(r.code, 0, r.stderr);
    assert.match(readFileSync(first, 'utf8'), /- name: Acme Robotics/);
    assert.match(readFileSync(first, 'utf8'), /# Added by the lock holder\./);
    assert.equal(readFileSync(second, 'utf8'), PORTALS);
  } finally { fx.done(); }
});

// Windows drops the ".." before it follows a link, so both spellings name one file there.
test('a path with ".." after a linked folder: the file the system opens is changed, under the lock discover-ats takes for that path', { skip: process.platform === 'win32' }, async (t) => {
  const fx = fixture();
  try {
    mkdirSync(join(fx.dir, 'shared', 'child'), { recursive: true });
    const opened = join(fx.dir, 'shared', 'portals.yml');
    writeFileSync(opened, PORTALS);
    symlinkSync(join(fx.dir, 'shared', 'child'), join(fx.dir, 'linked'));
    const portalsPath = `${fx.dir}/linked/../portals.yml`;
    const r = await whileLocked(t, portalsPath, () => run(['acme', '--write'], { ...fx.deps, portalsPath }), () => {
      writeFileSync(opened, `${PORTALS}# Added by the lock holder.\n`);
    });
    assert.equal(r.code, 0, r.stderr);
    assert.match(readFileSync(opened, 'utf8'), /- name: Acme Robotics/);
    assert.match(readFileSync(opened, 'utf8'), /# Added by the lock holder\./);
    assert.equal(readFileSync(fx.portalsPath, 'utf8'), PORTALS);
  } finally { fx.done(); }
});

const modeDenies = process.platform !== 'win32' && process.getuid?.() !== 0;
test('--write refuses a read-only file, linked or not, and leaves no copy', { skip: !modeDenies && 'mode bits do not deny the write here' }, async () => {
  for (const linked of [true, false]) {
    const fx = fixture({ portals: null });
    try {
      const file = linked ? join(fx.dir, 'real.yml') : fx.portalsPath;
      writeFileSync(file, PORTALS);
      if (linked) symlinkSync(file, fx.portalsPath);
      chmodSync(file, 0o444);
      const before = readdirSync(fx.dir);
      const r = await fx.go('acme', '--write');
      assert.equal(r.code, 1);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /is not writable, so nothing was added/);
      assert.equal(readFileSync(file, 'utf8'), PORTALS);
      assert.deepEqual(readdirSync(fx.dir), before);
    } finally { fx.done(); }
  }
});

test('a portals.yml that links to a missing file is an error, and nothing is created', async (t) => {
  const fx = fixture({ portals: null });
  try {
    if (!linkPortals(t, 'not-there.yml', fx.portalsPath)) return;
    const r = await fx.go('acme', '--write');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /portals\.yml not found at /);
    assert.deepEqual(readdirSync(fx.dir).sort(), ['boards', 'portals.yml']);
  } finally { fx.done(); }
});

test('--write refuses, without truncating, when the new boards pass --max', async () => {
  const fx = fixture();
  try {
    const r = await fx.go('--ats', 'ashby', '--write');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /Not written: 30 boards would be added, more than --max 25\. Narrow the filter, or raise --max \(100 at most\)\. portals\.yml is unchanged\./);
    assert.equal(readFileSync(fx.portalsPath, 'utf8'), PORTALS);
    assert.deepEqual(readdirSync(fx.dir).sort(), ['boards', 'portals.yml'], 'no backup either');
    const preview = await fx.go('--ats', 'ashby');
    assert.equal(preview.code, 0);
    assert.match(preview.stdout, /30 would be added: more than --max 25\./);
    assert.match(preview.stdout, /\.\.\.and 5 more/);
    const raised = await fx.go('--ats', 'ashby', '--max', '30', '--write');
    assert.equal(raised.code, 0, raised.stderr);
    assert.equal(loadYaml(readFileSync(fx.portalsPath, 'utf8')).tracked_companies.length, 32);
  } finally { fx.done(); }
});

test('--max above 100, or not a whole number, is rejected; no filter is a usage error', async () => {
  for (const bad of ['101', '0', '2.5', 'ten']) {
    const p = parseArgs(['--name', 'acme', '--max', bad]);
    assert.ok('error' in p, bad);
    assert.match(p.error, /--max must be a whole number from 1 to 100/);
  }
  assert.equal(/** @type {any} */ (parseArgs(['--name', 'acme', '--max', '100'])).max, 100);
  const fx = fixture();
  try {
    const none = await fx.go('--write');
    assert.equal(none.code, 1);
    assert.match(none.stderr, /Give at least one filter/);
    assert.match(none.stderr, /Usage: node employers-pick\.mjs/);
    const over = await fx.go('acme', '--max', '101', '--write');
    assert.equal(over.code, 1);
    assert.equal(readFileSync(fx.portalsPath, 'utf8'), PORTALS);
  } finally { fx.done(); }
});

test('a missing portals.yml is an error and is not created', async () => {
  const fx = fixture({ portals: null });
  try {
    const r = await fx.go('acme', '--write');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /portals\.yml not found at .*Run onboarding first/);
    assert.ok(!existsSync(fx.portalsPath));
  } finally { fx.done(); }
});

test('a company on the blacklist is left out', async () => {
  const fx = fixture();
  try {
    writeFileSync(fx.deps.blacklistPath, '| Company | Reason |\n|---|---|\n| Acme Robotics | no |\n');
    const j = await json(fx, 'acme');
    assert.deepEqual(j.new, []);
    assert.deepEqual(j.left_out.blacklisted, ['Acme Robotics']);
  } finally { fx.done(); }
});

// santifer on #8929: employers-pick shipped after the list was renamed and still
// read only data/blacklist.md, so a user on data/blocklist.md had their
// do-not-apply employers offered back. With no explicit path, the pick reads the
// list the scanners read.
test('with no explicit path, the pick reads data/blocklist.md', async () => {
  const fx = fixture();
  const outside = mkdtempSync(join(tmpdir(), 'employers-pick-list-'));
  const prev = { root: process.env.CAREER_OPS_ROOT, list: process.env.CAREER_OPS_BLOCKLIST, legacy: process.env.CAREER_OPS_BLACKLIST };
  try {
    delete process.env.CAREER_OPS_BLOCKLIST;
    delete process.env.CAREER_OPS_BLACKLIST;
    process.env.CAREER_OPS_ROOT = fx.dir;
    mkdirSync(join(fx.dir, 'data'), { recursive: true });
    writeFileSync(join(fx.dir, 'data', 'blocklist.md'), '| Company | Reason |\n|---|---|\n| Acme Robotics | no |\n');
    const { blacklistPath: _ignored, ...deps } = fx.deps;
    const j = JSON.parse((await run(['acme', '--json'], deps)).stdout);
    assert.deepEqual(j.new, []);
    assert.deepEqual(j.left_out.blacklisted, ['Acme Robotics']);

    // The output names the file that was read, also when it is not in the data folder.
    const said = async () => (await run(['acme'], deps)).stdout;
    assert.ok((await said()).includes(`on your blocklist (${join('data', 'blocklist.md')}).`), await said());
    const elsewhere = join(outside, 'custom.md');
    writeFileSync(elsewhere, '| Company | Reason |\n|---|---|\n| Acme Robotics | no |\n');
    process.env.CAREER_OPS_BLOCKLIST = elsewhere;
    assert.ok((await said()).includes(`on your blocklist (${elsewhere}).`), await said());
  } finally {
    if (prev.root === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = prev.root;
    if (prev.list === undefined) delete process.env.CAREER_OPS_BLOCKLIST; else process.env.CAREER_OPS_BLOCKLIST = prev.list;
    if (prev.legacy === undefined) delete process.env.CAREER_OPS_BLACKLIST; else process.env.CAREER_OPS_BLACKLIST = prev.legacy;
    fx.done();
    rmSync(outside, { recursive: true, force: true });
  }
});

test('the CLI: --help exits 0, an unknown flag and no filter exit 1, a missing portals.yml is reported', () => {
  const base = mkdtempSync(join(tmpdir(), 'employers-pick-cli-'));
  try {
    const env = { ...process.env, CAREER_OPS_ROOT: base, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: '' };
    const go = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: base, env, encoding: 'utf8', timeout: 60_000 });
    const help = go('--help');
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /Usage: node employers-pick\.mjs/);
    const bad = go('--nmae', 'x');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /unrecognized flag\(s\): --nmae/);
    const none = go();
    assert.equal(none.status, 1);
    assert.match(none.stderr, /Give at least one filter/);
    const missing = go('vercel', '--write');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /portals\.yml not found at /);
    assert.ok(!existsSync(join(base, 'portals.yml')));
  } finally { rmSync(base, { recursive: true, force: true }); }
});
