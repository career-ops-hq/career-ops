import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CAPTURE_REGISTER = fileURLToPath(new URL('./fixtures/cover-pdf-capture-register.mjs', import.meta.url));

function runCover(flags, extraEnv = {}, { cv = 'Avery Quinn builds ledger services.\n', opening = 'Opening line.', trackerCv, trackerPolicy = {}, policy = {}, defaultOutput = false, pluginWorkspace = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-cover-flags-'));
  mkdirSync(join(dir, 'output'));
  writeFileSync(join(dir, 'cv.md'), cv);
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'cv-facts.json'), JSON.stringify(policy));
  let tracker = '';
  if (trackerCv !== undefined) {
    const workspace = pluginWorkspace ? join(dir, '.claude', 'plugins', 'cache', 'cover') : join(dir, 'workspace');
    mkdirSync(join(workspace, 'data'), { recursive: true });
    mkdirSync(join(workspace, 'config'));
    tracker = join(workspace, 'data', 'applications.md');
    writeFileSync(tracker, '# Applications\n');
    writeFileSync(join(workspace, 'cv.md'), trackerCv);
    writeFileSync(join(workspace, 'config', 'cv-facts.json'), JSON.stringify(trackerPolicy));
    mkdirSync(join(workspace, 'reports'));
    writeFileSync(join(workspace, 'reports', '042-beta-2026-12-29.md'), '# Beta\n');
    mkdirSync(join(dir, 'reports'));
    writeFileSync(join(dir, 'reports', '042-alpha-2026-12-29.md'), '# Alpha\n');
  }
  const payloadPath = join(dir, 'payload.json');
  const capture = join(dir, 'capture.json');
  writeFileSync(payloadPath, JSON.stringify({
    candidate: { name: 'Avery Quinn', email: 'avery.quinn@example.com' },
    letter: { role_title: 'Engineer', opening, profile_intro: 'Profile intro.' },
    ...(defaultOutput ? {} : { output_path: 'output/letter.pdf' }),
  }));
  const res = spawnSync(process.execPath, [
    '--import', pathToFileURL(CAPTURE_REGISTER).href,
    join(ROOT, 'generate-cover-letter.mjs'),
    '--payload', payloadPath,
    ...flags,
  ], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 60_000,
    env: { ...process.env, CAREER_OPS_ROOT: dir, CLAUDE_CONFIG_DIR: join(dir, '.claude'), CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: tracker, COVER_PDF_CAPTURE: capture, ...extraEnv },
  });
  const captured = existsSync(capture) ? JSON.parse(readFileSync(capture, 'utf-8')) : null;
  const outputFiles = readdirSync(join(dir, 'output'));
  rmSync(dir, { recursive: true, force: true });
  return { ...res, captured, outputFiles, dir };
}

test('CLI: split workspace gates visibility and normalized policy against the data-root sources', () => {
  const cv = '## Projects\n### Pantry Jar\nTracks 3 sensors\n';
  const hidden = '## Projects\n### Pantry Jar\n<!-- visibility: hidden -->\nTracks 3 sensors\n';
  const ask = hidden.replace('hidden', 'ask');
  for (const [source, expected] of [[hidden, /hidden/i], [ask, /ask.first/i]]) {
    const result = runCover([], {}, { cv: source, trackerCv: cv, opening: 'Pantry Jar: Tracks 3 sensors' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, expected);
    assert.equal(result.captured, null);
  }
  for (const opening of ['self-starter', 'self–starter']) {
    const blocked = runCover([], {}, { cv, trackerCv: cv, opening, policy: { forbidden_phrases: ['self-starter'] } });
    assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
    assert.match(blocked.stderr, /forbidden.*self-starter|self-starter.*forbidden/i);
    assert.equal(blocked.captured, null);
  }
});

test('CLI: default split output uses the tracker report rather than a conflicting data-root report', () => {
  const result = runCover(['--report=42'], {}, { trackerCv: '', defaultOutput: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.captured, result.stderr);
  assert.match(result.captured.outputPath, /042-beta-cover-/);
  assert.ok(result.captured.outputPath.startsWith(join(result.dir, 'workspace', 'output')));
  assert.deepEqual(result.outputFiles, []);
});

test('CLI: plugin-install tracker destinations are refused before rendering', () => {
  const result = runCover([], {}, { trackerCv: '', pluginWorkspace: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /Cover output workspace points inside a Claude Code plugin install/);
  assert.equal(result.captured, null);
});

test('CLI: tracker-local policy does not override the candidate data-root policy', () => {
  const result = runCover([], {}, { trackerCv: '', opening: 'self-starter', trackerPolicy: { forbidden_phrases: ['self-starter'] } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.captured, result.stderr);
});

