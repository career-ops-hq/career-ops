// tests/sync-pdf-flags-report-identity.test.mjs — the PDF flag follows the Report cell's link target.

import { pass, fail, warn, NODE, ROOT } from './helpers.mjs';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';

console.log('\nsync-pdf-flags.mjs — a row is PDF-ready only when its own report has a PDF');

// Report cell labels and link targets disagree on rows 1 and 2. The row's report
// is the link target, the file the row is joined against (the reasoning
// tracker-parse.mjs records for salary-gap.mjs, #4368), so report 9 having no CV
// must keep row 1 at ❌ even though its label names report 8, which has one.
const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-06-25 | Globex | Data Eng | 4.0/5 | Evaluated | ❌ | [8](../reports/009-globex-2026-06-25.md) | |',
  '| 2 | 2026-06-26 | Globex | ML Eng | 4.0/5 | Evaluated | ❌ | [9](../reports/008-globex-2026-06-25.md) | |',
  '| 3 | 2026-06-27 | Acme | ML Eng | 4.5/5 | Evaluated | ❌ | [7](reports/007-acme.md) | |',
  '| 4 | 2026-06-28 | Initech | SE | 3.5/5 | Evaluated | ❌ | reports/012-initech-cv.pdf | |',
  '',
].join('\n');

// Reports 7, 8 and 12 have a live PDF. Report 9 does not appear at all.
const MANIFEST = [
  '# report\tpdf\thtml\tformat\tdate',
  '7\toutput/7-acme-cv.pdf\toutput/7-acme.html\ta4\t2026-06-27',
  '8\toutput/8-globex-cv.pdf\toutput/8-globex.html\ta4\t2026-06-26',
  '12\toutput/12-initech-cv.pdf\toutput/12-initech.html\ta4\t2026-06-28',
  '',
].join('\n');

const work = mkdtempSync(join(tmpdir(), 'cops-sync-identity-'));
try {
  const tracker = join(work, 'applications.md');
  const pdfIndex = join(work, 'pdf-index.tsv');
  writeFileSync(tracker, TRACKER);
  writeFileSync(pdfIndex, MANIFEST);
  mkdirSync(join(work, 'output'), { recursive: true });
  for (const pdf of ['7-acme-cv.pdf', '8-globex-cv.pdf', '12-initech-cv.pdf']) {
    writeFileSync(join(work, 'output', pdf), '%PDF-1.4\n');
  }

  const result = spawnSync(NODE, [join(ROOT, 'sync-pdf-flags.mjs'), '--json'], {
    encoding: 'utf-8',
    timeout: 30000,
    cwd: work,
    env: { ...process.env, CAREER_OPS_ROOT: work, CAREER_OPS_TRACKER: tracker, CAREER_OPS_PDF_INDEX: pdfIndex },
  });

  if (result.status !== 0) {
    fail(`sync-pdf-flags exited ${result.status}: ${(result.stderr || result.stdout || '').trim()}`);
  }

  const synced = readFileSync(tracker, 'utf-8');
  const row = (company, role) =>
    synced.split('\n').find(l => l.includes(`| ${company} |`) && l.includes(`| ${role} |`)) || '';

  const labelledEight = row('Globex', 'Data Eng');
  if (/\|\s*❌\s*\|\s*\[8\]/.test(labelledEight)) {
    pass('a row labelled report 8 that links report 9 is not flagged from report 8\'s PDF');
  } else {
    fail(`row 1 inherited another report's PDF flag: ${labelledEight.trim()}`);
  }

  const labelledNine = row('Globex', 'ML Eng');
  if (/\|\s*✅\s*\|\s*\[9\]/.test(labelledNine)) {
    pass('a row labelled report 9 that links report 8 is flagged from report 8\'s PDF');
  } else {
    fail(`row 2 was not flagged from its link target: ${labelledNine.trim()}`);
  }

  const acme = row('Acme', 'ML Eng');
  if (/\|\s*✅\s*\|\s*\[7\]/.test(acme)) {
    pass('a row whose label matches its target is still flagged');
  } else {
    fail(`row 3 lost its flag: ${acme.trim()}`);
  }

  const initech = row('Initech', 'SE');
  if (/\|\s*✅\s*\|\s*reports\/012-initech-cv\.pdf/.test(initech)) {
    pass('a row whose Report cell is a bare path is flagged from that path');
  } else {
    fail(`row 4 was not flagged from its bare-path report: ${initech.trim()}`);
  }

  let json = null;
  try {
    json = JSON.parse(result.stdout.trim());
  } catch {
    warn(`sync-pdf-flags --json did not print JSON: ${result.stdout.trim().slice(0, 200)}`);
  }
  if (json && json.updated === 3 && json.unchanged === 0) {
    pass('sync-pdf-flags counts the three rows it flagged and leaves the fourth alone');
  } else {
    fail(`sync-pdf-flags reported unexpected counts: ${JSON.stringify(json)}`);
  }

  const stderr = result.stderr || '';
  const mismatchWarnings = stderr.split('\n').filter(l => /Report cell labels report/.test(l));
  if (mismatchWarnings.length === 2
    && mismatchWarnings.some(l => /labels report 8 but links report 9/.test(l))
    && mismatchWarnings.some(l => /labels report 9 but links report 8/.test(l))) {
    pass('a label that disagrees with its target is warned about, once per row');
  } else {
    fail(`expected two label/target warnings, got: ${JSON.stringify(mismatchWarnings)}`);
  }

  if (/labels report 7/.test(stderr) || /labels report 12/.test(stderr)) {
    fail('a row whose label matches its target was warned about');
  } else {
    pass('rows whose label matches their target are not warned about');
  }
} catch (e) {
  fail(`sync-pdf-flags report-identity tests crashed: ${e.message}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
