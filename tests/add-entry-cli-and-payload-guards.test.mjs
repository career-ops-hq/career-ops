// tests/add-entry-cli-and-payload-guards.test.mjs — regression tests for
// add-entry.mjs CLI operand conflict/arity checks, symlink/directory payload
// refusal, payload field type validation, and section heading injection guards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyAdd } from '../add-entry.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'add-entry.mjs');

function cleanEnv(extra = {}) {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')),
  );
  return { ...base, ...extra };
}

function trySymlink(target, linkPath) {
  try {
    symlinkSync(target, linkPath);
    return true;
  } catch (err) {
    if (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES')) {
      return false;
    }
    throw err;
  }
}

test('add-entry refuses conflicting --stdin + file, excess positionals, directories, and symlinked payload files', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-add-entry-guards-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const cv = join(dir, 'cv.md');
  const digest = join(dir, 'article-digest.md');
  const originalCv = '# CV\n\n## Projects\n\n- Existing\n';
  writeFileSync(cv, originalCv);
  writeFileSync(digest, '# Article Digest\n');

  const validPayloadPath = join(dir, 'payload.json');
  const validPayload = JSON.stringify({
    cv: { section: 'Projects', dedupKey: 'DemoTool', entry: '- **DemoTool** -- Example' },
  });
  writeFileSync(validPayloadPath, validPayload);

  const env = cleanEnv({ CAREER_OPS_ROOT: dir, CAREER_OPS_CV: cv, CAREER_OPS_ARTICLE_DIGEST: digest });

  const conflict = spawnSync(process.execPath, [CLI, '--stdin', validPayloadPath], {
    input: validPayload, env, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /not both/);
  assert.equal(readFileSync(cv, 'utf8'), originalCv);

  const extra = spawnSync(process.execPath, [CLI, validPayloadPath, 'extra.json'], {
    env, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(extra.status, 1);
  assert.match(extra.stderr, /unexpected extra argument/);
  assert.equal(readFileSync(cv, 'utf8'), originalCv);

  const blankArg = spawnSync(process.execPath, [CLI, '   '], {
    env, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(blankArg.status, 1);
  assert.match(blankArg.stderr, /invalid payload file path/);

  const dirPayload = join(dir, 'dir.json');
  mkdirSync(dirPayload);
  const dirRun = spawnSync(process.execPath, [CLI, dirPayload], {
    env, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(dirRun.status, 1);
  assert.match(dirRun.stderr, /not a regular file/);

  const symPayload = join(dir, 'link.json');
  if (trySymlink(validPayloadPath, symPayload)) {
    const symRun = spawnSync(process.execPath, [CLI, symPayload], {
      env, encoding: 'utf8', timeout: 15_000,
    });
    assert.equal(symRun.status, 1);
    assert.match(symRun.stderr, /refusing symlink payload file/);
    assert.equal(readFileSync(cv, 'utf8'), originalCv);
  }
});

test('add-entry rejects a FIFO payload path promptly instead of hanging on open', (t) => {
  if (process.platform === 'win32') { t.skip('mkfifo is POSIX-only'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'add-entry-fifo-'));
  try {
    const fifo = join(dir, 'payload.json');
    const mk = spawnSync('mkfifo', [fifo]);
    if (mk.status !== 0) { t.skip('mkfifo unavailable'); return; }
    const run = spawnSync(process.execPath, [CLI, fifo, '--dry-run'], { encoding: 'utf-8', timeout: 10000 });
    assert.notEqual(run.error?.code, 'ETIMEDOUT', 'a swapped-in FIFO blocked the payload open');
    assert.equal(run.status, 1);
    assert.match(run.stderr, /not a regular file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applyAdd rejects array payloads, non-string fields, and multiline section headings', () => {
  const cvText = '# CV\n\n## Projects\n';
  const articleText = '# Digest\n';

  assert.throws(() => applyAdd([], { cvText, articleText }), /payload must include/);
  assert.throws(
    () => applyAdd({ cv: { section: 'Projects\n\n## Forged', dedupKey: 'Demo', entry: '- Demo' } }, { cvText }),
    /single-line string section/,
  );
  assert.throws(
    () => applyAdd({ cv: { section: ['Projects'], dedupKey: 'Demo', entry: '- Demo' } }, { cvText }),
    /single-line string section/,
  );
  assert.throws(
    () => applyAdd({ articleDigest: { dedupKey: 'Demo', entry: { nested: 1 } } }, { articleText }),
    /non-empty string \{ entry \}/,
  );
});

test('add-entry accepts exact 16 MiB multibyte payloads and rejects 16 MiB + 1 byte on file and stdin', (t) => {
  const MAX_BYTES = 16 * 1024 * 1024;
  const dir = mkdtempSync(join(tmpdir(), 'co-add-entry-limit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const cv = join(dir, 'cv.md');
  const digest = join(dir, 'article-digest.md');
  writeFileSync(cv, '# CV\n\n## Projects\n\n- Existing\n');
  writeFileSync(digest, '# Digest\n');
  const env = cleanEnv({ CAREER_OPS_ROOT: dir, CAREER_OPS_CV: cv, CAREER_OPS_ARTICLE_DIGEST: digest });

  const makePayloadOfBytes = (targetBytes) => {
    const obj = { cv: { section: 'Projects', dedupKey: 'SizeBoundary', entry: '- **SizeBoundary** -- é' } };
    const overhead = Buffer.byteLength(JSON.stringify(obj), 'utf8');
    obj.cv.entry += 'a'.repeat(targetBytes - overhead);
    const json = JSON.stringify(obj);
    assert.equal(Buffer.byteLength(json, 'utf8'), targetBytes);
    return json;
  };

  const exactJson = makePayloadOfBytes(MAX_BYTES);
  const overJson = makePayloadOfBytes(MAX_BYTES + 1);

  const exactFile = join(dir, 'exact.json');
  const overFile = join(dir, 'over.json');
  writeFileSync(exactFile, exactJson);
  writeFileSync(overFile, overJson);

  const okFile = spawnSync(process.execPath, [CLI, exactFile, '--dry-run'], {
    env, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(okFile.status, 0, okFile.stderr);
  assert.equal(JSON.parse(okFile.stdout).cv?.status, 'added');

  const badFile = spawnSync(process.execPath, [CLI, overFile, '--dry-run'], {
    env, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(badFile.status, 1);
  assert.match(badFile.stderr, /exceeds \d+ byte limit/);

  const okStdin = spawnSync(process.execPath, [CLI, '--stdin', '--dry-run'], {
    input: exactJson, env, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(okStdin.status, 0, okStdin.stderr);
  assert.equal(JSON.parse(okStdin.stdout).cv?.status, 'added');

  const badStdin = spawnSync(process.execPath, [CLI, '--stdin', '--dry-run'], {
    input: overJson, env, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(badStdin.status, 1);
  assert.match(badStdin.stderr, /exceeds \d+ byte limit/);
});
