// tests/attach-pdf-and-scan-ats-symlink-guards.test.mjs — regression guards
// for attach-pdf.mjs and scan-ats-full.mjs: symlink refusal on output/,
// pdf-index.tsv, dangling PDF targets, atomic cache writes, and path traversal
// rejection in loadCompanyList().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCompanyList, workableFeedCache } from '../scan-ats-full.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ATTACH_SCRIPT = join(ROOT, 'attach-pdf.mjs');

const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 2 | 2026-05-12 | Larkspur Analytics | Analytics Engineer | N/A | Applied | ❌ | — | imported |',
  '',
].join('\n');

function makeWorkspace({ withOutput = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'co-attach-symlink-'));
  for (const dir of ['data', 'reports', 'config']) mkdirSync(join(root, dir), { recursive: true });
  if (withOutput) mkdirSync(join(root, 'output'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: Jane Doe\n');
  const pdf = join(root, 'cv.pdf');
  writeFileSync(pdf, '%PDF-1.4\n% fixture\n');
  return { root, pdf, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function runAttach(root, args) {
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '' };
  delete env.CAREER_OPS_PDF_INDEX;
  delete env.CAREER_OPS_REPORTS_DIR;
  delete env.CAREER_OPS_PROFILE;
  return spawnSync(process.execPath, [ATTACH_SCRIPT, ...args], { encoding: 'utf8', env, timeout: 30_000 });
}

test('attach-pdf refuses dangling target symlink, symlinked output dir, and symlinked pdf-index.tsv', (t) => {
  const fx = makeWorkspace();
  const outside = mkdtempSync(join(tmpdir(), 'co-attach-outside-'));
  try {
    const danglingLink = join(fx.root, 'output', 'larkspur-analytics-cv-jane-doe-2026-05-12.pdf');
    const outsideTarget = join(outside, 'secret.pdf');
    try {
      symlinkSync(outsideTarget, danglingLink);
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'ENOTSUP') {
        t.skip(`symlinks unavailable in this environment (${err.code})`);
        return;
      }
      throw err;
    }

    const r1 = runAttach(fx.root, ['2', fx.pdf]);
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /symbolic link/);
    assert.equal(existsSync(outsideTarget), false);

    // Symlinked pdf-index.tsv
    const fx2 = makeWorkspace();
    try {
      const outsideIdx = join(outside, 'idx.tsv');
      writeFileSync(outsideIdx, 'keep\n');
      symlinkSync(outsideIdx, join(fx2.root, 'data', 'pdf-index.tsv'));
      const r2 = runAttach(fx2.root, ['2', fx2.pdf]);
      assert.equal(r2.status, 1);
      assert.match(r2.stderr, /symbolic link/);
      assert.equal(readFileSync(outsideIdx, 'utf8'), 'keep\n');
    } finally {
      fx2.cleanup();
    }

    // Symlinked output/ directory
    const fx3 = makeWorkspace({ withOutput: false });
    try {
      symlinkSync(outside, join(fx3.root, 'output'), 'dir');
      const r3 = runAttach(fx3.root, ['2', fx3.pdf]);
      assert.equal(r3.status, 1);
      assert.match(r3.stderr, /symbolic link|outside/);
      assert.deepEqual(readdirSync(outside).filter(f => f.endsWith('2026-05-12.pdf')), []);
    } finally {
      fx3.cleanup();
    }
  } finally {
    fx.cleanup();
    rmSync(outside, { recursive: true, force: true });
  }
});

test('loadCompanyList rejects traversal source names and persists cache atomically without leaving temp files', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'co-scan-cache-'));
  try {
    for (const badName of ['', '.', '..', '../evil', 'sub/name', 'sub\\name']) {
      await assert.rejects(
        () => loadCompanyList(badName, 'https://example.com/list.json', undefined, {
          cacheDir,
          fetchJsonFn: async () => ['acme'],
        }),
        /invalid company cache source name/,
      );
    }

    const res = await loadCompanyList('greenhouse', 'https://example.com/gh.json', undefined, {
      cacheDir,
      fetchJsonFn: async () => ['stripe', 'linear'],
    });
    assert.deepEqual(res, { list: ['stripe', 'linear'], status: 'ok' });
    assert.deepEqual(readdirSync(cacheDir), ['greenhouse.json']);
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('loadCompanyList refuses writing through a symlinked cache target while keeping fresh results', async (t) => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'co-scan-cache-sym-'));
  try {
    const victim = join(cacheDir, 'victim.txt');
    writeFileSync(victim, 'untouched');
    const symCache = join(cacheDir, 'ashby.json');
    try {
      symlinkSync(victim, symCache);
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'ENOTSUP') {
        t.skip(`symlinks unavailable in this environment (${err.code})`);
        return;
      }
      throw err;
    }

    const resSym = await loadCompanyList('ashby', 'https://example.com/ashby.json', undefined, {
      cacheDir,
      fetchJsonFn: async () => ['acme'],
    });
    assert.deepEqual(resSym, { list: ['acme'], status: 'ok' });
    assert.equal(readFileSync(victim, 'utf8'), 'untouched');
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('workableFeedCache refuses writing through symlinked workable.meta.json without crashing read', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-workable-sym-'));
  const cacheDir = join(dir, 'cache');
  mkdirSync(cacheDir, { recursive: true });
  const victim = join(dir, 'victim.json');
  writeFileSync(victim, 'untouched');
  try {
    try {
      symlinkSync(victim, join(cacheDir, 'workable.meta.json'));
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'ENOTSUP') {
        t.skip(`symlinks unavailable in this environment (${err.code})`);
        return;
      }
      throw err;
    }

    const cache = workableFeedCache({
      cacheDir,
      fetchStream: async (_u, _o, onText) => {
        await onText('<source></source>');
        return { bytes: 17, complete: true, notModified: false, lastModified: 'Tue, 10 Nov 2026 05:16:04 GMT' };
      },
    });
    const out = await cache.fetchStream('https://apply.workable.com/feed.xml', {}, async () => {});
    assert.equal(out.complete, true);
    cache.commit();
    assert.equal(readFileSync(victim, 'utf8'), 'untouched');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
