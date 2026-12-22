// tests/install-latex-engine-guards.test.mjs — regression guards for
// install-latex-engine.mjs: positional/help CLI rejection, archive filename and
// URL/redirect guards, symlink/directory target refusal, and regular-file binary checks.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installTectonic } from '../install-latex-engine.mjs';
import { localTectonicPath } from '../generate-latex.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'install-latex-engine.mjs');

function makeArchiveWithBin(dir, { asDir = false } = {}) {
  const binName = process.platform === 'win32' ? 'tectonic.exe' : 'tectonic';
  const src = join(dir, 'src');
  mkdirSync(src);
  if (asDir) mkdirSync(join(src, binName));
  else writeFileSync(join(src, binName), 'binary-payload');

  const file = process.platform === 'win32' ? 'pkg.zip' : 'pkg.tar.gz';
  const archive = join(dir, file);
  const tar = process.platform === 'win32' && process.env.SystemRoot
    ? join(process.env.SystemRoot, 'System32', 'tar.exe')
    : 'tar';
  const args = process.platform === 'win32'
    ? ['-a', '-cf', archive, '-C', src, binName]
    : ['-czf', archive, '-C', src, binName];
  execFileSync(tar, args, { stdio: 'pipe' });
  const buf = readFileSync(archive);
  rmSync(src, { recursive: true, force: true });
  rmSync(archive);
  return {
    file,
    buf,
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}

test('CLI rejects stray positional arguments including beside --help before downloading', () => {
  for (const args of [['check'], ['extra', '--help'], ['--json', 'positional']]) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: tmpdir(),
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(r.status, 1, `expected exit 1 for ${JSON.stringify(args)}, got ${r.status}`);
    assert.match(r.stderr, /unexpected argument/i);
    assert.doesNotMatch(`${r.stdout}${r.stderr}`, /Downloading/i);
  }
});

test('installTectonic rejects unsafe asset filenames and non-HTTPS or credentialed URLs before fetching', async () => {
  const badAssets = [
    { file: '../escape.tar.gz', url: 'https://example.invalid/a.tar.gz', sha256: 'a'.repeat(64) },
    { file: 'sub/tectonic.tar.gz', url: 'https://example.invalid/a.tar.gz', sha256: 'a'.repeat(64) },
    { file: '-flag.tar.gz', url: 'https://example.invalid/a.tar.gz', sha256: 'a'.repeat(64) },
    { file: 'ok.tar.gz', url: 'http://example.invalid/a.tar.gz', sha256: 'a'.repeat(64) },
    { file: 'ok.tar.gz', url: 'https://user:secret@example.invalid/a.tar.gz', sha256: 'a'.repeat(64) },
  ];
  for (const asset of badAssets) {
    let fetched = 0;
    const res = await installTectonic({
      force: true,
      resolveAsset: () => asset,
      fetchImpl: async () => { fetched += 1; return new Response(''); },
    });
    assert.equal(res.status, 'failed');
    assert.equal(fetched, 0, `must not fetch for ${JSON.stringify(asset)}`);
  }
});

test('installTectonic refuses HTTP-downgraded or credentialed redirect destinations', async () => {
  for (const badResUrl of [
    'http://insecure.example/tectonic.tar.gz',
    'https://user:pass@redirected.example/tectonic.tar.gz',
  ]) {
    const res = await installTectonic({
      platform: 'linux',
      arch: 'x64',
      force: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        url: badResUrl,
        headers: new Headers(),
        body: new ReadableStream(),
      }),
    });
    assert.equal(res.status, 'failed');
    assert.match(res.error, /untrusted redirect/i);
  }
});

test('installTectonic refuses directory target and non-regular binary inside archive', async () => {
  const root = mkdtempSync(join(tmpdir(), 'co-latex-dir-'));
  try {
    const { file, buf, sha256 } = makeArchiveWithBin(root, { asDir: false });
    const target = localTectonicPath(root);
    mkdirSync(target);

    const dirRes = await installTectonic({
      root,
      force: true,
      resolveAsset: () => ({ file, url: 'https://example.invalid/pkg', sha256 }),
      fetchImpl: async () => new Response(buf, { status: 200 }),
      probe: () => 'tectonic 0.17.0',
    });
    assert.equal(dirRes.status, 'failed');
    assert.match(dirRes.error, /directory/i);

    rmSync(target, { recursive: true, force: true });

    // Archive whose binary entry is a directory instead of a regular file.
    const pkgDir = mkdtempSync(join(tmpdir(), 'co-latex-badbin-'));
    try {
      const badPkg = makeArchiveWithBin(pkgDir, { asDir: true });
      let probed = 0;
      const nonRegRes = await installTectonic({
        root,
        force: true,
        resolveAsset: () => ({ file: badPkg.file, url: 'https://example.invalid/bad', sha256: badPkg.sha256 }),
        fetchImpl: async () => new Response(badPkg.buf, { status: 200 }),
        probe: () => { probed += 1; return '0.17.0'; },
      });
      assert.equal(nonRegRes.status, 'failed');
      assert.match(nonRegRes.error, /regular/i);
      assert.equal(probed, 0);
      assert.deepEqual(readdirSync(root), []);
    } finally {
      rmSync(pkgDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('installTectonic refuses installing over an existing target symbolic link', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'co-latex-sym-'));
  const outside = mkdtempSync(join(tmpdir(), 'co-latex-out-'));
  try {
    const victim = join(outside, 'victim');
    writeFileSync(victim, 'untouched');
    const target = localTectonicPath(root);
    try {
      symlinkSync(victim, target);
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'ENOTSUP') {
        t.skip(`symlinks unavailable in this environment (${err.code})`);
        return;
      }
      throw err;
    }

    const { file, buf, sha256 } = makeArchiveWithBin(outside);
    const res = await installTectonic({
      root,
      force: true,
      resolveAsset: () => ({ file, url: 'https://example.invalid/pkg', sha256 }),
      fetchImpl: async () => new Response(buf, { status: 200 }),
      probe: () => 'tectonic 0.17.0',
    });
    assert.equal(res.status, 'failed');
    assert.match(res.error, /symbolic link/i);
    assert.equal(readFileSync(victim, 'utf8'), 'untouched');
    assert.deepEqual(readdirSync(root), [basename(target)]);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
