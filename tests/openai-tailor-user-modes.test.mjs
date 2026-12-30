// tests/openai-tailor-user-modes.test.mjs — openai-tailor sends the model the
// user's modes/_profile.md and modes/_custom.md.
//
// modes/pdf.md, which openai-tailor inlines as the tailoring procedure, tells
// the model to take the exit narrative from modes/_profile.md (Step 10) and to
// apply the house rules in modes/_custom.md before generating. openai-eval.mjs,
// the step before it, reads both files from the data root. openai-tailor read
// neither, so a tailored CV ignored the user's targeting and house rules.
//
// This drives the real CLI against a loopback endpoint that records each
// request body.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenOnSafePort } from './helpers/listen-safe-port.mjs';
import { NODE, ROOT } from './helpers.mjs';
import { BANNED_PHRASES } from '../cv-voice.mjs';

const HTML = '<!DOCTYPE html><html><body><h1>Test Candidate</h1></body></html>';
const bodies = [];
const server = createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    bodies.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: HTML }, finish_reason: 'stop' }] }));
  });
});
await listenOnSafePort(server);
const base = `http://127.0.0.1:${server.address().port}/v1`;

const scratchDirs = [];
after(() => {
  server.close();
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

/** A data root (also the child's cwd) holding the given files. */
function makeRoot(files) {
  const root = mkdtempSync(join(tmpdir(), 'cops-openai-tailor-modes-'));
  scratchDirs.push(root);
  mkdirSync(join(root, 'config'), { recursive: true });
  mkdirSync(join(root, 'modes'), { recursive: true });
  const all = {
    'cv.md': '# Test Candidate\n\n## Experience\n',
    'config/profile.yml': 'candidate:\n  full_name: Test Candidate\n',
    'jd.txt': 'Senior Platform Engineer at Acme. Build and run the payments APIs.',
    'report.md': '# Acme: Senior Platform Engineer\n',
    ...files,
  };
  for (const [rel, text] of Object.entries(all)) writeFileSync(join(root, rel), text);
  return root;
}

/** Run openai-tailor once; resolves with the exit code, output and the request body. */
function run(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OPENAI_|CAREER_OPS_)/.test(k)));
  Object.assign(env, { CAREER_OPS_ROOT: root, OPENAI_API_KEY: 'test-key-not-real' });
  const before = bodies.length;
  const argv = [
    join(ROOT, 'openai-tailor.mjs'),
    '--url', base, '--model', 'test/model',
    '--jd', join(root, 'jd.txt'), '--report', join(root, 'report.md'),
  ];
  return new Promise((resolve) => {
    execFile(NODE, argv, { cwd: root, timeout: 30000, env }, (err, stdout, stderr) => {
      resolve({
        code: err ? (err.code ?? 1) : 0,
        out: stdout + stderr,
        body: bodies.length > before ? bodies[bodies.length - 1] : '',
      });
    });
  });
}

test('the request carries modes/_profile.md and modes/_custom.md from the data root', async () => {
  const root = makeRoot({
    'modes/_profile.md': '# Profile\n\nTarget archetype: PROFILE-MARKER-7Q2\n',
    'modes/_custom.md': '# House rules\n\n- Dates as MM/YYYY. HOUSE-RULE-MARKER-4K9\n',
  });
  const r = await run(root);
  assert.equal(r.code, 0, r.out.slice(-400));
  assert.ok(r.body, 'no request reached the endpoint');
  assert.ok(r.body.includes('PROFILE-MARKER-7Q2'), 'modes/_profile.md is missing from the request');
  assert.ok(r.body.includes('HOUSE-RULE-MARKER-4K9'), 'modes/_custom.md is missing from the request');
});

test('the system prompt lists each phrase checked at render time on its own line', async () => {
  const r = await run(makeRoot({}));
  assert.equal(r.code, 0, r.out.slice(-400));
  const { content } = JSON.parse(r.body).messages.find((m) => m.role === 'system');
  const prompt = typeof content === 'string' ? content : content.map((part) => part.text).join('\n');
  const lines = new Set(prompt.split('\n'));
  const missing = BANNED_PHRASES.filter((phrase) => !lines.has(phrase));
  assert.deepEqual(missing, []);
});

test('an absent modes/_custom.md adds no house-rules section and no warning', async () => {
  const root = makeRoot({ 'modes/_profile.md': '# Profile\n\nPROFILE-MARKER-3J8\n' });
  const r = await run(root);
  assert.equal(r.code, 0, r.out.slice(-400));
  assert.ok(r.body.includes('PROFILE-MARKER-3J8'), 'modes/_profile.md is missing from the request');
  assert.ok(!r.body.includes('USER HOUSE RULES'), 'house-rules section sent with no modes/_custom.md');
  assert.ok(!r.out.includes('_custom.md'), `warned about an absent modes/_custom.md:\n${r.out}`);
});

test('contact redaction covers the two mode files', async () => {
  const root = makeRoot({
    'config/profile.yml': [
      'candidate:',
      '  full_name: Test Candidate',
      '  email: tc.private@example.org',
      'privacy:',
      '  redact_contact_info: true',
      '',
    ].join('\n'),
    'modes/_profile.md': '# Profile\n\nReach me at tc.private@example.org. PROFILE-MARKER-8V1\n',
    'modes/_custom.md': '# House rules\n\n- Sign as tc.private@example.org. HOUSE-RULE-MARKER-2P5\n',
  });
  const r = await run(root);
  assert.equal(r.code, 0, r.out.slice(-400));
  assert.ok(r.body.includes('PROFILE-MARKER-8V1') && r.body.includes('HOUSE-RULE-MARKER-2P5'), 'mode files missing from the request');
  assert.ok(!r.body.includes('tc.private@example.org'), 'the candidate email reached the endpoint');
});
