// The scheduled commute step runs the plugin from the data root, and stops
// repeating it when the plugin reports that a service is down.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ROOT } from './helpers.mjs';
import { lockCommute } from '../lib/commute-lock.mjs';

// web/ is absent from some checkouts, so it is loaded only when it is there.
const skip = fs.existsSync(path.join(ROOT, 'web', 'src')) ? false : 'web/ is not installed';
const { executeJob } = skip ? {} : await import('../web/scripts/scheduled-jobs-runner.mjs');

const job = {
  id: '99999999-9999-4999-8999-999999999999',
  engine: 'full',
  filters: { positive: ['engineer'], blockHard: [], alwaysAllow: [] },
  pipeline: { commute: true, detectReposts: false, liveness: false, archivePostings: false, refresh: false },
};

function run(t, line, updated = 1, setup = () => ({}), inspect = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'co-commute-step-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'portals.yml'), 'title_filter:\n  positive: [engineer]\n');
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'plugins.yml'), 'plugins:\n  commute:\n    enabled: true\n');
  const calls = [];
  const result = executeJob(root, job, {
    env: setup(root),
    spawnFn: (_node, args, options) => {
      if (!args.includes('commute')) return { status: 0, stdout: JSON.stringify({ postingsKept: 0 }), stderr: '' };
      inspect(options.cwd);
      calls.push({ script: args[0], cwd: options.cwd });
      const left = calls.length < 3 ? ', 5 left: run again, WARNING 1 failed' : '';
      return { status: 0, stdout: `${line}\ncommute: ${updated} updated, ${updated} total, 0 over 60 min${left}\n`, stderr: '' };
    },
  });
  return { root, calls, result };
}

test('the commute step runs from the data root', { skip }, (t) => {
  const { root, calls } = run(t, 'commute https://example.com/router-jobs/1: address not found');
  assert.equal(calls.length, 3, 'a failed row alone does not stop the repeats');
  assert.equal(calls[0].cwd, root);
  assert.ok(path.isAbsolute(calls[0].script));
});

for (const failure of ['Nominatim 429', 'router 503']) {
  test(`a pass that reports ${failure} is not repeated`, { skip }, (t) => {
    const { calls, result } = run(t, `commute https://example.com/1: ${failure}`);
    assert.equal(calls.length, 1);
    assert.match(result.message || '', /commute/);
  });
}

test('a pass that stores no row is not repeated', { skip }, (t) => {
  const { calls, result } = run(t, 'commute https://example.com/1: Nominatim 503', 0);
  assert.equal(calls.length, 1);
  assert.match(result.message || '', /commute/);
});

function laneRun(t) {
  const seen = [];
  const { root, calls } = run(t, '', 1, (dir) => {
    const data = path.join(dir, 'data');
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, 'pipeline.md'), 'default');
    fs.writeFileSync(path.join(data, 'scan-history.tsv'), 'default history');
    fs.writeFileSync(path.join(data, 'lane.md'), 'lane');
    fs.writeFileSync(path.join(data, 'history.tsv'), 'lane history');
    return {
      CAREER_OPS_PIPELINE: path.relative(ROOT, path.join(data, 'lane.md')),
      CAREER_OPS_SCAN_HISTORY: path.join(data, 'history.tsv'),
    };
  }, (cwd) => {
    const data = path.join(cwd, 'data');
    seen.push(['pipeline.md', 'scan-history.tsv'].map(file => fs.readFileSync(path.join(data, file), 'utf8')));
    fs.writeFileSync(path.join(data, 'commute.tsv'), 'updated');
  });
  assert.deepEqual(seen, Array(3).fill(['lane', 'lane history']));
  assert.equal(fs.readFileSync(path.join(root, 'data', 'commute.tsv'), 'utf8'), 'updated');
  assert.equal(fs.existsSync(calls[0].cwd), false);
}

test('commute reads the scan lane and history under its fixed filenames', { skip }, laneRun);

// Windows without Developer Mode refuses file and directory symlinks, not junctions.
test('a lane run needs no symlink privilege', { skip }, (t) => {
  const symlink = fs.symlinkSync;
  t.mock.method(fs, 'symlinkSync', (target, link, type) => {
    if (type !== 'junction') throw Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' });
    return symlink(target, link, type);
  });
  laneRun(t);
});

for (const name of ['commute.tsv', '.geocode-cache.json']) {
  test(`a manual change to ${name} stops commute copy-back`, { skip }, (t) => {
    let live, first = true;
    const { calls, result } = run(t, '', 1, (root) => {
      live = path.join(root, 'data', name);
      fs.mkdirSync(path.dirname(live));
      if (name === 'commute.tsv') fs.writeFileSync(live, 'original');
      return { CAREER_OPS_PIPELINE: path.join(root, 'data', 'lane.md') };
    }, (cwd) => {
      if (first) fs.writeFileSync(live, 'manual');
      first = false;
      fs.writeFileSync(path.join(cwd, 'data', name), 'scheduled');
    });
    assert.equal(fs.readFileSync(live, 'utf8'), 'manual');
    assert.equal(calls.length, 1);
    assert.match(result.message, /Follow-up step failed: commute/);
  });
}

test('copy-back leaves live files alone while a manual ingest holds the lock', { skip }, (t) => {
  let liveRoot;
  const { calls, result } = run(t, '', 1, (root) => {
    liveRoot = root;
    fs.mkdirSync(path.join(root, 'data'));
    return { CAREER_OPS_PIPELINE: path.join(root, 'data', 'lane.md') };
  }, (cwd) => {
    const lock = lockCommute(liveRoot);
    t.after(() => lock.release());
    fs.writeFileSync(path.join(cwd, 'data', 'commute.tsv'), 'scheduled');
  });
  assert.equal(calls.length, 1);
  assert.match(result.message, /Follow-up step failed: commute/);
  assert.equal(fs.existsSync(path.join(liveRoot, 'data', 'commute.tsv')), false);
});
