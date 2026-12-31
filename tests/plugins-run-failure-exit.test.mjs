import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkNodeModules } from './helpers.mjs';

// A plugin run that throws was reported as "0 found, 0 new" and exit 0.
// An agent treating that as an empty inbox never sees the bad setting.
//
// `plugins.mjs run` pins plugins.lock beside the checkout it is started from,
// and a local plugin has to live in that checkout's plugins.local/. The
// data-root guard fingerprints both. This test copies plugins.mjs and its
// imports into a temp checkout and runs there, the same way
// plugins-remove-id-guard.test.mjs does. The real checkout is not the write target.

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function importClosure(entry) {
  const seen = new Set();
  const queue = [entry];
  const spec = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    if (!existsSync(file)) continue;
    seen.add(file);
    let src;
    try { src = readFileSync(file, 'utf8'); } catch { continue; }
    for (const m of src.matchAll(spec)) {
      const s = m[1];
      if (!s.startsWith('.')) continue;
      queue.push(join(dirname(file), s));
    }
  }
  return [...seen];
}

const DATA_FILES = ['tracker-aliases.json'];

function disposableCheckout() {
  const checkout = mkdtempSync(join(tmpdir(), 'plugin-run-fail-checkout-'));
  for (const file of importClosure(join(ROOT, 'plugins.mjs'))) {
    const rel = relative(ROOT, file);
    if (rel.startsWith('..')) continue;
    const dest = join(checkout, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(file, dest);
  }
  for (const name of DATA_FILES) {
    cpSync(join(ROOT, name), join(checkout, name));
  }
  const linkReason = linkNodeModules(checkout, ROOT);
  if (linkReason) throw new Error(`linkNodeModules could not give the fixture a dependency tree: ${linkReason}`);

  return checkout;
}

function dataRoot(indexCode = null, hooks = ['ingest'], manifest = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fixture-run-'));
  mkdirSync(join(root, 'config'), { recursive: true });
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), '# Applications\n');
  writeFileSync(join(root, 'data', 'pipeline.md'), '# Pipeline\n');

  const plugin = join(root, 'plugins.local', 'fixture-run');
  mkdirSync(plugin, { recursive: true });
  writeFileSync(join(plugin, 'manifest.json'), JSON.stringify({
    id: 'fixture-run',
    name: 'Fixture run',
    version: '0.0.0',
    apiVersion: 1,
    description: 'Throws unless settings.mode is list.',
    hooks,
    requiredEnv: [],
    allowedHosts: [],
    humanInTheLoop: true,
    entry: 'index.mjs',
    ...manifest,
  }));
  const code = indexCode || `export default { async ingest(ctx) {
  if (ctx.settings?.mode !== 'list') {
    throw new Error('settings.mode must be list. Set plugins.fixture-run.mode: list in config/plugins.yml.');
  }
  return [];
}};
`;
  writeFileSync(join(plugin, 'index.mjs'), code);
  return root;
}

function run(checkout, root, args = []) {
  return spawnSync(process.execPath, [join(checkout, 'plugins.mjs'), 'run', 'fixture-run', ...args], {
    cwd: checkout,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PIPELINE: '', NO_COLOR: '1' },
  });
}

function guardRealCheckout(t) {
  const lockPath = join(ROOT, 'plugins.lock');
  const lockBefore = existsSync(lockPath) ? readFileSync(lockPath) : null;
  const fixtureInRepo = join(ROOT, 'plugins.local', 'fixture-run');
  const fixtureExisted = existsSync(fixtureInRepo);
  t.after(() => {
    assert.equal(existsSync(fixtureInRepo), fixtureExisted, 'the fixture must not change in the real checkout');
    const lockAfter = existsSync(lockPath) ? readFileSync(lockPath) : null;
    assert.deepEqual(lockAfter, lockBefore, 'plugins.lock in the real checkout must be unchanged');
  });
}

test('a plugin run that rejects its settings exits 1 and does not claim zero jobs', (t) => {
  guardRealCheckout(t);
  const checkout = disposableCheckout();
  t.after(() => rmSync(checkout, { recursive: true, force: true }));

  const bad = dataRoot();
  t.after(() => rmSync(bad, { recursive: true, force: true }));
  writeFileSync(join(bad, 'config', 'plugins.yml'), 'plugins:\n  fixture-run:\n    enabled: true\n    mode: nope\n');
  const failed = run(checkout, bad);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /settings\.mode must be list/);
  assert.match(failed.stderr, /config\/plugins\.yml/);
  assert.match(failed.stderr, /^fixture-run ingest failed: .*settings\.mode must be list/m,
    'plugins.mjs names the plugin and hook on the same line as the error');
  assert.doesNotMatch(failed.stdout, /0 found/);

  const good = dataRoot();
  t.after(() => rmSync(good, { recursive: true, force: true }));
  writeFileSync(join(good, 'config', 'plugins.yml'), 'plugins:\n  fixture-run:\n    enabled: true\n    mode: list\n');
  const ok = run(checkout, good);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /0 found, 0 new/);
});

test('an enabled plugin whose hook does not load exits 1 and does not claim zero jobs', (t) => {
  guardRealCheckout(t);
  const checkout = disposableCheckout();
  t.after(() => rmSync(checkout, { recursive: true, force: true }));

  const root = dataRoot('export default { ingest: "not a function" };\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'config', 'plugins.yml'), 'plugins:\n  fixture-run:\n    enabled: true\n    mode: list\n');
  const failed = run(checkout, root);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /hook must be a function/);
  assert.match(failed.stderr, /did not run/);
  assert.doesNotMatch(failed.stdout, /0 found/);
});

test('an ingest hook that returns a non-array exits 1 and does not claim zero jobs', (t) => {
  guardRealCheckout(t);
  const checkout = disposableCheckout();
  t.after(() => rmSync(checkout, { recursive: true, force: true }));

  const root = dataRoot('export default { async ingest() { return { jobs: [] }; } };\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'config', 'plugins.yml'), 'plugins:\n  fixture-run:\n    enabled: true\n    mode: list\n');
  const failed = run(checkout, root);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /^fixture-run ingest failed: expected an array of jobs$/m);
  assert.doesNotMatch(failed.stdout, /0 found/);
});

test('ingest reports the jobs it appended, not one another scan added first', (t) => {
  guardRealCheckout(t);
  const checkout = disposableCheckout();
  t.after(() => rmSync(checkout, { recursive: true, force: true }));

  // The other scan writes at the moment this run takes the pipeline lock, after
  // it has decided what is new.
  const root = dataRoot(`import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
export default { async ingest() {
  const pipeline = join(process.env.CAREER_OPS_ROOT, 'data', 'pipeline.md');
  const mkdir = fs.mkdirSync;
  fs.mkdirSync = (path, ...rest) => {
    if (String(path).endsWith('pipeline.md.lock')) {
      fs.mkdirSync = mkdir;
      syncBuiltinESMExports();
      fs.appendFileSync(pipeline, '\\n- [ ] https://jobs.example.com/1 | Acme | Data Engineer\\n');
    }
    return mkdir(path, ...rest);
  };
  syncBuiltinESMExports();
  return [
    { title: 'Data Engineer', company: 'Acme', url: 'https://jobs.example.com/1' },
    { title: 'Platform Engineer', company: 'Globex', url: 'https://jobs.example.com/2' },
    { title: 'Software Engineer', company: 'Initech', url: 'https://[jobs.example.com/3' },
  ];
} };
`);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'config', 'plugins.yml'), 'plugins:\n  fixture-run:\n    enabled: true\n');
  const done = run(checkout, root);
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.match(done.stdout, /^→ Appended 1 to \S*pipeline\.md \(1 already there, 1 dropped: no safe http\(s\) URL\)\./m);
  const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
  for (const n of [1, 2]) assert.equal(pipeline.split(`https://jobs.example.com/${n} `).length, 2, pipeline);
});

// `file` cannot be locked, so it cannot be written.
function ingestOneJob(t, file) {
  guardRealCheckout(t);
  const checkout = disposableCheckout();
  t.after(() => rmSync(checkout, { recursive: true, force: true }));

  const root = dataRoot(`import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
export default { async ingest() {
  const mkdir = fs.mkdirSync;
  fs.mkdirSync = (path, ...rest) => {
    if (String(path).endsWith('${file}.lock')) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    return mkdir(path, ...rest);
  };
  syncBuiltinESMExports();
  return [{ title: 'Data Engineer', company: 'Acme', url: 'https://jobs.example.com/1' }];
} };
`, ['ingest'], { jobPostings: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'config', 'plugins.yml'), 'plugins:\n  fixture-run:\n    enabled: true\n');
  const done = run(checkout, root);
  return { done, pipeline: readFileSync(join(root, 'data', 'pipeline.md'), 'utf8') };
}

test('ingest reports the jobs it appended when only the scan history cannot be written', (t) => {
  const { done, pipeline } = ingestOneJob(t, 'scan-history.tsv');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.match(done.stdout, /^→ Appended 1 to \S*pipeline\.md\. /m);
  assert.match(done.stderr, /^⚠️ {2}could not save scan-history\.tsv: no space left$/m);
  assert.match(pipeline, /https:\/\/jobs\.example\.com\/1 /);
});

test('ingest still fails when the jobs themselves cannot be appended', (t) => {
  const { done, pipeline } = ingestOneJob(t, 'pipeline.md');
  assert.equal(done.status, 1, done.stdout + done.stderr);
  assert.match(done.stderr, /no space left/);
  assert.doesNotMatch(done.stdout, /Appended/);
  assert.equal(pipeline, '# Pipeline\n');
});

test('a dry run of notify or export does not say it sent or pushed anything', (t) => {
  guardRealCheckout(t);
  const checkout = disposableCheckout();
  t.after(() => rmSync(checkout, { recursive: true, force: true }));

  const root = dataRoot(`export default {
  async notify(ctx) { return { sent: !ctx.dryRun }; },
  async export(snapshot, ctx) { return { pushed: 2 }; },
};
`, ['notify', 'export']);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'config', 'plugins.yml'), 'plugins:\n  fixture-run:\n    enabled: true\n');

  const dryNotify = run(checkout, root, ['notify', 'hello', '--dry-run']);
  assert.equal(dryNotify.status, 0, dryNotify.stderr);
  assert.match(dryNotify.stdout, /^fixture-run notify: checked \(--dry-run: nothing sent\)\.$/m);
  assert.doesNotMatch(dryNotify.stdout, /notify: sent/);
  const notify = run(checkout, root, ['notify', 'hello']);
  assert.equal(notify.status, 0, notify.stderr);
  assert.match(notify.stdout, /^fixture-run notify: sent\.$/m);

  const dryExport = run(checkout, root, ['export', '--dry-run']);
  assert.equal(dryExport.status, 0, dryExport.stderr);
  assert.match(dryExport.stdout, /^fixture-run export: would push 2 record\(s\) \(--dry-run: nothing pushed\)\.$/m);
  const exported = run(checkout, root, ['export']);
  assert.equal(exported.status, 0, exported.stderr);
  assert.match(exported.stdout, /^fixture-run export: pushed 2 record\(s\)\.$/m);
});
