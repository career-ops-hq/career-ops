// tests/meta-muse-packet.test.mjs — Unit and CLI tests for Meta Muse Apply Packet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildMetaMusePacket,
  checkBlocklist,
  checkTrackerDuplicates,
  detectAtsFromUrl,
  parseReportMetadata,
  renderMetaMusePacketMarkdown,
  validateApplyUrl,
  validateCredentialRef,
} from '../meta-muse-packet.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'meta-muse-packet.mjs');

const SAMPLE_REPORT = `# Evaluation: Acme Corp — Senior Platform Engineer

**Company:** Acme Corp
**Role:** Senior Platform Engineer
**Score:** 4.5/5
**Decision:** Apply
**Legitimacy:** High Confidence
**URL:** https://boards.greenhouse.io/acme/jobs/12345

## Machine Summary
\`\`\`yaml
company: "Acme Corp"
role: "Senior Platform Engineer"
score: 4.5
final_decision: "Apply"
legitimacy: "High Confidence"
url: "https://boards.greenhouse.io/acme/jobs/12345"
\`\`\`

## G) Posting Legitimacy
Direct company board. Note: no visa sponsorship offered for this role.

## H) Draft Application Answers (draft)
- **Why Acme Corp?** Built distributed Node.js services with 42% latency reduction.
- **Years of Kubernetes?** 4 years in production.
`;

test('validateCredentialRef accepts safe vault/env pointers and rejects raw secrets', () => {
  assert.deepEqual(validateCredentialRef('env:ATS_EMAIL'), {
    scheme: 'env',
    ref: 'ATS_EMAIL',
    pointer: 'env:ATS_EMAIL',
  });
  assert.equal(validateCredentialRef('muse-vault:greenhouse-login').scheme, 'muse-vault');
  assert.equal(validateCredentialRef('keychain:career-ops/workday').scheme, 'keychain');
  assert.equal(validateCredentialRef('1password:Personal/Ashby').scheme, '1password');

  // Reject raw secrets, unknown schemes, traversal, URLs with creds.
  assert.throws(() => validateCredentialRef('muse-vault:sk-1234567890abcdef'), /secret/i);
  assert.throws(() => validateCredentialRef('env:ghp_1234567890abcdefghijkl'), /secret/i);
  assert.throws(() => validateCredentialRef('Bearer eyJhbGciOiJIUzI1NiJ9.abcdefghi.signature1'), /secret/i);
  assert.throws(() => validateCredentialRef('password:mysecretvalue'), /Unsupported|secret/i);
  assert.throws(() => validateCredentialRef('keychain:../etc/passwd'), /Invalid/i);
  assert.throws(() => validateCredentialRef('plain:value'), /Unsupported/i);
  assert.throws(() => validateCredentialRef('env:lowercase_var'), /uppercase/i);
});

test('validateApplyUrl and detectAtsFromUrl enforce HTTPS and identify ATS', () => {
  assert.equal(validateApplyUrl('https://jobs.ashbyhq.com/acme/role'), 'https://jobs.ashbyhq.com/acme/role');
  assert.equal(detectAtsFromUrl('https://boards.greenhouse.io/acme/jobs/1'), 'greenhouse');
  assert.equal(detectAtsFromUrl('https://jobs.lever.co/acme/abc'), 'lever');
  assert.equal(detectAtsFromUrl('https://acme.myworkdayjobs.com/en-US/careers'), 'workday');
  assert.throws(() => validateApplyUrl('http://boards.greenhouse.io/acme/jobs/1'), /non-HTTPS/i);
  assert.throws(() => validateApplyUrl('https://user:pass@boards.greenhouse.io/acme'), /embedded credentials/i);
});

test('checkBlocklist handles company and domain scopes and unreadable lists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-muse-bl-'));
  try {
    const bl = join(dir, 'blocklist.md');
    writeFileSync(bl, [
      '| Company | Scope | Since | Reason |',
      '|---|---|---|---|',
      '| Bad Corp | company | 2026-01-01 | Past issue |',
      '| ibm.com | domain | 2026-02-01 | Do not apply |',
    ].join('\n'));

    assert.equal(checkBlocklist('Bad, Corp.', null, { path: bl, explicit: false }).status, 'hit');
    assert.equal(checkBlocklist('Other', 'https://jobs.ibm.com/role/1', { path: bl, explicit: false }).status, 'hit');
    assert.equal(checkBlocklist('Other', 'https://notibm.com/role/1', { path: bl, explicit: false }).status, 'clear');
    assert.equal(checkBlocklist('Good Co', 'https://boards.greenhouse.io/good/1', { path: bl, explicit: false }).status, 'clear');
    assert.equal(checkBlocklist('Good Co', null, { path: join(dir, 'missing.md'), explicit: true }).status, 'unreadable');
    assert.equal(checkBlocklist('Good Co', null, { path: null, explicit: false }).status, 'absent');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildMetaMusePacket enforces submit:false, detects knock-outs/duplicates, and blocks blacklist hits', () => {
  const apps = [
    '| # | Date | Company | Role | Status | Via | URL |',
    '|---|---|---|---|---|---|---|',
    '| 1 | 2026-10-01 | Acme Corp | Staff SRE | Applied | direct | https://boards.greenhouse.io/acme/jobs/999 |',
  ].join('\n');

  const parsed = parseReportMetadata(SAMPLE_REPORT);
  assert.equal(parsed.company, 'Acme Corp');
  assert.equal(parsed.score, 4.5);
  assert.equal(parsed.draftAnswers.length, 2);

  const packet = buildMetaMusePacket({
    reportMarkdown: SAMPLE_REPORT,
    reportPath: 'reports/001-acme.md',
    credentialRefs: ['muse-vault:greenhouse-login'],
    applicationsMarkdown: apps,
    generatedAt: '2026-12-28T08:00:00Z',
  });

  assert.equal(packet.schema, 'career-ops.meta-muse-apply-packet/v1');
  assert.equal(packet.status, 'needs_review');
  assert.equal(packet.rules.submit, false);
  assert.equal(packet.rules.autoSubmitAllowed, false);
  assert.equal(packet.rules.captchaPolicy, 'stop_and_hand_off');
  assert.equal(packet.preflight.repeatCompanyCount, 1);
  assert.equal(packet.preflight.duplicates.length, 0);
  assert.ok(packet.preflight.knockOutWarnings.some((w) => w.startsWith('sponsorship_or_work_authorization')));

  const dup = checkTrackerDuplicates(
    'Acme Corp',
    'Senior Platform Engineer',
    'https://boards.greenhouse.io/acme/jobs/12345',
    [
      '| # | Date | Company | Role | Status | Via | URL |',
      '|---|---|---|---|---|---|---|',
      '| 2 | 2026-12-01 | Acme Corp | Senior Platform Engineer | Applied | agency | https://boards.greenhouse.io/acme/jobs/12345 |',
    ].join('\n'),
  );
  assert.equal(dup.duplicates.length, 1);
  assert.equal(dup.duplicates[0].via, 'agency');
  assert.equal(dup.duplicates[0].reason, 'same_url');

  const md = renderMetaMusePacketMarkdown(packet);
  assert.ok(md.includes('submit: false'));
  assert.ok(md.includes('muse-vault:greenhouse-login'));
  assert.ok(md.includes('Meta Muse Sentinel Checklist'));

  const blocked = buildMetaMusePacket({
    reportMarkdown: SAMPLE_REPORT,
    reportPath: 'reports/001-acme.md',
    blocklistResult: { status: 'hit', path: 'data/blocklist.md', match: 'Acme Corp', reason: 'Personal rule' },
  });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.preflight.readyToStage, false);
});

test('CLI writes JSON and Markdown packets and refuses --submit and raw secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-muse-cli-'));
  try {
    mkdirSync(join(dir, 'reports'), { recursive: true });
    mkdirSync(join(dir, 'output'), { recursive: true });
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'reports', '001-acme.md'), SAMPLE_REPORT);
    writeFileSync(join(dir, 'output', 'acme.pdf'), '%PDF-1.4 mock');
    writeFileSync(join(dir, 'cv.md'), '# Candidate\n');

    const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: dir };

    // --write outputs both JSON and MD packets
    execFileSync(process.execPath, [
      CLI,
      '--report', 'reports/001-acme.md',
      '--pdf', 'output/acme.pdf',
      '--cred-ref', 'muse-vault:greenhouse-login',
      '--write',
    ], { env, encoding: 'utf-8' });

    const outJson = join(dir, 'output', 'meta-muse-packets', 'acme-corp-senior-platform-engineer.meta-muse.json');
    const outMd = join(dir, 'output', 'meta-muse-packets', 'acme-corp-senior-platform-engineer.meta-muse.md');
    assert.ok(existsSync(outJson));
    assert.ok(existsSync(outMd));
    const parsed = JSON.parse(readFileSync(outJson, 'utf-8'));
    assert.equal(parsed.rules.submit, false);
    assert.equal(parsed.artifacts.tailoredPdfPath, 'output/acme.pdf');

    // --submit must be rejected as an unknown flag
    assert.throws(() => execFileSync(process.execPath, [
      CLI,
      '--report', 'reports/001-acme.md',
      '--submit',
    ], { env, stdio: 'pipe' }));

    // Raw secret in --cred-ref must be rejected
    assert.throws(() => execFileSync(process.execPath, [
      CLI,
      '--report', 'reports/001-acme.md',
      '--cred-ref', 'env:sk-1234567890abcdef',
    ], { env, stdio: 'pipe' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
