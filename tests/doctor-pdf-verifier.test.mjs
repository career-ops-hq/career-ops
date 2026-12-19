// tests/doctor-pdf-verifier.test.mjs — what doctor says about PDF verification
// (#1926) matches what a render will do.
//
// `--target` diagnoses another checkout, so that checkout's .env decides the
// mode, also with `--cli`, which skips loading .env into the environment. And a
// Poppler tool that is on PATH but cannot run is not "missing": a render fails
// on it in every mode, so doctor must not promise unverified publishing.
//
// Run:  node --test tests/doctor-pdf-verifier.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function verifierLine({ target, home, path }) {
  const env = { ...process.env, CAREER_OPS_ROOT: home, CAREER_OPS_DATA_DIR: '' };
  delete env.CAREER_OPS_PDF_VERIFY;
  if (path !== undefined) {
    env.PATH = path;
    env.Path = path;
  }
  const r = spawnSync(process.execPath, [join(ROOT, 'doctor.mjs'), '--cli', 'claude', '--target', target], {
    encoding: 'utf8', timeout: 60_000, env,
  });
  assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
  const line = `${r.stdout}${r.stderr}`.split('\n').find((l) => l.includes('PDF verification'));
  assert.ok(line, `doctor printed no PDF verification line:\n${r.stdout}${r.stderr}`);
  return line;
}

function dirs() {
  const target = mkdtempSync(join(tmpdir(), 'career-ops-doctor-verify-target-'));
  const home = mkdtempSync(join(tmpdir(), 'career-ops-doctor-verify-home-'));
  return { target, home, cleanup: () => { rmSync(target, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); } };
}

test('--target reads the verification mode from the target, not the data root', () => {
  const { target, home, cleanup } = dirs();
  try {
    writeFileSync(join(target, '.env'), 'CAREER_OPS_PDF_VERIFY=off\n');
    writeFileSync(join(home, '.env'), 'CAREER_OPS_PDF_VERIFY=require\n');
    assert.match(verifierLine({ target, home }), /PDF verification is off \(CAREER_OPS_PDF_VERIFY=off\)/);
  } finally {
    cleanup();
  }
});

test('a Poppler tool that cannot run is reported as a failure, not as unverified publishing', {
  skip: process.platform === 'win32' && 'POSIX execute permission',
}, () => {
  const { target, home, cleanup } = dirs();
  const bin = mkdtempSync(join(tmpdir(), 'career-ops-doctor-verify-bin-'));
  try {
    for (const tool of ['pdfinfo', 'pdffonts', 'pdftotext']) {
      writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} version 0"\n`);
      chmodSync(join(bin, tool), 0o644);
    }
    const line = verifierLine({ target, home, path: bin });
    assert.match(line, /PDF verification cannot run: pdfinfo could not run \((EACCES|EPERM)\)/);
    assert.match(line, /every PDF render will fail/);
    assert.doesNotMatch(line, /unverified/);
  } finally {
    cleanup();
    rmSync(bin, { recursive: true, force: true });
  }
});
