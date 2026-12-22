// tests/discover-ats-dry-run.test.mjs — --dry-run leaves portals.yml unchanged,
// even next to --write.
//
// --dry-run was read as a no-op alias for the default preview, and only --write
// decided whether portals.yml was written, so `--write --dry-run` appended the
// resolved entries to the user's file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE } from './helpers.mjs';

const initial = '# User configuration\ntracked_companies:\n  - name: Existing\n    careers_url: https://jobs.lever.co/existing\njob_boards: []\n';

function withPortals(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-discover-dry-run-'));
  const portals = join(dir, 'portals.yml');
  const preload = join(dir, 'preload.mjs');
  writeFileSync(portals, initial);
  // Only the Greenhouse answer is stubbed, so no request leaves the machine.
  writeFileSync(preload, `
    import greenhouse from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers/greenhouse.mjs')).href)};
    greenhouse.fetch = async () => [{ title: 'Engineer', url: 'https://example.test/job' }];
  `);
  // Only the temp directory: an inherited CAREER_OPS_* setting could point the
  // run at the developer's own portals.yml.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const run = (...flags) => {
    const r = spawnSync(NODE, ['--import', pathToFileURL(preload).href,
      join(ROOT, 'discover-ats.mjs'), 'Alpha', '--vendors', 'gh', ...flags], {
      cwd: dir, encoding: 'utf-8', timeout: 30000,
      env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals },
    });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* not JSON */ }
    return { ...r, json };
  };
  try {
    return fn({ portals, run });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
}

for (const flags of [['--write', '--dry-run'], ['--dry-run', '--write'], ['--dry-run']]) {
  test(`${flags.join(' ')} previews the entry and leaves portals.yml unchanged`, () => {
    withPortals(({ portals, run }) => {
      const r = run(...flags);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.json?.metadata?.written, false, r.stdout);
      assert.equal(r.json.metadata.previewOnly, true);
      assert.match(r.json.pendingEntries, /- name: Alpha/);
      assert.ok(r.json.metadata.warnings.some((w) => w.includes('without --dry-run')), JSON.stringify(r.json.metadata.warnings));
      assert.equal(readFileSync(portals, 'utf8'), initial, 'portals.yml was written');
    });
  });
}

test('control: --write alone appends the resolved entry', () => {
  withPortals(({ portals, run }) => {
    const r = run('--write');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json?.metadata?.written, true, r.stdout);
    assert.match(readFileSync(portals, 'utf8'), /- name: Alpha/);
  });
});
