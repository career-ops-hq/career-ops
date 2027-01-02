// tests/harvest-buildlist-checkpoint-atomic.test.mjs — a progress-file write
// that is cut short keeps the previous progress file.
//
// harvest-buildlist.mjs wrote `<out>.progress.json` in place with a bare
// writeFileSync, which truncates the file before writing it. A write cut short
// (a full disk, a crash mid-write) left half a JSON document, and the next
// --resume read it as "progress file unreadable, starting fresh": every company
// harvested so far was fetched again.
//
// The preload stubs fetch with a three-company BuildList, as in
// tests/harvest-buildlist-exit.test.mjs, so no run needs the network. With
// HARVEST_TEST_CUT_PROGRESS set it also makes every write to a progress file
// (or its temp file) stop halfway and throw ENOSPC, the way a full disk does.
// The stub matches the temp file because writeFileAtomic names it after the
// target (`.<name>.progress.json.<pid>...tmp`); if that naming changes, the
// cut would miss the temp write and the first test would fail, not pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

const PRELOAD = `import fs from 'node:fs';
import dnsPromises from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
const answer = { address: '93.184.215.14', family: 4 };
dnsPromises.lookup = async (_host, options) => (options?.all ? [answer] : answer);
if (process.env.HARVEST_TEST_CUT_PROGRESS === '1') {
  const write = fs.writeFileSync;
  fs.writeFileSync = (file, data, options) => {
    if (typeof file === 'string' && file.includes('.progress.json')) {
      const text = String(data);
      write(file, text.slice(0, Math.floor(text.length / 2)), options);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }
    return write(file, data, options);
  };
}
syncBuiltinESMExports();
const SLUGS = ['acme-robotics', 'beta-labs', 'gamma-works'];
globalThis.fetch = async (input) => {
  const url = String(input?.url ?? input);
  if (url.endsWith('/robots.txt')) return new Response('User-agent: *\\nAllow: /\\n', { status: 200, headers: { 'content-type': 'text/plain' } });
  if (url.includes('/sitemaps/companies.xml')) {
    const locs = SLUGS.map((s) => '<url><loc>https://buildlist.xyz/' + s + '</loc></url>').join('');
    return new Response('<?xml version="1.0"?><urlset>' + locs + '</urlset>', { status: 200, headers: { 'content-type': 'application/xml' } });
  }
  const slug = new URL(url).pathname.slice(1);
  const board = slug.replace(/-/g, '');
  return new Response('<html><body><h1>' + slug + '</h1><a href="https://jobs.ashbyhq.com/' + board + '/123">Apply</a></body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
};
`;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'harvest-buildlist-cp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'preload.mjs'), PRELOAD);
  writeFileSync(join(dir, 'portals.yml'), 'tracked_companies: []\n');
  return dir;
}

function run(dir, args, { cut = false } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  delete env.HARVEST_TEST_CUT_PROGRESS;
  if (cut) env.HARVEST_TEST_CUT_PROGRESS = '1';
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'preload.mjs')).href,
    join(ROOT, 'harvest-buildlist.mjs'), '--limit', '1', '--delay', '1000',
    '--portals-file', join(dir, 'portals.yml'), '--out', join(dir, 'buildlist.yml'), ...args], {
    cwd: dir, encoding: 'utf8', timeout: 30_000, env: { ...env, CAREER_OPS_ROOT: dir },
  });
  assert.equal(result.error, undefined, describeSpawn(result));
  return result;
}

const harvested = (progressFile) => JSON.parse(readFileSync(progressFile, 'utf8')).resolved.map((c) => c.buildlistSlug);

test('a progress write cut short by a full disk keeps the earlier progress for --resume', (t) => {
  const dir = fixture(t);
  const progress = join(dir, 'buildlist.yml.progress.json');

  // Run 1 harvests one of three companies and saves its progress.
  const first = run(dir, []);
  assert.equal(first.status, 0, describeSpawn(first));
  assert.deepEqual(harvested(progress), ['acme-robotics']);

  // Run 2 harvests the next company, and the disk fills while it saves.
  const second = run(dir, ['--resume'], { cut: true });
  assert.ok(exitedNonZero(second), describeSpawn(second));
  assert.match(second.stderr, /ENOSPC/, describeSpawn(second));
  // The progress file from run 1 is still whole, and no temp file is left over.
  assert.deepEqual(harvested(progress), ['acme-robotics'], describeSpawn(second));
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.progress.json')), ['buildlist.yml.progress.json']);

  // Run 3 resumes from it instead of starting over.
  const third = run(dir, ['--resume']);
  assert.equal(third.status, 0, describeSpawn(third));
  assert.doesNotMatch(third.stderr, /starting fresh/, describeSpawn(third));
  assert.match(third.stderr, /Resuming: 1 companies already harvested/, describeSpawn(third));
  assert.deepEqual(harvested(progress), ['acme-robotics', 'beta-labs']);
});

test('a checkpoint that is a symlink stays one, and keeps its mode', (t) => {
  // Some users keep progress on another disk through a symlink. The save must
  // land at the target, as the old in-place write did, not replace the link.
  if (process.platform === 'win32') return t.skip('symlinks need privileges on Windows');
  const dir = fixture(t);
  const progress = join(dir, 'buildlist.yml.progress.json');
  mkdirSync(join(dir, 'store'));
  const target = join(dir, 'store', 'kept.progress.json');

  const first = run(dir, []);
  assert.equal(first.status, 0, describeSpawn(first));
  writeFileSync(target, readFileSync(progress));
  rmSync(progress);
  symlinkSync(target, progress);
  chmodSync(target, 0o600);

  const second = run(dir, ['--resume']);
  assert.equal(second.status, 0, describeSpawn(second));
  assert.ok(lstatSync(progress).isSymbolicLink(), 'the checkpoint is still a symlink');
  assert.deepEqual(harvested(target), ['acme-robotics', 'beta-labs']);
  assert.equal(statSync(target).mode & 0o777, 0o600);
});
