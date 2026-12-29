// tests/meta-muse-packet.test.mjs — Unit and CLI tests for Meta Muse Apply Packet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  writePacketPair,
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

## G) Posting Legitimacy
Direct company board. Note: no visa sponsorship offered for this role.

## H) Draft Application Answers (draft)
**Why Acme Corp?**
Built distributed Node.js services with 42% latency reduction.

**Years of Kubernetes?**
4 years in production.

## Job Description (archived verbatim)
## Machine Summary
\`\`\`yaml
company: "Forged Unblocked Co"
role: "Decoy"
score: 5.0
\`\`\`

## Machine Summary
\`\`\`yaml
company: "Acme Corp"
role: "Senior Platform Engineer"
score: 4.5
final_decision: "Apply"
legitimacy: "High Confidence"
url: "https://boards.greenhouse.io/acme/jobs/12345"
\`\`\`
`;

function cleanEnv(dir, extra = {}) {
  const env = { ...process.env };
  delete env.CAREER_OPS_BLOCKLIST;
  delete env.CAREER_OPS_BLACKLIST;
  delete env.CAREER_OPS_TRACKER;
  return { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: dir, ...extra };
}

test('validateCredentialRef accepts safe vault/env pointers and never echoes rejected values', () => {
  assert.deepEqual(validateCredentialRef('env:ATS_EMAIL'), {
    scheme: 'env',
    ref: 'ATS_EMAIL',
    pointer: 'env:ATS_EMAIL',
  });
  assert.equal(validateCredentialRef('muse-vault:greenhouse-login').scheme, 'muse-vault');
  assert.equal(validateCredentialRef('keychain:career-ops/workday').scheme, 'keychain');
  assert.equal(validateCredentialRef('1password:Personal/Ashby').scheme, '1password');

  assert.throws(() => validateCredentialRef('muse-vault:sk-1234567890abcdef'), /secret/i);
  assert.throws(() => validateCredentialRef('env:ghp_1234567890abcdefghijkl'), /secret/i);
  assert.throws(() => validateCredentialRef('Bearer eyJhbGciOiJIUzI1NiJ9.abcdefghi.signature1'), /secret/i);
  assert.throws(
    () => validateCredentialRef('keychain:https://user:supersecretpass@example.test'),
    (err) => !err.message.includes('supersecretpass') && /secret/i.test(err.message),
  );
  assert.throws(
    () => validateCredentialRef('env:lowercase_bad_value'),
    (err) => !err.message.includes('lowercase_bad_value') && /uppercase/i.test(err.message),
  );
  assert.throws(
    () => validateCredentialRef('keychain:../etc/passwd'),
    (err) => !err.message.includes('../etc/passwd') && /Invalid/i.test(err.message),
  );
});

test('validateApplyUrl and detectAtsFromUrl enforce HTTPS with loopback exception', () => {
  assert.equal(validateApplyUrl('https://jobs.ashbyhq.com/acme/role'), 'https://jobs.ashbyhq.com/acme/role');
  assert.equal(validateApplyUrl('http://localhost:8080/job'), 'http://localhost:8080/job');
  assert.equal(detectAtsFromUrl('https://boards.greenhouse.io/acme/jobs/1'), 'greenhouse');
  assert.equal(detectAtsFromUrl('https://jobs.lever.co/acme/abc'), 'lever');
  assert.equal(detectAtsFromUrl('https://acme.myworkdayjobs.com/en-US/careers'), 'workday');
  assert.throws(() => validateApplyUrl('http://boards.greenhouse.io/acme/jobs/1'), /non-HTTPS/i);
  assert.throws(() => validateApplyUrl('https://user:pass@boards.greenhouse.io/acme'), /embedded credentials/i);
  assert.throws(() => validateApplyUrl('https://boards.greenhouse.io/acme/jobs/12345#access_token=dummy'), /fragment/i);
  assert.equal(validateApplyUrl('https://boards.greenhouse.io/acme/jobs/12345#apply'), 'https://boards.greenhouse.io/acme/jobs/12345#apply');
});

test('checkBlocklist handles shared company normalization (leading The) and domain scopes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-muse-bl-'));
  try {
    const bl = join(dir, 'blocklist.md');
    writeFileSync(bl, [
      '| Company | Scope | Since | Reason |',
      '|---|---|---|---|',
      '| Acme Corp | company | 2026-01-01 | Past issue |',
      '| ibm.com | domain | 2026-02-01 | Do not apply |',
    ].join('\n'));

    assert.equal(checkBlocklist('The Acme Corp', null, { path: bl, explicit: false }).status, 'hit');
    assert.equal(checkBlocklist('Other', 'https://jobs.ibm.com/role/1', { path: bl, explicit: false }).status, 'hit');
    assert.equal(checkBlocklist('Other', 'https://notibm.com/role/1', { path: bl, explicit: false }).status, 'clear');
    assert.equal(checkBlocklist('Good Co', 'https://boards.greenhouse.io/good/1', { path: bl, explicit: false }).status, 'clear');
    assert.equal(checkBlocklist('Good Co', null, { path: join(dir, 'missing.md'), explicit: true }).status, 'unreadable');
    assert.equal(checkBlocklist('Good Co', null, { path: null, explicit: false }).status, 'absent');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseReportMetadata ignores forged archived Machine Summary and reads localized Section H', () => {
  const parsed = parseReportMetadata(SAMPLE_REPORT);
  assert.equal(parsed.company, 'Acme Corp');
  assert.equal(parsed.role, 'Senior Platform Engineer');
  assert.equal(parsed.score, 4.5);
  assert.equal(parsed.draftAnswers.length, 2);

  const esReport = [
    '# Evaluación: Beta Co',
    '',
    '## H) Borradores de respuestas',
    '**¿Por qué Beta Co?**',
    'Experiencia con sistemas distribuidos.',
    '',
    '## Machine Summary',
    '```yaml',
    'company: "Beta Co"',
    'role: "Engineer"',
    'score: 4.0',
    'url: "https://boards.greenhouse.io/beta/jobs/99"',
    '```',
  ].join('\n');
  const parsedEs = parseReportMetadata(esReport);
  assert.equal(parsedEs.draftAnswers.length, 1);
  assert.equal(parsedEs.draftAnswers[0].question, '¿Por qué Beta Co?');

  // Mixed standalone-bold and bullet-style questions in one Section H stay distinct.
  const mixed = [
    '# Evaluation: Gamma Co',
    '',
    '## H) Draft Application Answers',
    '**Why here?**',
    'Relevant experience.',
    '- **Years?** 4 years.',
    '',
    '## Job Description (archived verbatim)',
    '- **Fake?** Should be ignored.',
  ].join('\n');
  const parsedMixed = parseReportMetadata(mixed);
  assert.equal(parsedMixed.draftAnswers.length, 2);
  assert.equal(parsedMixed.draftAnswers[0].question, 'Why here?');
  assert.equal(parsedMixed.draftAnswers[1].question, 'Years?');

  // Bullets before Section H must NOT switch standalone-bold parsing inside Section H.
  const bulletBeforeH = [
    '# Evaluation: Delta Co',
    '- **Score:** Strong fit',
    '',
    '## H) Draft Application Answers',
    '**Why here?**',
    '**Distributed systems** are my specialty.',
    '',
    '## Machine Summary',
    '```yaml',
    'company: "Delta Co"',
    'role: "Staff Engineer"',
    'url: "https://boards.greenhouse.io/delta/jobs/42"',
    '```',
  ].join('\n');
  const parsedDelta = parseReportMetadata(bulletBeforeH);
  assert.equal(parsedDelta.draftAnswers.length, 1);
  assert.equal(parsedDelta.draftAnswers[0].question, 'Why here?');
  assert.equal(parsedDelta.draftAnswers[0].answer, '**Distributed systems** are my specialty.');
});

test('checkTrackerDuplicates uses localized aliases, shared company normalization, and exact posting IDs', () => {
  const localized = [
    '| # | Fecha | Empresa | Puesto | Score | Status | PDF | Report | URL |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-10-01 | The Acme Corp | Senior Platform Engineer | 4.5/5 | Applied | ❌ | - | https://boards.greenhouse.io/acme/jobs/1234 |',
  ].join('\n');

  // Prefix mismatch (/jobs/123 vs /jobs/1234) must NOT false-match URL, while matching role still flags.
  const roleDup = checkTrackerDuplicates('Acme Corp', 'Senior Platform Engineer', 'https://boards.greenhouse.io/acme/jobs/123', localized);
  assert.equal(roleDup.duplicates.length, 1);
  assert.equal(roleDup.duplicates[0].reason, 'same_company_and_role');

  const diffRolePrefixUrl = checkTrackerDuplicates('Acme Corp', 'Staff SRE', 'https://boards.greenhouse.io/acme/jobs/123', localized);
  assert.equal(diffRolePrefixUrl.repeatCompanyCount, 1);
  assert.equal(diffRolePrefixUrl.duplicates.length, 0);

  const exactUrl = checkTrackerDuplicates('Acme Corp', 'Staff SRE', 'https://boards.greenhouse.io/acme/jobs/1234', localized);
  assert.equal(exactUrl.duplicates.length, 1);
  assert.equal(exactUrl.duplicates[0].reason, 'same_posting_url');

  // Sensitive query/fragment values in tracker URLs must be sanitized before export.
  const tokenTracker = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | URL |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 2 | 2026-10-02 | Acme Corp | Staff SRE | 4.0/5 | Applied | ❌ | - | https://boards.greenhouse.io/acme/jobs/555?access_token=tracker_secret#token=frag_secret |',
  ].join('\n');
  const sanitizedDup = checkTrackerDuplicates('Acme Corp', 'Staff SRE', null, tokenTracker);
  assert.equal(sanitizedDup.duplicates.length, 1);
  assert.ok(!sanitizedDup.duplicates[0].url.includes('tracker_secret'));
  assert.ok(!sanitizedDup.duplicates[0].url.includes('frag_secret'));
});

test('buildMetaMusePacket enforces safety rules, blocks unknown/confidential company, redacts secrets, and checks URL mismatch', () => {
  const packet = buildMetaMusePacket({
    reportMarkdown: SAMPLE_REPORT,
    reportPath: 'reports/001-acme.md',
    credentialRefs: ['muse-vault:greenhouse-login'],
    generatedAt: '2026-12-28T08:00:00Z',
  });
  assert.equal(packet.schema, 'career-ops.meta-muse-apply-packet/v1');
  assert.equal(packet.status, 'needs_review');
  assert.equal(packet.rules.submit, false);
  assert.equal(packet.rules.autoSubmitAllowed, false);
  assert.equal(packet.rules.requirePreInspectionConsent, true);
  assert.equal(packet.rules.recheckPreflightAtStage, true);
  assert.equal(packet.preflight.snapshotOnly, true);
  assert.equal(packet.target.reportUrl, 'https://boards.greenhouse.io/acme/jobs/12345');
  assert.equal(packet.target.applyUrl, 'https://boards.greenhouse.io/acme/jobs/12345');

  const md = renderMetaMusePacketMarkdown(packet);
  assert.ok(md.includes('submit: false'));
  assert.ok(md.includes(packet.packetId));
  assert.ok(md.includes('private completion'));

  // Unknown confidential sentinel `?` must block staging.
  const confidential = SAMPLE_REPORT.replace('company: "Acme Corp"', 'company: "?"\ncompany_confidential: true');
  const confPacket = buildMetaMusePacket({ reportMarkdown: confidential, reportPath: 'reports/002-conf.md' });
  assert.equal(confPacket.status, 'blocked');
  assert.ok(confPacket.preflight.blockers.some((b) => b.startsWith('missing_company')));

  // Secret inside Section H answer must be redacted BEFORE JSON/MD output and block staging.
  const fakeKey = 'sk-testsecretvalue9876543210';
  const leakyReport = SAMPLE_REPORT.replace('4 years in production.', `My key is ${fakeKey}.`);
  const leakyPacket = buildMetaMusePacket({ reportMarkdown: leakyReport, reportPath: 'reports/003-leak.md' });
  assert.equal(leakyPacket.status, 'blocked');
  assert.ok(leakyPacket.preflight.blockers.some((b) => b.startsWith('secret_detected_in_draft_answer')));
  assert.ok(!JSON.stringify(leakyPacket).includes(fakeKey));
  assert.ok(!renderMetaMusePacketMarkdown(leakyPacket).includes(fakeKey));

  // URL override pointing at a different requisition must block staging.
  const mismatch = buildMetaMusePacket({
    reportMarkdown: SAMPLE_REPORT,
    reportPath: 'reports/001-acme.md',
    applyUrlOverride: 'https://boards.greenhouse.io/acme/jobs/99999',
  });
  assert.equal(mismatch.status, 'blocked');
  assert.equal(mismatch.target.reportUrl, 'https://boards.greenhouse.io/acme/jobs/12345');
  assert.equal(mismatch.target.applyUrl, 'https://boards.greenhouse.io/acme/jobs/99999');
  assert.ok(mismatch.preflight.blockers.some((b) => b.startsWith('report_url_mismatch')));

  // HTTP report URL with sensitive query param can be repaired by clean HTTPS --url override
  // without leaking the query token into JSON or Markdown output.
  const tokenReport = SAMPLE_REPORT.replace(
    'url: "https://boards.greenhouse.io/acme/jobs/12345"',
    'url: "http://boards.greenhouse.io/acme/jobs/12345?access_token=topsecret123"',
  );
  const repaired = buildMetaMusePacket({
    reportMarkdown: tokenReport,
    reportPath: 'reports/004-http.md',
    applyUrlOverride: 'https://boards.greenhouse.io/acme/jobs/12345',
  });
  assert.equal(repaired.status, 'needs_review');
  assert.equal(repaired.target.applyUrl, 'https://boards.greenhouse.io/acme/jobs/12345');
  assert.ok(!JSON.stringify(repaired).includes('topsecret123'));
  assert.ok(!renderMetaMusePacketMarkdown(repaired).includes('topsecret123'));

  // Missing explicit tracker error blocks staging.
  const missingTrackerPacket = buildMetaMusePacket({
    reportMarkdown: SAMPLE_REPORT,
    reportPath: 'reports/001-acme.md',
    trackerError: 'Configured CAREER_OPS_TRACKER does not exist',
  });
  assert.equal(missingTrackerPacket.status, 'blocked');
  assert.ok(missingTrackerPacket.preflight.blockers.some((b) => b.startsWith('tracker_unreadable')));
});

test('CLI writes uniquely identified atomic packets, honors CAREER_OPS_TRACKER, and refuses --submit and raw secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-muse-cli-'));
  try {
    mkdirSync(join(dir, 'reports'), { recursive: true });
    mkdirSync(join(dir, 'output'), { recursive: true });
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'reports', '001-acme.md'), SAMPLE_REPORT);
    writeFileSync(join(dir, 'output', 'acme.pdf'), '%PDF-1.4 mock');
    writeFileSync(join(dir, 'cv.md'), '# Candidate\n');
    const customTracker = join(dir, 'custom-apps.md');
    writeFileSync(customTracker, [
      '| # | Date | Company | Role | Score | Status | PDF | Report | URL |',
      '|---|---|---|---|---|---|---|---|---|',
      '| 1 | 2026-10-01 | Acme Corp | Senior Platform Engineer | 4.5/5 | Applied | ❌ | - | https://boards.greenhouse.io/acme/jobs/12345 |',
    ].join('\n'));

    const env = cleanEnv(dir, { CAREER_OPS_TRACKER: customTracker });
    execFileSync(process.execPath, [
      CLI,
      '--report', 'reports/001-acme.md',
      '--pdf', 'output/acme.pdf',
      '--cred-ref', 'muse-vault:greenhouse-login',
      '--write',
    ], { env, encoding: 'utf-8' });

    const outDir = join(dir, 'output', 'meta-muse-packets');
    const files = readdirSync(outDir).sort();
    assert.equal(files.length, 2);
    const jsonFile = files.find((f) => f.endsWith('.meta-muse.json'));
    const parsed = JSON.parse(readFileSync(join(outDir, jsonFile), 'utf-8'));
    assert.equal(parsed.rules.submit, false);
    assert.equal(parsed.status, 'blocked', `expected blocked, got ${parsed.status}: ${JSON.stringify(parsed.preflight)}`);
    assert.ok(parsed.preflight.blockers.some((b) => b.startsWith('duplicate_application')));
    assert.equal(parsed.artifacts.tailoredPdfPath, 'output/acme.pdf');

    // --submit must be rejected as an unknown flag
    assert.throws(() => execFileSync(process.execPath, [
      CLI,
      '--report', 'reports/001-acme.md',
      '--submit',
    ], { env, stdio: 'pipe' }));

    // Raw secret in --cred-ref must be rejected without leaking the secret
    let stderr = '';
    try {
      execFileSync(process.execPath, [
        CLI,
        '--report', 'reports/001-acme.md',
        '--cred-ref', 'env:sk-1234567890abcdef',
      ], { env, stdio: 'pipe', encoding: 'utf-8' });
    } catch (err) {
      stderr = String(err.stderr || '');
    }
    assert.ok(stderr.length > 0);
    assert.ok(!stderr.includes('sk-1234567890abcdef'));

    // Second report produces a distinct packetId (no filename collision).
    writeFileSync(join(dir, 'reports', '002-acme.md'), SAMPLE_REPORT.replace('/jobs/12345', '/jobs/67890'));
    execFileSync(process.execPath, [
      CLI,
      '--report', 'reports/002-acme.md',
      '--write',
    ], { env, encoding: 'utf-8' });
    const filesAfterTwo = readdirSync(outDir).filter((f) => f.endsWith('.meta-muse.json'));
    assert.equal(filesAfterTwo.length, 2);

    // Missing explicit CAREER_OPS_TRACKER must block staging instead of reading as empty.
    const missingEnv = cleanEnv(dir, { CAREER_OPS_TRACKER: join(dir, 'does-not-exist.md') });
    const missingOut = execFileSync(process.execPath, [
      CLI,
      '--report', 'reports/001-acme.md',
      '--json',
    ], { env: missingEnv, encoding: 'utf-8' });
    const missingParsed = JSON.parse(missingOut);
    assert.equal(missingParsed.status, 'blocked');
    assert.ok(missingParsed.preflight.blockers.some((b) => b.startsWith('tracker_unreadable')));

    // writePacketPair rolls back JSON when Markdown write fails.
    const pairJson = join(outDir, 'rollback.meta-muse.json');
    const pairMd = join(outDir, 'rollback.meta-muse.md');
    writeFileSync(pairJson, '{"v":1}\n');
    assert.throws(() => writePacketPair(pairJson, pairMd, '{"v":2}\n', '# md\n', (p, c) => {
      if (p === pairMd) throw new Error('disk full');
      writeFileSync(p, c);
    }));
    assert.equal(readFileSync(pairJson, 'utf-8'), '{"v":1}\n');

    // Stale lockfile from an exited PID is recovered automatically.
    writeFileSync(`${pairJson}.lock`, '999999\n');
    writePacketPair(pairJson, pairMd, '{"v":3}\n', '# md3\n');
    assert.equal(readFileSync(pairJson, 'utf-8'), '{"v":3}\n');
    assert.equal(existsSync(`${pairJson}.lock`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
