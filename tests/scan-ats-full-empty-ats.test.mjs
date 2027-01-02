// A bare --ats, an empty --ats, or a leftover word used to mean every source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { parseArgs } from '../scan-ats-full.mjs';
import { captureExit } from './helpers/capture-exit.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const parse = (...args) => captureExit(() => parseArgs(['node', 'scan-ats-full.mjs', ...args]));

function refuses(args, message) {
  const r = parse(...args);
  assert.equal(r.status, 1, `${JSON.stringify(args)} ${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, message);
}

test('a bare --ats is refused', () => {
  for (const args of [['--ats'], ['--ats', '--dry-run'], ['--ats='], ['--ats', ','], ['--ats', '']]) {
    refuses(args, /--ats needs a source/);
  }
});

test('an empty argument is refused', () => {
  refuses([''], /unexpected argument ""/);
  refuses(['', 'greenhouse'], /unexpected argument ""/);
});

test('a bare source name is refused, with the flag to use', () => {
  refuses(['greenhouse'], /unexpected argument "greenhouse".*--ats greenhouse/);
});

test('a bare --seeds is refused', () => {
  for (const args of [['--seeds'], ['--seeds', '']]) refuses(args, /--seeds needs a source/);
});

// The script itself: an empty argument has to survive the command line.
test('the command exits 1 on an empty argument, before it reads portals.yml', () => {
  const root = mkdtempSync(join(tmpdir(), 'scan-ats-args-'));
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  delete env.FORCE_COLOR;
  try {
    const r = spawnSync(process.execPath, [join(ROOT, 'scan-ats-full.mjs'), ''], { cwd: root, encoding: 'utf8', timeout: 30000, env });
    assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /unexpected argument ""/);
    assert.doesNotMatch(`${r.stdout}\n${r.stderr}`, /portals\.yml not found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--ats greenhouse keeps the directory contract', () => {
  const opts = parseArgs(['node', 'scan-ats-full.mjs', '--ats', 'greenhouse']);
  assert.deepEqual(opts.ats, ['greenhouse']);
  assert.equal(opts.atsExplicit, true);
  assert.equal(opts.historySeeds, false);
  assert.deepEqual(opts.seeds, []);
  assert.equal(opts.sinceDays, 3);
});

test('--since 7 is the window, not a stray word', () => {
  const opts = parseArgs(['node', 'scan-ats-full.mjs', '--ats', 'greenhouse', '--since', '7']);
  assert.equal(opts.sinceDays, 7);
  assert.deepEqual(opts.ats, ['greenhouse']);
});

test('--ats successfactors still needs --history-seeds', () => {
  assert.throws(
    () => parseArgs(['node', 'scan-ats-full.mjs', '--ats', 'successfactors']),
    /--ats successfactors has no public directory source.*--history-seeds/,
  );
});
