// tests/harvest-buildlist-empty-paths.test.mjs — an empty --out or
// --portals-file is a usage error, as `--out=` already is.
//
// requireOperand refuses the `=` form, but an empty string after the flag (a
// shell variable that expanded to nothing) was read as no flag at all.
// `--out ""` swept the roster with no progress file and printed the YAML on
// stdout at exit 0 instead of writing the file, and `--portals-file ""` deduped
// against the data root's portals.yml. The preload is the one-company BuildList
// of tests/harvest-buildlist-exit.test.mjs, so no run here needs the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

const PRELOAD = `import dnsPromises from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
const answer = { address: '93.184.215.14', family: 4 };
dnsPromises.lookup = async (_host, options) => (options?.all ? [answer] : answer);
syncBuiltinESMExports();
globalThis.fetch = async (input) => {
  const url = String(input?.url ?? input);
  if (url.endsWith('/robots.txt')) return new Response('User-agent: *\\nAllow: /\\n', { status: 200, headers: { 'content-type': 'text/plain' } });
  if (url.includes('/sitemaps/companies.xml')) return new Response('<?xml version="1.0"?><urlset><url><loc>https://buildlist.xyz/acme-robotics</loc></url></urlset>', { status: 200, headers: { 'content-type': 'application/xml' } });
  return new Response('<html><body><h1>Acme Robotics</h1><a href="https://jobs.ashbyhq.com/acmerobotics/123">Apply</a></body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
};
`;
const ENTRY = /^ {2}- name: Acme Robotics$/m;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'harvest-buildlist-empty-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'preload.mjs'), PRELOAD);
  writeFileSync(join(dir, 'portals.yml'), 'tracked_companies: []\n');
  return dir;
}

function run(dir, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'preload.mjs')).href,
    join(ROOT, 'harvest-buildlist.mjs'), '--limit', '1', ...args], {
    cwd: dir, encoding: 'utf8', timeout: 30_000, env: { ...env, CAREER_OPS_ROOT: dir },
  });
  assert.equal(result.error, undefined, describeSpawn(result));
  return result;
}

for (const [flag, value] of [['--out', ''], ['--out', '  '], ['--portals-file', '']]) {
  test(`${flag} ${JSON.stringify(value)} exits 1 instead of reading as absent`, (t) => {
    const dir = fixture(t);
    for (const args of [[flag, value], [flag, value, '--help']]) {
      const result = run(dir, args);
      assert.equal(result.status, 1, describeSpawn(result));
      assert.equal(result.stderr.trim(), `Error: ${flag} requires a value`);
      assert.equal(result.stdout, '');
    }
  });
}

test('control: a real --out is written, a real --portals-file is deduped against', (t) => {
  const dir = fixture(t);
  const out = join(dir, 'buildlist.yml');
  const written = run(dir, ['--out', out]);
  assert.equal(written.status, 0, describeSpawn(written));
  assert.equal(written.stdout, '');
  assert.ok(existsSync(out), describeSpawn(written));
  assert.match(readFileSync(out, 'utf8'), ENTRY);

  // The data root's portals.yml tracks nothing, so the entry is printed; the
  // file given with --portals-file already tracks the board, so it is skipped.
  const tracked = join(dir, 'tracked.yml');
  writeFileSync(tracked, 'tracked_companies:\n  - name: Acme Robotics\n    careers_url: https://jobs.ashbyhq.com/acmerobotics\n');
  const plain = run(dir, []);
  assert.equal(plain.status, 0, describeSpawn(plain));
  assert.match(plain.stdout, ENTRY);
  const deduped = run(dir, ['--portals-file', tracked]);
  assert.equal(deduped.status, 0, describeSpawn(deduped));
  assert.doesNotMatch(deduped.stdout, ENTRY);
});
