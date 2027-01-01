// capture-jd.mjs took any `--whatever` flag (and any stray positional) without
// complaint: `--pus` captured and reported success without ever pushing, and
// `--urlx <url>` fell through to "--url is required". Unknown flags and
// positionals are now usage errors at exit 2 before anything is written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.join(import.meta.dirname, '..');

function run(args, root) {
  return spawnSync(process.execPath, [path.join(ROOT, 'capture-jd.mjs'), ...args], {
    encoding: 'utf-8', input: 'Job text', env: { ...process.env, CAREER_OPS_ROOT: root },
  });
}

function scratch() {
  const root = mkdtempSync(path.join(tmpdir(), 'capture-jd-flags-'));
  mkdirSync(path.join(root, 'data'), { recursive: true });
  writeFileSync(path.join(root, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n## Processed\n');
  return root;
}

test('an unknown flag is refused before anything is captured', () => {
  const root = scratch();
  try {
    for (const flag of ['--bogus', '--pus', '--urlx']) {
      const r = run(['--url', 'https://acme.test/jobs/1', flag], root);
      assert.equal(r.status, 2, `${flag}: exit ${r.status}\n${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /unknown flag/, r.stderr);
      assert.equal(existsSync(path.join(root, 'jds')), false, `${flag} wrote a capture`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a stray positional argument is refused', () => {
  const root = scratch();
  try {
    const r = run(['--url', 'https://acme.test/jobs/1', 'stray.txt'], root);
    assert.equal(r.status, 2, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /unexpected argument/, r.stderr);
    assert.equal(existsSync(path.join(root, 'jds')), false, 'a capture was written');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a boolean flag carrying =value is refused ("--commit=false" committed)', () => {
  const root = scratch();
  try {
    const r = run(['--url', 'https://acme.test/jobs/1', '--commit=false'], root);
    assert.equal(r.status, 2, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /--commit takes no value/, r.stderr);
    assert.equal(existsSync(path.join(root, 'jds')), false, 'a capture was written');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a value flag followed by another flag reports the missing value', () => {
  const root = scratch();
  try {
    const r = run(['--url', '--json'], root);
    assert.equal(r.status, 2, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /--url requires a value/, r.stderr);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a value that starts with -- is text when it is not one of the CLI flags', () => {
  const root = scratch();
  try {
    const r = run(['--url', 'https://acme.test/jobs/5', '--title', '--internal build', '--json'], root);
    assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    assert.equal(JSON.parse(r.stdout).ok, true);
    for (const flag of ['--json', '--commit', '--company', '--help']) {
      const missing = run(['--url', 'https://acme.test/jobs/5', '--title', flag], root);
      assert.equal(missing.status, 2, `--title ${flag}: exit ${missing.status}\n${missing.stdout}${missing.stderr}`);
      assert.match(missing.stderr, /--title requires a value/, missing.stderr);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a valid capture still runs with flags in either spelling', () => {
  const root = scratch();
  try {
    const r = run(['--url=https://acme.test/jobs/9', '--json'], root);
    assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
