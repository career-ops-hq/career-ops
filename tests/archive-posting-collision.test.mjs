// Exercise actual capture writes without a browser or a network request.
import assert from 'node:assert/strict';
import fs, { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass, fail } from './helpers.mjs';
import { findCaptureForUrl } from '../jd-capture.mjs';
const root = mkdtempSync(join(tmpdir(), 'career-ops-capture-collision-'));
const previousRoot = process.env.CAREER_OPS_ROOT;
process.env.CAREER_OPS_ROOT = root;
const { archiveUrl } = await import('../archive-posting.mjs?archive-posting-collision');
const pdf = readFileSync(new URL('./fixtures/saved-posting.pdf', import.meta.url));
function browser() {
  return { async newContext() {
    let url;
    return { async route() {}, async close() {}, async newPage() {
      return { async goto(value) { url = value; return { status: () => 200 }; }, url() { return url; },
        async waitForTimeout() {}, async title() { return 'Platform Engineer | Example'; }, async $eval() { return 'Platform Engineer'; },
        async evaluate() { return 'Platform Engineer at Example. Build reliable services, support production operations, and improve platform observability. Work with engineering teams on software delivery and incident response.'; },
        async emulateMedia() {}, async pdf() { return pdf; } };
    } };
  } };
}
function check(label, fn) { try { fn(); pass(label); } catch (e) { fail(`${label}: ${e.message}`); process.exitCode = 1; } }
const capture = url => archiveUrl(browser(), url, { company: 'Example', role: 'Platform Engineer' });
const read = result => readFileSync(join(root, 'jds', result.filename), 'utf8');
try {
  const urls = [101, 202].map(n => `https://boards.greenhouse.io/fictional/jobs/${n}`);
  const first = await capture(urls[0]);
  const firstBytes = read(first);
  const second = await capture(urls[1]);
  check('distinct same-title postings retain independent captures', () => {
    assert.notEqual(first.filename, second.filename);
    assert.equal(read(first), firstBytes);
    assert.equal(read(second), pdf.toString('utf8'));
    assert.match(first.filename, /^\d{4}-\d{2}-\d{2}_example_platform-engineer.*\.pdf$/);
  });
  const repeated = await capture(urls[0]);
  check('repeated URL preserves the earlier snapshot', () => {
    assert.notEqual(repeated.filename, first.filename);
    assert.equal(read(first), firstBytes);
    assert.equal(read(repeated), firstBytes);
  });
  const concurrent = await Promise.all(Array.from({ length: 4 }, () => capture(urls[0])));
  check('concurrent writers reserve separate destinations without overwrite', () => {
    assert.equal(new Set(concurrent.map(r => r.filename)).size, 4);
    assert.equal(read(first), firstBytes);
    assert.equal(readdirSync(join(root, 'jds')).length, 7);
    for (const result of concurrent) assert.equal(read(result), firstBytes);
  });
  // An older publisher can claim the destination without taking a directory lock.
  const realRename = fs.renameSync;
  const realLink = fs.linkSync;
  let claimed;
  const compete = publish => (source, target) => {
    if (!claimed && target.endsWith('.pdf')) {
      fs.writeFileSync(target, 'older capture', { flag: 'wx' });
      claimed = target;
    }
    return publish(source, target);
  };
  fs.renameSync = compete(realRename);
  fs.linkSync = compete(realLink);
  syncBuiltinESMExports();
  try {
    const result = await capture(urls[0]);
    check('a destination claimed at publication keeps its original bytes', () => {
      assert.equal(readFileSync(claimed, 'utf8'), 'older capture');
      assert.equal(read(result), firstBytes);
    });
  } finally {
    fs.renameSync = realRename;
    fs.linkSync = realLink;
    syncBuiltinESMExports();
  }

  for (const code of ['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV']) {
    const url = `https://boards.greenhouse.io/fictional/jobs/${code}`;
    fs.linkSync = () => { throw Object.assign(new Error(code), { code }); };
    const published = [];
    fs.renameSync = (source, target) => {
      assert.equal(fs.existsSync(target), false);
      assert.equal(readFileSync(source, 'utf8'), firstBytes);
      published.push(target);
      return realRename(source, target);
    };
    syncBuiltinESMExports();
    try {
      const results = await Promise.all([capture(url), capture(url)]);
      check(`${code}: concurrent captures publish complete, discoverable PDFs`, () => {
        assert.equal(new Set(published).size, 2);
        const found = findCaptureForUrl(join(root, 'jds'), url);
        for (const result of results) {
          assert.ok(found.candidates.includes(result.filename));
          assert.equal(read(result), firstBytes);
        }
        assert.equal(read(first), firstBytes);
        assert.equal(readdirSync(join(root, 'jds')).some(name => name.endsWith('.tmp')), false);
      });
    } finally {
      fs.linkSync = realLink;
      fs.renameSync = realRename;
      syncBuiltinESMExports();
    }
  }

  let existing;
  fs.linkSync = (source, target) => {
    const [, token] = source.match(/\.capture-(\d+)\.tmp$/);
    existing = target.replace(/\.pdf$/, `-${token}.pdf`);
    fs.writeFileSync(existing, 'previous snapshot', { flag: 'wx' });
    throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' });
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(capture(urls[0]), { code: 'ENOTSUP' });
    check('fallback refuses to replace an existing capture', () => {
      assert.equal(readFileSync(existing, 'utf8'), 'previous snapshot');
    });
  } finally {
    fs.linkSync = realLink;
    syncBuiltinESMExports();
  }

  const lockDir = join(root, 'jds', '.posting-capture.lock');
  fs.mkdirSync(lockDir);
  fs.writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'released' }));
  const recovered = await capture(urls[0]);
  check('a leftover capture lock cannot block publication', () => {
    assert.equal(read(recovered), firstBytes);
  });

  const realOpen = fs.promises.open;
  const realUnlink = fs.promises.unlink;
  const pendingUrl = 'https://boards.greenhouse.io/fictional/jobs/303';
  let visibleDuringWrite;
  fs.promises.open = async (...args) => {
    const file = await realOpen(...args);
    return {
      async writeFile(buffer) {
        await file.writeFile(buffer.subarray(0, 4));
        visibleDuringWrite = findCaptureForUrl(join(root, 'jds'), pendingUrl);
        await file.writeFile(buffer.subarray(4));
      },
      close: () => file.close(),
    };
  };
  syncBuiltinESMExports();
  try {
    const result = await capture(pendingUrl);
    check('readers cannot select a capture until its PDF is complete', () => {
      assert.equal(visibleDuringWrite, null);
      assert.equal(findCaptureForUrl(join(root, 'jds'), pendingUrl)?.filename, result.filename);
      assert.equal(read(result), firstBytes);
    });
  } finally {
    fs.promises.open = realOpen;
    syncBuiltinESMExports();
  }
  for (const [label, writeFails, closeFails, unlinkFails] of [
    ['write failure removes the partial capture', true, false, false],
    ['close failure cannot mask a write failure or skip cleanup', true, true, false],
    ['close failure after writing removes the unconfirmed capture', false, true, false],
    ['cleanup failure preserves the original write error', true, false, true],
  ]) {
    const writeError = new Error('injected write failure');
    const closeError = new Error('injected close failure');
    const before = readdirSync(join(root, 'jds'));
    let cleanupAttempts = 0;
    fs.promises.open = async (...args) => {
      const file = await realOpen(...args);
      return {
        async writeFile(buffer) {
          await file.writeFile(writeFails ? buffer.subarray(0, 4) : buffer);
          if (writeFails) throw writeError;
        },
        async close() {
          await file.close();
          if (closeFails) throw closeError;
        },
      };
    };
    fs.promises.unlink = async path => {
      cleanupAttempts++;
      if (unlinkFails) throw new Error('injected cleanup failure');
      return realUnlink(path);
    };
    syncBuiltinESMExports();
    try {
      const error = await capture(urls[0]).then(() => null, err => err);
      check(label, () => {
        assert.equal(error, writeFails ? writeError : closeError);
        assert.equal(cleanupAttempts, 1);
        if (!unlinkFails) assert.deepEqual(readdirSync(join(root, 'jds')), before);
      });
    } finally {
      fs.promises.open = realOpen;
      fs.promises.unlink = realUnlink;
      syncBuiltinESMExports();
    }
  }
} finally {
  if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
  else process.env.CAREER_OPS_ROOT = previousRoot;
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
