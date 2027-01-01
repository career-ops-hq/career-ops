// tests/web-lane-paths-parity.test.mjs — web/src/lib/core/lane-paths.mjs keeps
// the contract of path-resolver.mjs's resolvePipelinePath, scanHistoryPath and
// followupsPath (#9088).
//
// The web cannot import the core module (Turbopack's root is pinned to web/), so
// it carries a mirror, and a mirror is what drifts. The core runs in a child
// started from the code root, the cwd every core script the web spawns has; the
// mirror runs here with CAREER_OPS_CODE_ROOT naming that same folder. Lives in
// the root suite for the reason web-profile-path-parity.test.mjs gives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE } from './helpers.mjs';

const MIRROR = join(ROOT, 'web', 'src', 'lib', 'core', 'lane-paths.mjs');
const NO_WEB = !existsSync(join(ROOT, 'web', 'src')) && 'no web/ in this checkout';
const LANE_VARS = ['CAREER_OPS_PIPELINE', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_FOLLOWUPS', 'CAREER_OPS_TRACKER'];

function core(code, root, env) {
  const script = `import { resolvePipelinePath, scanHistoryPath, followupsPath } from ${JSON.stringify(pathToFileURL(join(ROOT, 'path-resolver.mjs')).href)};
const r = ${JSON.stringify(root)};
console.log(JSON.stringify({ pipeline: resolvePipelinePath(r), scanHistory: scanHistoryPath(r), followups: followupsPath(r) }));`;
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')));
  const r = spawnSync(NODE, ['--input-type=module', '-e', script], { cwd: code, encoding: 'utf8', env: { ...base, CAREER_OPS_ROOT: root, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

async function mirror(code, root, env) {
  const { pipelinePath, scanHistoryPath, followupsPath } = await import(pathToFileURL(MIRROR).href);
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith('CAREER_OPS_')) delete process.env[k];
  Object.assign(process.env, { CAREER_OPS_ROOT: root, CAREER_OPS_CODE_ROOT: code }, env);
  try {
    return { pipeline: pipelinePath(root), scanHistory: scanHistoryPath(root), followups: followupsPath(root) };
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

test('the web lane-path mirror resolves every lane the way the core does', { skip: NO_WEB }, async () => {
  assert.ok(existsSync(MIRROR), 'web/src/lib/core/lane-paths.mjs is missing');
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'web-lane-parity-')));
  try {
    const root = join(base, 'root');
    const legacyRoot = join(base, 'legacy');
    const code = join(base, 'code');
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(legacyRoot);
    mkdirSync(code);
    writeFileSync(join(legacyRoot, 'pipeline.md'), '## Pending\n');
    const tracker = join(base, 'elsewhere', 'applications.md');
    mkdirSync(join(base, 'elsewhere'));
    writeFileSync(tracker, '# Applications Tracker\n');

    const cases = [
      ['no lane set', root, {}],
      ['a legacy root/pipeline.md', legacyRoot, {}],
      ['absolute lanes', root, Object.fromEntries(LANE_VARS.slice(0, 3).map((k, i) => [k, join(base, 'lanes', `f${i}`)]))],
      ['relative lanes', root, { CAREER_OPS_PIPELINE: 'lanes/p.md', CAREER_OPS_SCAN_HISTORY: 'lanes/h.tsv', CAREER_OPS_FOLLOWUPS: 'lanes/f.md' }],
      ['lanes with surrounding whitespace', root, { CAREER_OPS_PIPELINE: '  lanes/p.md\n', CAREER_OPS_SCAN_HISTORY: '\tlanes/h.tsv ', CAREER_OPS_FOLLOWUPS: ' lanes/f.md ' }],
      ['blank lanes', root, { CAREER_OPS_PIPELINE: ' ', CAREER_OPS_SCAN_HISTORY: '\t', CAREER_OPS_FOLLOWUPS: ' \n', CAREER_OPS_TRACKER: ' ' }],
      ['a moved tracker', root, { CAREER_OPS_TRACKER: tracker }],
      ['a moved tracker and a follow-ups lane', root, { CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: 'lanes/f.md' }],
    ];
    for (const [label, r, env] of cases) {
      assert.deepEqual(await mirror(code, r, env), core(code, r, env), label);
    }

    // The contract itself, so the two cannot drift together.
    assert.deepEqual(core(code, root, { CAREER_OPS_TRACKER: tracker }).followups, join(base, 'elsewhere', 'follow-ups.md'));
    assert.deepEqual(core(code, root, { CAREER_OPS_SCAN_HISTORY: 'lanes/h.tsv' }).scanHistory, join(code, 'lanes', 'h.tsv'));
    assert.deepEqual(core(code, legacyRoot, {}).pipeline, join(legacyRoot, 'pipeline.md'));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
