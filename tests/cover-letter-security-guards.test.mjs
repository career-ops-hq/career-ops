// tests/cover-letter-security-guards.test.mjs — offline security regression
// tests for generate-cover-letter.mjs: symlink escape guards in safeOutputPath,
// bounded O_NOFOLLOW payload reading, and malformed JSON / path validation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function cleanEnv(dataRoot) {
  return {
    ...process.env,
    CAREER_OPS_ROOT: dataRoot,
    CAREER_OPS_DATA_DIR: '',
    CAREER_OPS_TRACKER: '',
    CAREER_OPS_PDF_INDEX: '',
    CAREER_OPS_PDF_SHARED: '',
    CAREER_OPS_PROFILE: '',
    CAREER_OPS_CV: '',
  };
}

function canSymlink(target, linkPath, type = 'file') {
  try {
    symlinkSync(target, linkPath, type);
    return true;
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') return false;
    throw err;
  }
}

test('safeOutputPath rejects non-string/NUL paths and symlink escapes inside output/', async (t) => {
  const dataRoot = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-cover-sec-')));
  const outsideDir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-cover-out-')));
  t.after(() => {
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outsideDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  mkdirSync(join(dataRoot, 'data'), { recursive: true });
  mkdirSync(join(dataRoot, 'output'), { recursive: true });
  writeFileSync(join(dataRoot, 'data', 'applications.md'), '# Applications Tracker\n');

  const outsideFile = join(outsideDir, 'secret.pdf');
  writeFileSync(outsideFile, 'secret');
  const existingRegular = join(dataRoot, 'output', 'existing.pdf');
  writeFileSync(existingRegular, 'ok');
  const internalRealDir = join(dataRoot, 'output', 'real-sub');
  mkdirSync(internalRealDir, { recursive: true });

  const hasDirSym = canSymlink(outsideDir, join(dataRoot, 'output', 'escape-dir'), 'dir');
  const hasInternalDirSym = canSymlink(internalRealDir, join(dataRoot, 'output', 'alias-dir'), 'dir');
  const hasLeafSym = canSymlink(outsideFile, join(dataRoot, 'output', 'escape-leaf.pdf'), 'file');
  const hasDanglingSym = canSymlink(
    join(outsideDir, 'missing-target'),
    join(dataRoot, 'output', 'dangling-dir'),
    'dir',
  );

  const probeScript = `
    import { join } from 'node:path';
    import { pathToFileURL } from 'node:url';
    const [root] = process.argv.slice(1);
    const { safeOutputPath, buildHtml } = await import(pathToFileURL(join(root, 'generate-cover-letter.mjs')).href);
    const attempt = (val) => {
      try { return { ok: true, path: safeOutputPath(val) }; }
      catch (err) { return { ok: false, error: err.message }; }
    };
    const rendered = buildHtml({
      candidate: { name: 'Ada Lovelace' },
      letter: {
        role_title: 'Principal Engineer',
        opening: 'Excited to apply for this team.',
        profile_intro: 'Built reliable distributed systems.',
      },
    });
    console.log('RESULT ' + JSON.stringify({
      okRegular: attempt('output/existing.pdf'),
      okRealSub: attempt('output/real-sub/new.pdf'),
      badObj: attempt({}),
      badNul: attempt('output/bad\\0.pdf'),
      dirSym: attempt('output/escape-dir/pwned.pdf'),
      internalDirSym: attempt('output/alias-dir/new.pdf'),
      leafSym: attempt('output/escape-leaf.pdf'),
      danglingSym: attempt('output/dangling-dir/pwned.pdf'),
      dirAsTarget: attempt('output'),
      hasRenderedHtml: rendered.includes('Ada Lovelace') && rendered.includes('Principal Engineer'),
    }));
  `;

  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probeScript, ROOT], {
    cwd: dataRoot,
    encoding: 'utf-8',
    timeout: 60_000,
    env: cleanEnv(dataRoot),
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `missing RESULT line: ${r.stdout}`);
  const res = JSON.parse(line.slice('RESULT '.length));

  assert.equal(res.hasRenderedHtml, true);
  assert.equal(res.okRegular.ok, true);
  assert.equal(res.okRealSub.ok, true);
  assert.equal(res.badObj.ok, false);
  assert.match(res.badObj.error, /Refusing/);
  assert.equal(res.badNul.ok, false);
  assert.match(res.badNul.error, /Refusing/);
  assert.equal(res.dirAsTarget.ok, false);
  if (hasDirSym) assert.equal(res.dirSym.ok, false);
  if (hasInternalDirSym) assert.equal(res.internalDirSym.ok, false);
  if (hasLeafSym) assert.equal(res.leafSym.ok, false);
  if (hasDanglingSym) assert.equal(res.danglingSym.ok, false);
});

test('CLI rejects symlinked/directory/malformed/oversized --payload cleanly with status 1', (t) => {
  const dataRoot = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-cover-cli-sec-')));
  const outsideDir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-cover-cli-out-')));
  t.after(() => {
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outsideDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  mkdirSync(join(dataRoot, 'data'), { recursive: true });
  mkdirSync(join(dataRoot, 'output'), { recursive: true });
  writeFileSync(join(dataRoot, 'data', 'applications.md'), '# Applications Tracker\n');

  const outsidePayload = join(outsideDir, 'payload.json');
  writeFileSync(outsidePayload, JSON.stringify({ candidate: {}, letter: {} }));

  const symPayload = join(dataRoot, 'sym-payload.json');
  const hasSym = canSymlink(outsidePayload, symPayload, 'file');

  const dirPayload = join(dataRoot, 'dir-payload');
  mkdirSync(dirPayload);

  const badJsonPayload = join(dataRoot, 'bad.json');
  writeFileSync(badJsonPayload, '{not json');

  const arrayPayload = join(dataRoot, 'array.json');
  writeFileSync(arrayPayload, '[]');

  const hugePayload = join(dataRoot, 'huge.json');
  writeFileSync(hugePayload, Buffer.alloc(16 * 1024 * 1024 + 1, 0x20));

  const cli = join(ROOT, 'generate-cover-letter.mjs');
  const run = (args) => spawnSync(process.execPath, [cli, ...args], {
    cwd: dataRoot,
    encoding: 'utf-8',
    timeout: 60_000,
    env: cleanEnv(dataRoot),
  });

  if (hasSym) {
    const rSym = run(['--payload', symPayload]);
    assert.equal(rSym.status, 1, rSym.stdout + rSym.stderr);
    assert.match(rSym.stderr, /Refusing symlink/);
  }

  const rDir = run(['--payload', dirPayload]);
  assert.equal(rDir.status, 1, rDir.stdout + rDir.stderr);
  assert.match(rDir.stderr, /Refusing non-regular/);

  const rBad = run(['--payload', badJsonPayload]);
  assert.equal(rBad.status, 1, rBad.stdout + rBad.stderr);
  assert.match(rBad.stderr, /ERROR:/);

  const rArr = run(['--payload', arrayPayload]);
  assert.equal(rArr.status, 1, rArr.stdout + rArr.stderr);
  assert.match(rArr.stderr, /must be an object/);

  const rHuge = run(['--payload', hugePayload]);
  assert.equal(rHuge.status, 1, rHuge.stdout + rHuge.stderr);
  assert.match(rHuge.stderr, /exceeds maximum size/);

  const rBlank = run(['--payload', '   ']);
  assert.equal(rBlank.status, 1, rBlank.stdout + rBlank.stderr);
});

test('safeOutputPath accepts an output/ linked inside the workspace and refuses one linked outside it', (t) => {
  const insideRoot = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-cover-link-in-')));
  const outsideRoot = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-cover-link-out-')));
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-cover-link-elsewhere-')));
  t.after(() => {
    for (const dir of [insideRoot, outsideRoot, elsewhere]) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  // A data root whose output/ links to a sibling directory inside the same root.
  mkdirSync(join(insideRoot, 'data'), { recursive: true });
  mkdirSync(join(insideRoot, 'real-output'), { recursive: true });
  writeFileSync(join(insideRoot, 'data', 'applications.md'), '# Applications Tracker\n');
  // A data root whose output/ links to a directory outside the workspace.
  mkdirSync(join(outsideRoot, 'data'), { recursive: true });
  writeFileSync(join(outsideRoot, 'data', 'applications.md'), '# Applications Tracker\n');

  const linkedInside = canSymlink(join(insideRoot, 'real-output'), join(insideRoot, 'output'), 'dir');
  const linkedOutside = canSymlink(elsewhere, join(outsideRoot, 'output'), 'dir');
  if (!linkedInside || !linkedOutside) {
    t.skip('symlink creation requires elevated privilege on Windows');
    return;
  }

  const probe = (root) => {
    const script = `
      import { join } from 'node:path';
      import { pathToFileURL } from 'node:url';
      const [root] = process.argv.slice(1);
      const { safeOutputPath } = await import(pathToFileURL(join(root, 'generate-cover-letter.mjs')).href);
      const attempt = (val) => {
        try { return { ok: true, path: safeOutputPath(val) }; }
        catch (err) { return { ok: false, error: err.message }; }
      };
      console.log('RESULT ' + JSON.stringify({ out: attempt('output/cover.pdf') }));
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, ROOT], {
      cwd: root,
      encoding: 'utf-8',
      timeout: 60_000,
      env: cleanEnv(root),
    });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT '));
    assert.ok(line, `missing RESULT line: ${r.stdout}`);
    return JSON.parse(line.slice('RESULT '.length)).out;
  };

  const inside = probe(insideRoot);
  assert.equal(inside.ok, true, inside.error);
  assert.equal(inside.path, join(insideRoot, 'output', 'cover.pdf'));

  const outside = probe(outsideRoot);
  assert.equal(outside.ok, false);
  assert.match(outside.error, /Refusing to write the cover letter outside output\//);
});
