// A do-not-apply list that is there but cannot be read is not "no list".
//
// Every reader asked existsSync first, which also answers false for a list in a
// folder that cannot be opened and for a link whose target is gone. The run
// then let every listed company through without a word.
//
// The broken link is a junction, which Windows creates without extra rights
// (other systems ignore the type), and the closed folder is a read that fails
// on purpose, because folder mode 000 does nothing on Windows or for root.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { resolveBlocklistPath } from '../lib/blocklist-path.mjs';
import { run as pickEmployers } from '../employers-pick.mjs';
import { loadBlacklist } from '../scan.mjs';

const LIST = '| Company | Since | Scope | Reason |\n|---|---|---|---|\n| Fabrikam | 2026-01-15 | company | Rescinded an offer |\n';

function dataRoot(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'cops-blocklist-unreadable-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(join(root, 'data'));
  return root;
}

function brokenLink(root, name = 'blacklist.md') {
  const path = join(root, 'data', name);
  fs.symlinkSync(join(root, 'gone'), path, 'junction');
  return path;
}

test('nothing at the path still means no list, and a link to a real list is read', (t) => {
  const root = dataRoot(t);
  assert.equal(loadBlacklist(join(root, 'data', 'blacklist.md')).size, 0);
  assert.equal(loadBlacklist(join(root, 'no-such-folder', 'list.md')).size, 0);
  // A link to the folder, not to the file: a junction can only name a folder.
  fs.mkdirSync(join(root, 'lists'));
  fs.writeFileSync(join(root, 'lists', 'mine.md'), LIST);
  fs.symlinkSync(join(root, 'lists'), join(root, 'linked'), 'junction');
  assert.equal(loadBlacklist(join(root, 'linked', 'mine.md')).size, 1);
});

test('a link whose target is gone is an error, not an empty list', (t) => {
  const path = brokenLink(dataRoot(t));
  assert.throws(() => loadBlacklist(path), (err) => {
    assert.ok(err.message.includes(path), err.message);
    assert.match(err.message, /cannot be read: it is a link to a file that does not exist$/);
    return true;
  });
});

test('a broken data/blocklist.md is not passed over for the old name', (t) => {
  const root = dataRoot(t);
  const path = brokenLink(root, 'blocklist.md');
  assert.equal(resolveBlocklistPath(root, { env: {} }), path);
  fs.writeFileSync(join(root, 'data', 'blacklist.md'), LIST);
  assert.equal(resolveBlocklistPath(root, { env: {} }), path);
});

test('a list in a folder that cannot be opened is an error, not an empty list', (t) => {
  const path = join(dataRoot(t), 'data', 'blacklist.md');
  fs.writeFileSync(path, LIST);
  const denied = (real) => function (p, ...rest) {
    if (p === path) throw Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: 'EACCES' });
    return Reflect.apply(real, this, [p, ...rest]);
  };
  const { existsSync } = fs;
  const mocks = [
    t.mock.method(fs, 'readFileSync', denied(fs.readFileSync)),
    t.mock.method(fs, 'existsSync', (p) => (p === path ? false : existsSync(p))),
  ];
  syncBuiltinESMExports();
  try {
    assert.throws(() => loadBlacklist(path), /cannot be read: EACCES: permission denied$/);
  } finally {
    for (const m of mocks) m.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(loadBlacklist(path).size, 1, 'the list itself is fine');
});

test('the same with a folder that is really closed', {
  skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'folder mode 000 does not stop this user' : false,
}, (t) => {
  const root = dataRoot(t);
  const closed = join(root, 'closed');
  fs.mkdirSync(closed);
  fs.writeFileSync(join(closed, 'list.md'), LIST);
  fs.chmodSync(closed, 0o000);
  try {
    assert.throws(() => loadBlacklist(join(closed, 'list.md')), /cannot be read: EACCES/);
  } finally { fs.chmodSync(closed, 0o700); }
});

// ── What a run does with it ─────────────────────────────────────────────────

const PIPELINE = '# Pipeline\n\n## Pending\n\n- [ ] https://jobs.example.test/1 | Fabrikam | Senior Engineer | Remote\n\n## Processed\n\n';

function runScript(root, script, args) {
  fs.writeFileSync(join(root, 'portals.yml'), 'title_filter:\n  positive: ["Engineer"]\ntracked_companies: []\n');
  fs.writeFileSync(join(root, 'data', 'pipeline.md'), PIPELINE);
  fs.writeFileSync(join(root, 'data', 'scan-history.tsv'), 'https://jobs.example.test/1\t2026-01-01\ttest\tSenior Engineer\tFabrikam\tadded\n');
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  for (const name of Object.keys(env)) if (name.startsWith('CAREER_OPS_') && name !== 'CAREER_OPS_ROOT') delete env[name];
  return spawnSync(process.execPath, [join(ROOT, script), ...args], { cwd: root, env, encoding: 'utf-8', timeout: 60_000 });
}

for (const [script, ...args] of [
  ['scan.mjs'],
  ['discover-new-companies.mjs', '--min-rows', '1'],
  ['reconcile-pipeline.mjs', '--refilter'],
  ['openrouter-runner.mjs', 'scan'],
]) {
  test(`${script} stops, names the list and saves nothing`, (t) => {
    const root = dataRoot(t);
    const path = brokenLink(root);
    const r = runScript(root, script, args);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.ok(r.stderr.includes(`your do-not-apply list ${path} cannot be read`), describeSpawn(r));
    assert.doesNotMatch(r.stderr, /^\s+at /m, 'a stack trace instead of one line');
    assert.equal(fs.readFileSync(join(root, 'data', 'pipeline.md'), 'utf-8'), PIPELINE);
  });
}

test('employers-pick.mjs --write leaves portals.yml as it was', async (t) => {
  const root = dataRoot(t);
  const portalsPath = join(root, 'portals.yml');
  const boardsDir = join(root, 'boards');
  const portals = 'tracked_companies:\n  - name: Contoso\n    careers_url: https://careers.example.test/contoso\n';
  fs.writeFileSync(portalsPath, portals);
  fs.mkdirSync(boardsDir);
  fs.writeFileSync(join(boardsDir, 'greenhouse.jsonl'), `${JSON.stringify({
    ats: 'greenhouse', board: 'fabrikam', careers_url: 'https://job-boards.greenhouse.io/fabrikam', name: 'Fabrikam',
    region: 'us', source: 'community', contribution: '2026-01-01-test', added: '2026-01-01',
  })}\n`);
  const blacklistPath = brokenLink(root);
  const r = await pickEmployers(['--name', 'Fabrikam', '--write'], { boardsDir, portalsPath, blacklistPath });
  assert.equal(r.code, 1, JSON.stringify(r));
  assert.ok(r.stderr.startsWith(`Error: your do-not-apply list ${blacklistPath} cannot be read`), r.stderr);
  assert.equal(fs.readFileSync(portalsPath, 'utf-8'), portals);
});
