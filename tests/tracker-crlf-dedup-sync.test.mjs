// tests/tracker-crlf-dedup-sync.test.mjs: dedup-tracker.mjs and sync-pdf-flags.mjs
// rewrite tracker rows from trimmed cells, which dropped the row's CR. On a CRLF
// tracker the rewritten row came back with a bare LF among CRLF lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HEAD = ['# Applications Tracker', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|------|---------|------|-------|--------|-----|--------|-------|'];
const crlf = (rows) => [...HEAD, ...rows, ''].join('\r\n');

function run(script, tracker, extraEnv = {}, extraFiles = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-crlf-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    const apps = join(dir, 'data', 'applications.md');
    writeFileSync(apps, tracker);
    for (const [name, body] of Object.entries(extraFiles)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
    const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_TRACKER: apps };
    for (const [k, v] of Object.entries(extraEnv)) env[k] = join(dir, v);
    const r = spawnSync(process.execPath, [join(ROOT, script)], { cwd: dir, encoding: 'utf-8', timeout: 60_000, env });
    assert.equal(r.status, 0, describeSpawn(r, `${script} exited ${r.status}\n\n`));
    return readFileSync(apps, 'utf-8');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('dedup-tracker keeps CRLF on the row it promotes and merges', () => {
  const input = crlf([
    '| 1 | 2026-01-01 | Acme | ML Engineer | 4.5/5 | Evaluated | ❌ | [1](reports/1-acme.md) | a |',
    '| 2 | 2026-01-02 | Acme | ML Engineer | 4.0/5 | Interview | ❌ | [1](reports/1-acme.md) | b |',
  ]);
  const out = run('dedup-tracker.mjs', input);
  assert.match(out, /Interview/);
  assert.ok(!/[^\r]\n/.test(out), 'every line must still end in CRLF');
});

test('sync-pdf-flags keeps CRLF on the row it updates', () => {
  const input = crlf([
    '| 1 | 2026-01-01 | Acme | ML Eng | 4.5/5 | Evaluated | ❌ | [1](reports/1-acme.md) | |',
    '| 2 | 2026-01-02 | Globex | Data Eng | 4.0/5 | Evaluated | ❌ | [2](reports/2-globex.md) | |',
  ]);
  const out = run('sync-pdf-flags.mjs', input, { CAREER_OPS_PDF_INDEX: 'pdf-index.tsv' }, {
    'pdf-index.tsv': '# report\tpdf\thtml\tformat\tdate\n1\toutput/1-acme-cv.pdf\toutput/1-acme.html\ta4\t2026-01-01\n',
    'output/1-acme-cv.pdf': '%PDF-1.4\n',
  });
  assert.match(out, /\| ✅ \| \[1\]/);
  assert.ok(!/[^\r]\n/.test(out), 'every line must still end in CRLF');
});
