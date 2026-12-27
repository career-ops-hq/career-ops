import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

test('intake ledger uses a null-prototype dictionary and ignores Object.prototype keys like toString/constructor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'co-intake-proto-'));
  const docsDir = join(root, 'documents');
  const statePath = join(root, 'data', 'intake-state.json');
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  writeFileSync(statePath, JSON.stringify({ ingested: { 'cv/ok.md': { hash: 'abc', ingestedAt: '2026-01-01T00:00:00Z' } } }));

  const modUrl = new URL(`${pathToFileURL(join(ROOT, 'intake.mjs')).href}?t=${Date.now()}`);
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevDocs = process.env.CAREER_OPS_DOCUMENTS_DIR;
  const prevState = process.env.CAREER_OPS_INTAKE_STATE;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_DOCUMENTS_DIR = docsDir;
  process.env.CAREER_OPS_INTAKE_STATE = statePath;
  try {
    const intake = await import(modUrl.href);
    const loaded = intake.loadState();
    assert.equal(Object.getPrototypeOf(loaded.ingested), null, 'loaded ingested ledger must have null prototype');
    assert.equal('toString' in loaded.ingested, false);

    // Querying diffSource with prototype property names must report "never committed",
    // not mistake Object.prototype functions for a snapshot-less committed entry.
    for (const protoKey of ['toString', 'constructor', 'valueOf', '__proto__']) {
      const diff = intake.diffSource({ path: protoKey, text: '# Sample CV\n' });
      assert.match(diff, /it has never been committed/, `prototype key ${protoKey} leaked into diffSource`);
    }

    assert.equal(intake.computeDelta(null, [{ path: 'a', hash: 'h' }])[0].status, 'new');
    assert.equal(readFileSync(statePath, 'utf8').includes('abc'), true);

    // Literal __proto__ key in persisted JSON must stay a plain own data property without polluting Object.prototype.
    writeFileSync(statePath, '{"ingested":{"__proto__":{"hash":"proto-hash"}}}');
    const protoLoaded = intake.loadState();
    assert.equal(Object.getPrototypeOf(protoLoaded.ingested), null);
    assert.equal(({}).hash, undefined, '__proto__ JSON key must not pollute Object.prototype');
    assert.equal(protoLoaded.ingested['__proto__']?.hash, 'proto-hash');
    assert.equal(intake.computeDelta(protoLoaded, [{ path: 'toString', hash: 'h' }])[0].status, 'new');
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevDocs === undefined) delete process.env.CAREER_OPS_DOCUMENTS_DIR; else process.env.CAREER_OPS_DOCUMENTS_DIR = prevDocs;
    if (prevState === undefined) delete process.env.CAREER_OPS_INTAKE_STATE; else process.env.CAREER_OPS_INTAKE_STATE = prevState;
    rmSync(root, { recursive: true, force: true });
  }
});
