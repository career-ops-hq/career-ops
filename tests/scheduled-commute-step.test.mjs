// The scheduled commute step runs the plugin from the data root, and stops
// repeating it when the plugin reports that a service is down.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { executeJob } from '../web/scripts/scheduled-jobs-runner.mjs';

const job = {
  id: '99999999-9999-4999-8999-999999999999',
  engine: 'full',
  filters: { positive: ['engineer'], blockHard: [], alwaysAllow: [] },
  pipeline: { commute: true, detectReposts: false, liveness: false, archivePostings: false, refresh: false },
};

function run(t, line) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'co-commute-step-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'portals.yml'), 'title_filter:\n  positive: [engineer]\n');
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'plugins.yml'), 'plugins:\n  commute:\n    enabled: true\n');
  const calls = [];
  const result = executeJob(root, job, {
    env: {},
    spawnFn: (_node, args, options) => {
      if (!args.includes('commute')) return { status: 0, stdout: JSON.stringify({ postingsKept: 0 }), stderr: '' };
      calls.push({ script: args[0], cwd: options.cwd });
      const left = calls.length < 3 ? ', 5 left: run again, WARNING 1 failed' : '';
      return { status: 0, stdout: `${line}\ncommute: 1 updated, 1 total, 0 over 60 min${left}\n`, stderr: '' };
    },
  });
  return { root, calls, result };
}

test('the commute step runs from the data root', (t) => {
  const { root, calls } = run(t, 'commute https://example.com/router-jobs/1: address not found');
  assert.equal(calls.length, 3, 'a failed row alone does not stop the repeats');
  assert.equal(calls[0].cwd, root);
  assert.ok(path.isAbsolute(calls[0].script));
});

for (const failure of ['Nominatim 429', 'router 503']) {
  test(`a pass that reports ${failure} is not repeated`, (t) => {
    const { calls, result } = run(t, `commute https://example.com/1: ${failure}`);
    assert.equal(calls.length, 1);
    assert.match(result.message || '', /commute/);
  });
}
