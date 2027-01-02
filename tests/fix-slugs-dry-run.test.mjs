import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(new URL('../fix-slugs.mjs', import.meta.url));
const original = [
  'tracked_companies:',
  '  - name: Fictional Systems',
  '    careers_url: https://jobs.ashbyhq.com/fictional-systems',
  '',
].join('\n');

/** A portals.yml whose board has moved, and fix-slugs run on it with a stubbed fetch. */
function setUp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-fix-slugs-dry-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const portals = join(dir, 'portals.yml');
  const preload = join(dir, 'preload.mjs');
  writeFileSync(portals, original);
  writeFileSync(preload, `
    globalThis.fetch = async (input) => {
      const url = new URL(input);
      if (url.hostname !== 'boards-api.greenhouse.io') {
        return new Response('', { status: 404 });
      }
      return Response.json(url.pathname.endsWith('/jobs')
        ? { jobs: [{ id: 1, title: 'Engineer' }] }
        : { name: 'Fictional Systems' });
    };
  `);
  const env = { ...process.env, CAREER_OPS_ROOT: dir };
  delete env.CAREER_OPS_TRUST_PROXY_EGRESS;
  const run = (...args) => spawnSync(process.execPath, [
    '--import', pathToFileURL(preload).href, script, '--file', portals, ...args,
  ], { encoding: 'utf8', env, timeout: 15000 });
  return { portals, run };
}

for (const flags of [[], ['--dry-run']]) {
  test(`fix-slugs ${flags.join(' ') || 'with no flag'} previews a migration and writes nothing`, (t) => {
    const { portals, run } = setUp(t);
    const preview = run(...flags);
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /\[dry run\] Would fix 1 entry/);
    assert.equal(readFileSync(portals, 'utf8'), original);
  });
}

for (const writeFlag of ['--fix', '--apply']) {
  test(`fix-slugs: --dry-run previews a migration even with ${writeFlag}`, (t) => {
    const { portals, run } = setUp(t);
    const preview = run(writeFlag, '--dry-run');
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /\[dry run\] Would fix 1 entry/);
    assert.equal(readFileSync(portals, 'utf8'), original);

    const write = run(writeFlag);
    assert.equal(write.status, 0, write.stderr);
    assert.match(write.stdout, /Fixed 1 entry/);
    assert.match(readFileSync(portals, 'utf8'), /job-boards\.greenhouse\.io/);
  });
}
