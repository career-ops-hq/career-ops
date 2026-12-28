import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CAPTURE_REGISTER = fileURLToPath(new URL('./fixtures/cover-pdf-capture-register.mjs', import.meta.url));

function runCover(flags, extraEnv = {}, { cv = 'Avery Quinn builds ledger services.\n', opening = 'Opening line.', trackerCv, trackerPolicy = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-cover-flags-'));
  mkdirSync(join(dir, 'output'));
  writeFileSync(join(dir, 'cv.md'), cv);
  let tracker = '';
  if (trackerCv !== undefined) {
    const workspace = join(dir, 'workspace');
    mkdirSync(join(workspace, 'data'), { recursive: true });
    mkdirSync(join(workspace, 'config'));
    tracker = join(workspace, 'data', 'applications.md');
    writeFileSync(tracker, '# Applications\n');
    writeFileSync(join(workspace, 'cv.md'), trackerCv);
    writeFileSync(join(workspace, 'config', 'cv-facts.json'), JSON.stringify(trackerPolicy));
  }
  const payloadPath = join(dir, 'payload.json');
  const capture = join(dir, 'capture.json');
  writeFileSync(payloadPath, JSON.stringify({
    candidate: { name: 'Avery Quinn', email: 'avery.quinn@example.com' },
    letter: { role_title: 'Engineer', opening, profile_intro: 'Profile intro.' },
    output_path: 'output/letter.pdf',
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
    env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: tracker, COVER_PDF_CAPTURE: capture, ...extraEnv },
  });
  const captured = existsSync(capture) ? JSON.parse(readFileSync(capture, 'utf-8')) : null;
  const outputFiles = readdirSync(join(dir, 'output'));
  rmSync(dir, { recursive: true, force: true });
  return { ...res, captured, outputFiles };
}

test('CLI: split workspace gates visibility and normalized policy against its own sources', () => {
  const cv = '## Projects\n### Pantry Jar\nTracks 3 sensors\n';
  const hidden = '## Projects\n### Pantry Jar\n<!-- visibility: hidden -->\nTracks 3 sensors\n';
  const ask = hidden.replace('hidden', 'ask');
  for (const [trackerCv, flags] of [[hidden, []], [ask, []]]) {
    const result = runCover(flags, {}, { cv, trackerCv, opening: 'Pantry Jar: Tracks 3 sensors' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.captured, null);
  }
  for (const opening of ['self-starter', 'self–starter']) {
    const blocked = runCover([], {}, { cv, trackerCv: cv, opening, trackerPolicy: { forbidden_phrases: ['self-starter'] } });
    assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
    assert.equal(blocked.captured, null);
  }
});

