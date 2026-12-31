// tests/providers/http-cache-and-tls-guards.test.mjs — offline regression tests
// for providers/_http-cache.mjs symlink/shape hardening and providers/_tls-connect.mjs
// timer clamping & SNI trailing-dot stripping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { withHttpCache, httpCacheStats } from '../../providers/_http-cache.mjs';
import { createDirectConnect } from '../../providers/_tls-connect.mjs';

test('withHttpCache refuses symlinks on prune/read/write and rejects negative storedAt entries', async (t) => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'co-http-cache-sec-'));
  const outsideDir = mkdtempSync(join(tmpdir(), 'co-http-cache-out-'));
  t.after(() => {
    rmSync(cacheDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  if (process.platform !== 'win32') {
    const victim = join(outsideDir, 'keep.txt');
    writeFileSync(victim, 'important-data');
    const fakeKey = createHash('sha256').update('stale-key').digest('hex');
    symlinkSync(victim, join(cacheDir, fakeKey));

    // Symlink in cacheDir must never be deleted by prune() and target stays intact.
    await withHttpCache({ dir: cacheDir, ttlMs: 1000, now: () => Date.now() + 365 * 86400_000 }, async () => {});
    assert.ok(lstatSync(join(cacheDir, fakeKey)).isSymbolicLink(), 'prune must leave cache symlink intact');
    assert.equal(readFileSync(victim, 'utf8'), 'important-data');

    // Symlink at a real computed cache key is refused on both read and write.
    const url = 'https://boards-api.greenhouse.io/v1/boards/demo/jobs';
    const realKey = createHash('sha256').update(`GET\n${url}\n\n\n`).digest('hex');
    const outsideEntry = join(outsideDir, 'entry.json');
    writeFileSync(outsideEntry, JSON.stringify({ storedAt: Date.now(), body: 'from-outside', etag: null }));
    symlinkSync(outsideEntry, join(cacheDir, realKey));

    await withHttpCache({ dir: cacheDir, ttlMs: 60_000 }, async () => {
      const { cachedText } = await import('../../providers/_http-cache.mjs');
      let fetched = 0;
      const res = await cachedText(url, {}, async () => {
        fetched += 1;
        return { body: 'fresh-origin', etag: null };
      });
      assert.equal(res, 'fresh-origin');
      assert.equal(fetched, 1);
      assert.equal(httpCacheStats().misses, 1);
      // Outside symlink target remains untouched by cache write.
      assert.match(readFileSync(outsideEntry, 'utf8'), /from-outside/);
    });
  }

  // Negative storedAt cache entries are treated as invalid/corrupt and re-fetched.
  const url2 = 'https://boards-api.greenhouse.io/v1/boards/neg/jobs';
  const key2 = createHash('sha256').update(`GET\n${url2}\n\n\n`).digest('hex');
  const cache2 = mkdtempSync(join(tmpdir(), 'co-http-cache-neg-'));
  t.after(() => rmSync(cache2, { recursive: true, force: true }));
  writeFileSync(join(cache2, key2), JSON.stringify({ storedAt: -10, body: 'bad-neg', etag: null }));

  await withHttpCache({ dir: cache2, ttlMs: 60_000, now: () => 500 }, async () => {
    const { cachedText } = await import('../../providers/_http-cache.mjs');
    let fetched = 0;
    const res = await cachedText(url2, {}, async () => {
      fetched += 1;
      return { body: 'valid-body', etag: null };
    });
    assert.equal(res, 'valid-body');
    assert.equal(fetched, 1);
  });
});

test('createDirectConnect strips trailing dots from TLS SNI servername and clamps timeout above 2^31-1 ms', async () => {
  const connect = createDirectConnect({ timeout: 2_147_483_648, keepAliveInitialDelay: -100 });
  const origTlsConnect = tls.connect;
  let captured = null;
  let keepAliveArg = null;
  tls.connect = (opts) => {
    captured = opts;
    const sock = new EventEmitter();
    sock.setKeepAlive = (_enabled, delay) => { keepAliveArg = delay; return sock; };
    sock.setNoDelay = () => sock;
    sock.destroy = () => sock;
    setTimeout(() => sock.emit('secureConnect'), 25);
    return sock;
  };
  try {
    const sock = await new Promise((resolve, reject) => {
      connect({ hostname: 'api.example.com.', host: 'api.example.com.:443', protocol: 'https:', port: 443 }, (err, s) => {
        if (err) reject(err);
        else resolve(s);
      });
    });
    assert.ok(sock);
    assert.equal(captured.servername, 'api.example.com');
    assert.equal(keepAliveArg, 60_000);
  } finally {
    tls.connect = origTlsConnect;
  }
});
