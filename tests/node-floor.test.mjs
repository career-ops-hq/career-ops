// tests/node-floor.test.mjs
//
// The project's Node floor (lib/node-floor.mjs) and every place that restates
// it. The floor was declared as 18 for months after CI stopped running 18: a
// Renovate bump moved the "Node 18" syntax step to 24 (647ab019) and nothing
// noticed, so `engines` promised compatibility no job checked (#4801). It was
// also wrong on its own terms: doctor passed 22.5–22.12, where node:sqlite still
// needs --experimental-sqlite and tracker.mjs's plain import fails. Later the
// floor sat at 22.13 while undici 8 required 22.19, and CI ran the suite only
// on Node 24, so nothing caught it.
//
// These pin the verdict (whose failing branch can't be reached through doctor on
// a machine running a current Node) and make each restatement fail loudly if it
// drifts from NODE_MIN.

import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import { pass, fail, ROOT } from './helpers.mjs';
import { nodeFloor, NODE_MIN, NODE_MIN_23, NODE_ENGINES } from '../lib/node-floor.mjs';

console.log('\n🔎 Node floor (one number, every restatement in step)');

const ok = (cond, msg) => (cond ? pass(msg) : fail(msg));
const floor = NODE_MIN.split('.').slice(0, 2).join('.');

// ── The verdict ──────────────────────────────────────────────────────
{
  ok(NODE_MIN === '22.19.0', 'the floor is 22.19.0, the first 22.x that undici 8 supports');

  for (const v of ['18.20.4', '20.19.0', '22.5.0', '22.12.0', '22.13.0', '22.18.0', '21.7.3']) {
    const r = nodeFloor(v);
    ok(r.pass === false, `Node ${v} fails the floor`);
    ok(r.label.includes(v) && r.label.includes(floor), `  and its label names both ${v} and ${floor}`);
    ok(Array.isArray(r.fix) && r.fix.length >= 1, '  and it offers a fix');
  }

  // 23.x unflagged node:sqlite only in 23.4.0, so 23.0–23.3 fail even though
  // they sort above 22.19.
  ok(NODE_MIN_23 === '23.4.0', 'the 23.x floor is 23.4.0, where node:sqlite lost its flag on that line');
  for (const v of ['23.0.0', '23.3.0']) {
    const r = nodeFloor(v);
    ok(r.pass === false, `Node ${v} fails the floor`);
    ok(r.label.includes(v) && r.label.includes('23.4'), `  and its label names both ${v} and 23.4`);
    ok(Array.isArray(r.fix) && r.fix.length >= 1, '  and it offers a fix');
  }

  // 22.5–22.12 is the range doctor used to pass while tracker.mjs could not
  // import node:sqlite there. It must stay a failure, not a warning.
  ok(nodeFloor('22.12.9').warn !== true, '22.12 is a hard failure, not a warning');

  for (const v of ['22.19.0', '22.19.1', '22.20.0', '23.4.0', '23.11.1', '24.11.0', '26.10.0', 'v24.1.0']) {
    ok(nodeFloor(v).pass === true, `Node ${v} passes the floor`);
  }

  for (const junk of ['', 'unknown', undefined, '22', '22.20.foo', '22.19.abc', '22.19.0.', '22.19.0.1', 'vv22.20.0', `${'9'.repeat(400)}.0.0`, `22.${'9'.repeat(400)}`]) {
    const r = nodeFloor(junk);
    ok(r.pass === false && /^Could not read/.test(r.label), `an unreadable version (${JSON.stringify(junk)}) fails closed instead of passing`);
  }

  const buildMeta = nodeFloor('22.19.0+win-x64');
  ok(buildMeta.pass === true && buildMeta.label === `Node.js >= ${floor} (v22.19.0+win-x64)`,
    'build metadata with a hyphen is not treated as a pre-release');

  const preWithBuild = nodeFloor('22.19.0-rc.1+win-x64');
  ok(preWithBuild.pass === false && /pre-release/.test(preWithBuild.label),
    'a pre-release with build metadata is still flagged as a pre-release');

  ok(nodeFloor('v22.20.0').label === `Node.js >= ${floor} (v22.20.0)`, 'v-prefixed pass label does not double the v');
  ok(nodeFloor('v24.1.0').label === `Node.js >= ${floor} (v24.1.0)`, 'v24.1.0 pass label does not double the v');
  ok(nodeFloor('v22.12.0').label === `Node.js >= ${floor} required (found v22.12.0)`, 'v-prefixed fail label does not double the v');
}

// ── Every restatement matches ────────────────────────────────────────
{
  const engines = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8')).engines?.node;
  for (const rel of ['package.json', 'scaffolder/package.json']) {
    const got = engines(rel);
    ok(got === NODE_ENGINES, `${rel} engines.node is "${NODE_ENGINES}" (found ${JSON.stringify(got)})`);
  }

  // web/ kept its own ">=22.6.0" for weeks after #4801 raised the floor, because
  // nothing here checked it. It states the full NODE_ENGINES range, 23.0–23.3
  // gap included; tests/web-test-layout.test.mjs (#2360) parses that union to
  // prove its glob-discovery floor (#5929).
  const webGot = engines('web/package.json');
  ok(webGot === NODE_ENGINES, `web/package.json engines.node is "${NODE_ENGINES}" (found ${JSON.stringify(webGot)})`);

  // The lockfile's root entry restates engines too. Only `npm install`
  // regenerates it, so a hand edit to web/package.json can leave it behind.
  const lock = JSON.parse(readFileSync(join(ROOT, 'web', 'package-lock.json'), 'utf8'));
  const lockGot = lock.packages?.['']?.engines?.node;
  ok(lockGot === NODE_ENGINES, `web/package-lock.json root engines.node is "${NODE_ENGINES}" (found ${JSON.stringify(lockGot)})`);

  // The CI floor steps. Exact match: a bare major ('22') resolves to the newest
  // 22.x, so it would run without testing the floor.
  const wf = readFileSync(join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8');
  const steps = [...wf.matchAll(/- name: Set up the Node floor[^\n]*\n(?:[^\n]*\n){0,3}?\s*node-version:\s*'([^']+)'/g)];
  ok(steps.length > 0, 'test.yml has a "Set up the Node floor" step with a node-version');
  for (const step of steps) ok(step[1] === floor, `test.yml's floor step runs Node '${floor}' (found '${step[1]}')`);

  // Ubuntu's shard 2 runs the suite on the floor, not just lint: its matrix
  // entry skips the Node 24 step, so the floor set up before it stays active.
  const { strategy, steps: legSteps } = load(wf).jobs['suite-ubuntu'];
  const setups = legSteps.filter((s) => String(s.uses).startsWith('actions/setup-node@'));
  ok(JSON.stringify(strategy.matrix.include) === '[{"shard":2,"node_floor":true}]', 'only Ubuntu shard 2 is marked node_floor');
  ok(setups.length === 2 && setups[0].with['node-version'] === floor && setups[0].if === undefined,
    `every Ubuntu shard starts on Node '${floor}'`);
  ok(setups[1]?.with['node-version'] === '24' && setups[1].if === '${{ !matrix.node_floor }}',
    'a node_floor shard skips the move to Node 24');
  ok(legSteps.indexOf(setups[1]) < legSteps.findIndex((s) => String(s.run).startsWith('node test-all.mjs')),
    'the suite runs after the Node setup steps');
}
