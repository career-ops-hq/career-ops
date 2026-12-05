import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

function cleanEnv(root, extra = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(OPENAI_|CAREER_OPS_|DOTENV_)/.test(k)),
  );
  return { ...env, CAREER_OPS_ROOT: root, DOTENV_CONFIG_QUIET: 'true', ...extra };
}

function setupWorkspace(profileYml, reportBody = '# Evaluation: Acme\n') {
  const root = mkdtempSync(join(tmpdir(), 'co-openai-tailor-guards-'));
  mkdirSync(join(root, 'config'), { recursive: true });
  mkdirSync(join(root, 'output'), { recursive: true });
  writeFileSync(join(root, 'cv.md'), '# Jane Doe\n\nSenior platform engineer.\n');
  writeFileSync(join(root, 'config', 'profile.yml'), profileYml);
  writeFileSync(join(root, 'jd.txt'), 'Senior Platform Engineer at Acme.');
  writeFileSync(join(root, 'report.md'), reportBody);
  return root;
}

test('openai-tailor rejects --url with embedded userinfo credentials before sending requests', () => {
  const root = setupWorkspace('name: Jane Doe\n');
  try {
    const res = spawnSync(
      process.execPath,
      [
        join(ROOT, 'openai-tailor.mjs'),
        '--url', 'https://user:secret@api.openai.com/v1',
        '--key', 'sk-test-1234',
        '--jd', join(root, 'jd.txt'),
        '--report', join(root, 'report.md'),
      ],
      { cwd: root, encoding: 'utf8', env: cleanEnv(root), timeout: 15_000 },
    );
    assert.equal(res.status, 1);
    assert.match(res.stderr, /embedded credentials/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('openai-tailor sends redirect:error, redacts report text under privacy mode, and tolerates non-string profile.name', () => {
  const root = setupWorkspace(
    'name: 12345\ncandidate:\n  full_name: Jane Doe\n  email: jane@example.com\nprivacy:\n  redact_contact_info: true\n',
    '# Evaluation for jane@example.com (Jane Doe)\n',
  );
  try {
    const captureFile = join(root, 'captured-init.json');
    const preload = join(root, 'preload.mjs');
    writeFileSync(preload, `
      import { writeFileSync } from 'node:fs';
      globalThis.fetch = async (_url, init) => {
        writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ redirect: init?.redirect, body: init?.body }));
        return new Response(JSON.stringify({
          choices: [{ index: 0, message: { content: '<!DOCTYPE html><html><body>Tailored</body></html>' }, finish_reason: 'stop' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      };
    `);

    const res = spawnSync(
      process.execPath,
      [
        '--import', pathToFileURL(preload).href,
        join(ROOT, 'openai-tailor.mjs'),
        '--url', 'http://127.0.0.1:1234/v1',
        '--jd', join(root, 'jd.txt'),
        '--report', join(root, 'report.md'),
      ],
      { cwd: root, encoding: 'utf8', env: cleanEnv(root), timeout: 20_000 },
    );
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const captured = JSON.parse(readFileSync(captureFile, 'utf8'));
    assert.equal(captured.redirect, 'error', 'fetch must enforce redirect:error');
    assert.equal(captured.body.includes('jane@example.com'), false, 'report PII must be redacted before sending');
    assert.equal(existsSync(join(root, 'output', 'cv-12345-report.html')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('openai-tailor refuses to overwrite a symlinked HTML output path', (t) => {
  const root = setupWorkspace('name: Jane Doe\n');
  const outsideTarget = join(root, 'untouched.txt');
  writeFileSync(outsideTarget, 'keep-me');
  const outHtml = join(root, 'output', 'cv-jane-doe-report.html');
  try {
    symlinkSync(outsideTarget, outHtml);
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') {
      rmSync(root, { recursive: true, force: true });
      t.skip('symlink creation requires privileges on this host');
      return;
    }
    throw err;
  }
  try {
    const preload = join(root, 'preload-sym.mjs');
    writeFileSync(preload, `
      globalThis.fetch = async () => new Response(JSON.stringify({
        choices: [{ index: 0, message: { content: '<!DOCTYPE html><html><body>Overwrite attempt</body></html>' }, finish_reason: 'stop' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    `);
    const res = spawnSync(
      process.execPath,
      [
        '--import', pathToFileURL(preload).href,
        join(ROOT, 'openai-tailor.mjs'),
        '--url', 'http://127.0.0.1:1234/v1',
        '--jd', join(root, 'jd.txt'),
        '--report', join(root, 'report.md'),
      ],
      { cwd: root, encoding: 'utf8', env: cleanEnv(root), timeout: 20_000 },
    );
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Could not save HTML: Refusing to overwrite symlinked HTML output/);
    assert.equal(readFileSync(outsideTarget, 'utf8'), 'keep-me');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
