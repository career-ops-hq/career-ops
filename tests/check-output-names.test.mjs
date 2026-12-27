// tests/check-output-names.test.mjs — the output/ filename audit (#6667).
//
// check-output-names.mjs is read-only and soft: it judges only names that
// lead with a report number and carry a date, and never exits non-zero.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// First: it pins a sandbox data root, and generate-pdf.mjs creates output/ in
// the data root when it loads.
import './helpers.mjs';
import { checkOutputNames } from '../check-output-names.mjs';
import { writeUploadCopy } from '../generate-pdf.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function withTree(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-check-names-'));
  try {
    mkdirSync(join(dir, 'reports'));
    mkdirSync(join(dir, 'output'));
    writeFileSync(join(dir, 'reports', '024-zep-2026-11-07.md'), '# r\n');
    for (const f of files) writeFileSync(join(dir, 'output', f), 'x');
    return fn(join(dir, 'output'), join(dir, 'reports'), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('standard names pass', () => {
  withTree([
    '024-zep-cv-david-gitman-2026-11-07.pdf',
    '024-zep-cover-david-gitman-2026-11-07.pdf',
    '024-zep-cv-david-gitman-2026-11-07-ats.html',
  ], (out, rep) => {
    const r = checkOutputNames(out, rep);
    assert.equal(r.checked, 3);
    assert.deepEqual(r.findings, []);
  });
});

test('company part may be shorter or longer than the report slug, on a hyphen boundary', () => {
  withTree([
    '024-zep-cv-david-gitman-2026-11-07.pdf',                       // equal
    '024-zep-head-of-fde-cv-david-gitman-2026-11-07.pdf',           // role kept in the name
    '330-veeva-cv-david-gitman-2026-11-01.pdf',                     // report slug is veeva-systems
    '330-veeva-systems-cover-david-gitman-2026-11-01.pdf',          // equal
    '257-figure-technology-solutions-cv-david-gitman-2026-10-20.pdf', // report slug is figure
    '024-zeppelin-cv-david-gitman-2026-11-07.pdf',                  // not a hyphen boundary
    '330-vee-cv-david-gitman-2026-11-01.pdf',                       // not a hyphen boundary
    '330-acme-cv-david-gitman-2026-11-01.pdf',                      // different company
  ], (out, rep) => {
    writeFileSync(join(rep, '330-veeva-systems-2026-11-01.md'), '# r\n');
    writeFileSync(join(rep, '257-figure-2026-10-20.md'), '# r\n');
    const codes = Object.fromEntries(checkOutputNames(out, rep).findings.map((f) => [f.file, f.code]));
    assert.deepEqual(codes, {
      '024-zeppelin-cv-david-gitman-2026-11-07.pdf': 'slug-mismatch',
      '330-vee-cv-david-gitman-2026-11-01.pdf': 'slug-mismatch',
      '330-acme-cv-david-gitman-2026-11-01.pdf': 'slug-mismatch',
    });
  });
});

test('legacy and undated names are ignored', () => {
  withTree([
    'cv-david-gitman-zep-2026-11-07.pdf',
    'zep-engineer-cover.pdf',
    '024-zep-cv-david-gitman.html', // report-led but undated: legacy intermediate
    'notes.txt',
  ], (out, rep) => {
    const r = checkOutputNames(out, rep);
    assert.equal(r.checked, 0);
    assert.deepEqual(r.findings, []);
  });
});

test('flags slug mismatch, unknown report and unparseable names', () => {
  withTree([
    '024-acme-cv-david-gitman-2026-11-07.pdf',
    '099-zep-cv-david-gitman-2026-11-07.pdf',
    '024-zep-resume-2026-11-07.pdf',
  ], (out, rep) => {
    const codes = Object.fromEntries(checkOutputNames(out, rep).findings.map((f) => [f.file, f.code]));
    assert.equal(codes['024-acme-cv-david-gitman-2026-11-07.pdf'], 'slug-mismatch');
    assert.equal(codes['099-zep-cv-david-gitman-2026-11-07.pdf'], 'unknown-report');
    assert.equal(codes['024-zep-resume-2026-11-07.pdf'], 'not-standard');
  });
});

test('output/diagnostics/ is allowed; an unknown subdirectory is reported', () => {
  withTree([], (out, rep) => {
    mkdirSync(join(out, 'diagnostics'));
    writeFileSync(join(out, 'diagnostics', '024-zep-company-history.json'), '{}');
    assert.deepEqual(checkOutputNames(out, rep).findings, []);
    mkdirSync(join(out, 'scratch'));
    const r = checkOutputNames(out, rep);
    assert.deepEqual(r.findings.map((f) => [f.file, f.code]), [['scratch', 'unexpected-subdir']]);
    // report only: both directories and the file inside are untouched
    assert.deepEqual(readdirSync(out).sort(), ['diagnostics', 'scratch']);
    assert.deepEqual(readdirSync(join(out, 'diagnostics')), ['024-zep-company-history.json']);
  });
});

// #7582 added the upload copies two days after #7003 added this audit, so once
// a copy existed the audit reported a folder career-ops had written itself.
// The real writer makes the folder here, so renaming it there fails this test.
test('the folder generate-pdf.mjs writes upload copies to is allowed; a near-miss is reported', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-check-names-'));
  try {
    const out = join(dir, 'output');
    const rep = join(dir, 'reports');
    mkdirSync(out);
    mkdirSync(rep);
    writeFileSync(join(rep, '024-acme-2026-11-07.md'), '# r\n');
    const pdf = join(out, '024-acme-cv-jane-doe-2026-11-07.pdf');
    writeFileSync(pdf, 'x');
    await writeUploadCopy(pdf, { fullName: 'Jane Doe', role: 'Engineer', workspaceRoot: dir });
    assert.deepEqual(readdirSync(out).sort(), ['024-acme-cv-jane-doe-2026-11-07.pdf', 'upload']);
    assert.deepEqual(checkOutputNames(out, rep), { checked: 1, findings: [] });

    mkdirSync(join(out, 'upload-024'));
    assert.deepEqual(
      checkOutputNames(out, rep).findings.map((f) => [f.file, f.code]),
      [['upload-024', 'unexpected-subdir']],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('github-evidence scan outputs are the one exempt name; near-misses are flagged', () => {
  withTree([
    'github-evidence-2026-11-07.json',
    'github-evidence-2026-11-07.md',
    'github-evidence-2026-1-07.json',   // wrong date shape
    'github-evidence-2026-11-07.pdf',   // other extension
    'github-evidence-2026-11-07-ats.md', // trailing variant
    'github-evidence.json',             // no date
    'git-evidence-2026-11-07.json',     // different prefix: legacy name, ignored as before
  ], (out, rep) => {
    const r = checkOutputNames(out, rep);
    assert.deepEqual(
      r.findings.map((f) => [f.file, f.code]).sort(),
      [
        ['github-evidence-2026-1-07.json', 'not-standard'],
        ['github-evidence-2026-11-07-ats.md', 'not-standard'],
        ['github-evidence-2026-11-07.pdf', 'not-standard'],
        ['github-evidence.json', 'not-standard'],
      ],
    );
  });
});

test('a missing output directory is not an error', () => {
  withTree([], (out, rep, dir) => {
    assert.deepEqual(checkOutputNames(join(dir, 'nope'), rep), { checked: 0, findings: [] });
  });
});

test('the checker never writes to output/', () => {
  withTree(['024-acme-cv-david-gitman-2026-11-07.pdf'], (out, rep) => {
    const before = readdirSync(out).sort();
    checkOutputNames(out, rep);
    assert.deepEqual(readdirSync(out).sort(), before);
  });
});

test('CLI exits 0 even when there are findings', () => {
  withTree(['024-acme-cv-david-gitman-2026-11-07.pdf'], (_o, _r, dir) => {
    const res = spawnSync(process.execPath, ['check-output-names.mjs', '--summary'], {
      cwd: ROOT,
      env: { ...process.env, CAREER_OPS_ROOT: dir },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /1 of 1 report-numbered artifact/);
  });
});

test('report-shaped directories cannot satisfy or shadow real reports', () => {
  const valid = '024-zep-cv-dana-quinn-2026-11-07.pdf';
  const orphan = '099-acme-cv-dana-quinn-2026-11-07.pdf';
  withTree([valid, orphan], (out, rep) => {
    mkdirSync(join(rep, '024-acme-2026-11-07.md'));
    mkdirSync(join(rep, '099-acme-2026-11-07.md'));

    const result = checkOutputNames(out, rep);
    assert.equal(result.checked, 2);
    assert.deepEqual(result.findings.map(({ file, code }) => [file, code]), [
      [orphan, 'unknown-report'],
    ]);
  });
});

test('an artifact with report number zero is malformed', () => {
  const file = '000-acme-cv-dana-quinn-2026-11-07.pdf';
  withTree([file], (out, rep) => {
    const result = checkOutputNames(out, rep);
    assert.equal(result.checked, 1);
    assert.deepEqual(result.findings.map(({ code }) => code), ['not-standard']);
  });
});

test('an impossible report date cannot hide a missing report', () => {
  const artifact = '099-acme-cv-dana-quinn-2026-11-07.pdf';
  withTree([artifact], (out, reports) => {
    writeFileSync(join(reports, '099-acme-2026-02-30.md'), '# Report');
    const result = checkOutputNames(out, reports);
    assert.deepEqual(result.findings.map(({ code }) => code), ['unknown-report']);
  });
});
