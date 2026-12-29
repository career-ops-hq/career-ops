import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  applicationAnswersContentHash,
  formatApplicationAnswersSection,
  parseApplicationAnswersHistory,
  parseApplicationAnswersSection,
  upsertApplicationAnswersSection,
} from '../application-answers.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const SNAPSHOT_A = {
  date: '2026-06-30',
  state: 'submitted',
  freeText: [
    { question: 'Why this role?', answer: 'Original submitted answer A.' },
    { question: 'Trade-off', answer: 'First paragraph.\n\nSecond paragraph.' },
  ],
  selections: [{ question: 'Work auth', selection: 'Yes' }],
  fieldValues: [{ question: 'Comp expectation', answer: '$150k' }],
  files: [{ field: 'CV', path: 'output/cv-a.pdf', version: 'v1' }],
};

const SNAPSHOT_B = {
  date: '2026-07-07',
  state: 'filled',
  freeText: [
    { question: 'Why this role?', answer: 'Revised answer B learned later.' },
    { question: 'Trade-off', answer: 'First paragraph.\n\nSecond paragraph.' },
  ],
  selections: [{ question: 'Work auth', selection: 'Yes' }],
  fieldValues: [{ question: 'Comp expectation', answer: '$165k' }],
  files: [{ field: 'CV', path: 'output/cv-b.pdf', version: 'v2' }],
};

test('submitted answers are preserved verbatim in collapsed history when content changes (#3430)', () => {
  const base = '# Report\n\n## G) Draft\n\ndraft body\n';
  const v1Report = upsertApplicationAnswersSection(base, SNAPSHOT_A);
  const v2Report = upsertApplicationAnswersSection(v1Report, SNAPSHOT_B);

  const current = parseApplicationAnswersSection(v2Report, { strict: true });
  assert.equal(current.freeText[0].answer, 'Revised answer B learned later.');
  assert.equal(current.state, 'filled');

  const history = parseApplicationAnswersHistory(v2Report);
  assert.equal(history.length, 1);
  assert.equal(history[0].version, 1);
  assert.equal(history[0].state, 'submitted');
  assert.equal(history[0].date, '2026-06-30');
  assert.equal(history[0].contentHash, applicationAnswersContentHash(SNAPSHOT_A));
  assert.equal(history[0].freeText[0].answer, 'Original submitted answer A.');
  assert.equal(history[0].freeText[1].answer, 'First paragraph.\n\nSecond paragraph.');
  assert.deepEqual(history[0].files, SNAPSHOT_A.files);

  assert.match(v2Report, /### Version history/);
  assert.match(v2Report, /<details>\s*\n<summary>Version 1 \(2026-06-30, submitted, sha256:/);
  assert.match(v2Report, new RegExp(`\\*\\*Supersedes:\\*\\* Version 1 \\(${applicationAnswersContentHash(SNAPSHOT_A)}\\)`));
});

test('filled (common apply Step 8 path) versions are also preserved on content change, while filled -> submitted promotes cleanly', () => {
  const base = '# Report\n';
  const filledA = upsertApplicationAnswersSection(base, { ...SNAPSHOT_A, state: 'filled' });
  const promotedA = upsertApplicationAnswersSection(filledA, { ...SNAPSHOT_A, state: 'submitted', date: '2026-07-01' });

  // Pure filled -> submitted promotion with identical content must not duplicate A into history.
  assert.equal(parseApplicationAnswersHistory(promotedA).length, 0);
  const promotedParsed = parseApplicationAnswersSection(promotedA, { strict: true });
  assert.equal(promotedParsed.state, 'submitted');
  assert.equal(promotedParsed.date, '2026-07-01');
  assert.match(promotedA, /\*\*Version:\*\* 1/);

  // Content edit after filled (even without submitted promotion) preserves the filled version.
  const replaced = upsertApplicationAnswersSection(filledA, SNAPSHOT_B);
  const history = parseApplicationAnswersHistory(replaced);
  assert.equal(history.length, 1);
  assert.equal(history[0].state, 'filled');
  assert.equal(history[0].freeText[0].answer, 'Original submitted answer A.');
});

test('CLI replay without --state against a submitted section preserves submitted state and date instead of regressing to filled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'answers-3430-'));
  try {
    const reportPath = join(dir, 'report.md');
    const inputPath = join(dir, 'input.json');
    const submittedReport = upsertApplicationAnswersSection('# Report\n', SNAPSHOT_A);
    writeFileSync(reportPath, submittedReport, 'utf8');
    // Omit state (and pass a later date) as an accidental CLI replay would.
    writeFileSync(inputPath, JSON.stringify({
      date: '2026-07-15',
      freeText: SNAPSHOT_A.freeText,
      selections: SNAPSHOT_A.selections,
      fieldValues: SNAPSHOT_A.fieldValues,
      files: SNAPSHOT_A.files,
    }), 'utf8');

    const run = spawnSync(process.execPath, ['application-answers.mjs', '--report', reportPath, '--input', inputPath], {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    const after = readFileSync(reportPath, 'utf8');
    assert.equal(after, submittedReport);
    assert.equal(parseApplicationAnswersSection(after, { strict: true }).state, 'submitted');
    assert.equal(parseApplicationAnswersSection(after, { strict: true }).date, '2026-06-30');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('explicit downgrade from submitted -> filled preserves submitted version in history as a superseded version', () => {
  const submitted = upsertApplicationAnswersSection('# Report\n', SNAPSHOT_A);
  const reopened = upsertApplicationAnswersSection(submitted, { ...SNAPSHOT_A, state: 'filled', date: '2026-07-02' });

  const current = parseApplicationAnswersSection(reopened, { strict: true });
  assert.equal(current.state, 'filled');
  assert.match(reopened, /\*\*Version:\*\* 2/);

  const history = parseApplicationAnswersHistory(reopened);
  assert.equal(history.length, 1);
  assert.equal(history[0].version, 1);
  assert.equal(history[0].state, 'submitted');
  assert.equal(history[0].freeText[0].answer, 'Original submitted answer A.');
});

test('legacy pre-versioning report on disk is archived without a retroactive sealed Content-Hash claim', () => {
  const legacy = `# Report\n\n${formatApplicationAnswersSection(SNAPSHOT_A)}\n## Interview Notes\nKeep me.\n`;
  const updated = upsertApplicationAnswersSection(legacy, SNAPSHOT_B);

  const current = parseApplicationAnswersSection(updated, { strict: true });
  assert.equal(current.freeText[0].answer, 'Revised answer B learned later.');
  assert.match(updated, /\*\*Version:\*\* 1/);

  const history = parseApplicationAnswersHistory(updated);
  assert.equal(history.length, 1);
  assert.equal(history[0].version, null);
  assert.equal(history[0].contentHash, null);
  assert.equal(history[0].observedHash, applicationAnswersContentHash(SNAPSHOT_A));
  assert.match(history[0].provenance, /prior-on-disk/);
  assert.equal(history[0].state, 'submitted');
  assert.equal(history[0].freeText[0].answer, 'Original submitted answer A.');
  assert.ok(updated.endsWith('## Interview Notes\nKeep me.\n'));
});

test('multi-version edits preserve full chain and stay readable to web answers-read + strict parser on CRLF and LF', async () => {
  const v1 = upsertApplicationAnswersSection('# Report\r\n\r\nBody.\r\n', SNAPSHOT_A);
  const v2 = upsertApplicationAnswersSection(v1, SNAPSHOT_B);
  const snapshotC = {
    date: '2026-07-14',
    state: 'submitted',
    freeText: [{ question: 'Why this role?', answer: 'Third revision C.' }],
  };
  const v3 = upsertApplicationAnswersSection(v2, snapshotC);

  assert.ok(v3.includes('\r\n'));
  const webRoot = join(REPO_ROOT, 'web', 'src');
  const webAnswersRead = join(REPO_ROOT, 'web', 'src', 'lib', 'apply', 'answers-read.mjs');
  if (existsSync(webRoot)) {
    assert.ok(existsSync(webAnswersRead), `Expected web mirror module at ${webAnswersRead}`);
    const { readAnswersSection } = await import(pathToFileURL(webAnswersRead).href);
    const webView = readAnswersSection({ parseApplicationAnswersSection }, v3);
    assert.equal(webView.present, true);
    assert.equal(webView.readable, true);
    assert.equal(webView.state, 'submitted');
    assert.equal(webView.freeText[0].answer, 'Third revision C.');
  }

  const history = parseApplicationAnswersHistory(v3);
  assert.equal(history.length, 2);
  assert.equal(history[0].version, 1);
  assert.equal(history[0].freeText[0].answer, 'Original submitted answer A.');
  assert.equal(history[1].version, 2);
  assert.equal(history[1].freeText[0].answer, 'Revised answer B learned later.');
});
