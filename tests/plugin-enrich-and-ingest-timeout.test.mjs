// The `enrich` hook (one posting URL in, facts about it out) and the manifest's
// `ingestTimeoutMs` opt-in (#4834).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NODE, ROOT, rmSync } from './helpers.mjs';
import { runHook, validateManifest } from '../plugins/_engine.mjs';

const ID = 'fixture-enrich';
const URL_ARG = 'https://jobs.example.com/View?ID=7&utm_source=x#apply';

/** A data root with one enabled local plugin. The lock is written beside it. */
function dataRoot(t, { hooks = ['enrich'], code, manifest = {} }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-enrich-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'plugins.local', ID);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'config', 'plugins.yml'), `plugins:\n  ${ID}: { enabled: true }\n`);
  writeFileSync(join(root, 'data', 'pipeline.md'), '# Pipeline\n');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    id: ID, apiVersion: 1, description: 'Fixture.', humanInTheLoop: true, hooks, ...manifest,
  }));
  writeFileSync(join(dir, 'index.mjs'), code);
  return root;
}

function run(root, ...args) {
  return spawnSync(NODE, [join(ROOT, 'plugins.mjs'), 'run', ID, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PIPELINE: '', NO_COLOR: '1' },
  });
}

test('enrich passes the URL on untouched, prints the facts and writes no pipeline row', (t) => {
  const root = dataRoot(t, { code: 'export default { enrich: async (url) => ({ url, min: 40 }) };\n' });
  const r = run(root, 'enrich', URL_ARG);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(`${ID} enrich: {"url":"${URL_ARG}","min":40}\n`), r.stdout);
  assert.equal(readFileSync(join(root, 'data', 'pipeline.md'), 'utf8'), '# Pipeline\n');
});

test('enrich reports null, a dry run and a failure as different outcomes', (t) => {
  const cases = [
    { name: 'null', body: 'return null;', status: 0, line: `${ID} enrich: nothing known for this posting.` },
    { name: 'facts on a dry run', body: 'return { dry: ctx.dryRun };', args: ['--dry-run'], status: 0, line: `${ID} enrich: {"dry":true} (--dry-run)` },
    { name: 'null on a dry run', body: 'return null;', args: ['--dry-run'], status: 0, line: `${ID} enrich: no result (--dry-run).` },
    { name: 'a thrown error', body: 'throw new Error("router is down");', status: 1, line: `${ID} enrich failed: router is down` },
    { name: 'a job list', body: 'return [];', status: 1, line: `${ID} enrich failed: expected an object of facts or null` },
    { name: 'no return value', body: '', status: 1, line: `${ID} enrich failed: expected an object of facts or null` },
    { name: 'a string', body: 'return "40 min";', status: 1, line: `${ID} enrich failed: expected an object of facts or null` },
    { name: 'a Map, which JSON would print as {}', body: 'return new Map([["min", 40]]);', status: 1, line: `${ID} enrich failed: expected an object of facts or null` },
    { name: 'a toJSON that returns a list', body: 'return { toJSON: () => [1] };', status: 1, line: `${ID} enrich failed: expected an object of facts or null` },
    { name: 'a toJSON that returns null', body: 'return { toJSON: () => null };', status: 1, line: `${ID} enrich failed: expected an object of facts or null` },
    { name: 'a toJSON that returns nothing', body: 'return { toJSON: () => undefined };', status: 1, line: `${ID} enrich failed: expected an object of facts or null` },
    { name: 'a toJSON that returns a string', body: 'return { toJSON: () => "{}" };', status: 1, line: `${ID} enrich failed: expected an object of facts or null` },
    { name: 'facts JSON cannot hold', body: 'return { min: 40n };', status: 1, line: `${ID} enrich failed: ` },
  ];
  for (const c of cases) {
    const root = dataRoot(t, { code: `export default { enrich: async (url, ctx) => { ${c.body} } };\n` });
    const r = run(root, 'enrich', URL_ARG, ...(c.args || []));
    assert.equal(r.status, c.status, `${c.name}: ${r.stdout}${r.stderr}`);
    const lines = (c.status === 0 ? r.stdout : r.stderr).split('\n');
    assert.ok(lines.some(l => (c.line.endsWith(': ') ? l.startsWith(c.line) : l === c.line)), `${c.name}: ${r.stdout}${r.stderr}`);
  }
});

test('enrich refuses anything but exactly one web address, before the plugin runs', (t) => {
  const root = dataRoot(t, { code: 'export default { enrich: async () => ({ ran: true }) };\n' });
  for (const args of [[], [URL_ARG, URL_ARG], ['Acme'], ['file:///etc/passwd'], ['https://'], [`${URL_ARG} ${URL_ARG}`]]) {
    const r = run(root, 'enrich', ...args);
    assert.equal(r.status, 1, `${JSON.stringify(args)}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /^enrich needs exactly one posting URL: node plugins\.mjs run fixture-enrich enrich "<url>"$/m);
    assert.doesNotMatch(r.stdout, /ran/);
  }
});

test('enrich is text for a plugin whose only hook takes text, and an error for the rest', (t) => {
  const code = `const ran = (kind, result) => async (arg) => { console.log('RAN ' + kind + ' ' + (arg?.message ?? arg)); return result; };
export default { search: ran('search', []), notify: ran('notify'), ingest: ran('ingest', []), export: ran('export', { pushed: 0 }) };\n`;
  const cases = [
    { hooks: ['search'], args: ['enrich'], ran: 'RAN search enrich' },
    { hooks: ['search'], args: ['enrich', 'data'], ran: 'RAN search enrich data' },
    { hooks: ['search'], args: ['search', 'enrich'], ran: 'RAN search enrich' },
    { hooks: ['notify'], args: ['enrich'], ran: 'RAN notify enrich' },
    { hooks: ['ingest'], args: ['enrich', URL_ARG], refused: 'enrich' },
    { hooks: ['export'], args: ['enrich', URL_ARG], refused: 'enrich' },
    { hooks: ['search', 'export'], args: ['enrich', URL_ARG], refused: 'enrich' },
    { hooks: ['ingest'], args: ['export'], refused: 'export' },
    { hooks: ['search'], args: ['export'], refused: 'export' },
  ];
  for (const { hooks, args, ran, refused } of cases) {
    const r = run(dataRoot(t, { hooks, code }), ...args);
    const label = `[${hooks}] ${args.join(' ')}: ${r.stdout}${r.stderr}`;
    assert.equal(r.status, refused ? 1 : 0, label);
    if (refused) {
      assert.match(r.stderr, new RegExp(`does not expose a "${refused}" hook`), label);
      assert.doesNotMatch(r.stdout, /RAN/, label);
    } else assert.ok(r.stdout.split('\n').includes(ran), label);
  }
});

test('ingestTimeoutMs must be a whole number from 15000 to 120000', (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  const load = (extra) => validateManifest({
    id: ID, apiVersion: 1, description: 'Fixture.', humanInTheLoop: true, hooks: ['ingest'], ...extra,
  }, tmpdir(), ID);

  for (const ms of [15_000, 60_000, 120_000]) assert.equal(load({ ingestTimeoutMs: ms })?.ingestTimeoutMs, ms);
  assert.ok(load({}), 'the field is optional');
  assert.ok(load({ hooks: ['enrich'], ingestTimeoutMs: 5 }), 'it is ignored without an ingest hook');
  assert.deepEqual(warnings, []);

  for (const bad of [14_999, 120_001, 0, -1, 15_000.5, '60000', 'soon', null, true]) {
    warnings.length = 0;
    assert.equal(load({ ingestTimeoutMs: bad }), null, JSON.stringify(bad));
    assert.match(warnings.join('\n'), /ingestTimeoutMs must be a whole number from 15000 to 120000/);
  }
});

test('runHook gives ingest the opted-in time, and every other case what it had', async (t) => {
  // The hook never settles, so only the timeout can end it. It says when it has
  // been called: the timer exists from then on and the fake clock can move.
  const stuck = 'async () => { globalThis.__fixtureHookCalled(); return new Promise(() => {}); }';
  const code = `export default { ingest: ${stuck}, enrich: ${stuck} };\n`;
  t.after(() => { delete globalThis.__fixtureHookCalled; });
  t.mock.method(console, 'warn', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const cases = [
    { name: 'no opt-in', kind: 'ingest', limit: 15_000 },
    { name: 'opt-in', kind: 'ingest', declared: 120_000, limit: 120_000 },
    { name: 'opt-in, other hook', kind: 'enrich', declared: 120_000, limit: 15_000 },
    { name: 'the caller sets a limit', kind: 'ingest', declared: 120_000, timeoutMs: 20_000, limit: 20_000 },
  ];
  for (const { name, kind, declared, timeoutMs, limit } of cases) {
    const root = dataRoot(t, { hooks: ['ingest', 'enrich'], code, manifest: { ingestTimeoutMs: declared } });
    const called = new Promise((resolve) => { globalThis.__fixtureHookCalled = resolve; });
    let settled = false;
    const pending = runHook(kind, URL_ARG, { root: ROOT, dataRoot: root, pluginId: ID, timeoutMs })
      .finally(() => { settled = true; });
    await called;
    t.mock.timers.tick(limit - 1);
    await new Promise(setImmediate);
    assert.equal(settled, false, `${name}: stopped before ${limit} ms`);
    t.mock.timers.tick(1);
    await new Promise(setImmediate);
    assert.equal(settled, true, `${name}: still waiting after ${limit} ms`);
    assert.deepEqual(await pending, [{ id: ID, ok: false, error: `timed out after ${limit}ms` }], name);
  }
});
