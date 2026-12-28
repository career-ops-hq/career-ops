// tests/scan-telegram-fallback-dedup.test.mjs — Telegram post-permalink
// fallback URLs (`post_link_fallback`) are deduped by URL only: they must not
// seed or match the company+role key in a runtime scan, in `--verify`, or
// when loaded from a persisted scan-history/pipeline/applications row, so the
// employer's own listing of the same role is never suppressed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function runScan({ mode, args = [], seedTelegramRow = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-tg-fallback-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
`);
    writeFileSync(join(dir, 'data', 'pipeline.md'), seedTelegramRow
      ? '# Pipeline\n\n## Pending\n- [ ] https://t.me/devjobs/12453 | Acme | Backend Engineer\n\n## Processed\n'
      : '# Pipeline\n\n');
    if (seedTelegramRow) {
      writeFileSync(join(dir, 'data', 'scan-history.tsv'),
        'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\n'
        + 'https://t.me/devjobs/12453\t2026-08-24\tlocal-parser\tBackend Engineer\tAcme\tadded\t\n');
    }
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, `title_filter:
  positive:
    - "Backend"
tracked_companies:
  - name: Fixture Feed
    careers_url: https://t.me/s/fixturejobs
    parser:
      command: node
      script: tests/fixtures/telegram-fallback-board.mjs
`);
    const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals, FIXTURE_TG_MODE: mode };
    for (const key of Object.keys(env)) {
      if (key.startsWith('CAREER_OPS_') && key !== 'CAREER_OPS_ROOT' && key !== 'CAREER_OPS_PORTALS') env[key] = '';
    }
    const out = execFileSync(process.execPath, [join(ROOT, 'scan.mjs'), ...args], {
      cwd: dir, env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const p = join(dir, 'data', 'pipeline.md');
    const lines = existsSync(p)
      ? readFileSync(p, 'utf-8').split('\n').filter((l) => /^- \[[ x]\]\s+https?:\/\//.test(l))
      : [];
    return { lines, out };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a runtime scan keeps both Telegram fallback postings for the same company+role (URL-only dedup)', () => {
  const { lines } = runScan({ mode: 'duplicates' });
  assert.equal(lines.length, 2, JSON.stringify(lines));
});

test('a persisted Telegram fallback row does not suppress the employer posting for the same company+role', () => {
  const { lines } = runScan({ mode: 'employer', seedTelegramRow: true });
  const employerLines = lines.filter((l) => /https:\/\/acme\.example\/jobs\/123/.test(l));
  assert.equal(employerLines.length, 1, JSON.stringify(lines));
});

test('--verify neither matches nor seeds the company+role key for Telegram fallback URLs', () => {
  const { lines } = runScan({ mode: 'duplicates', args: ['--verify', '--quiet'] });
  assert.equal(lines.length, 2, JSON.stringify(lines));
});
