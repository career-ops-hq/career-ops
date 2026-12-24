/**
 * tests/openrouter-apply-restore.test.mjs
 *
 * With privacy.redact_contact_info on, openrouter-runner sends the model a
 * redacted context: cv, profile, _profile.md and _custom.md carry
 * placeholders such as "Candidate Name". The apply answers come back with
 * those placeholders, and cmdApply must restore the real details before it
 * prints them for the candidate to paste into a form.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PLACEHOLDERS } from '../utils/privacy-filter.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MODEL = 'google/model-a:free';

const PROFILE = [
  'candidate:',
  '  full_name: "Jane Doe"',
  '  email: "jane.doe@example.org"',
  'privacy:',
  '  redact_contact_info: true',
  '',
].join('\n');

const REPLY = `Cover note: please contact ${PLACEHOLDERS.name} at ${PLACEHOLDERS.email}.`;

const replyFetch = (content) => async (url) => {
  if (String(url).endsWith('/models')) {
    return { ok: true, status: 200, json: async () => ({ data: [{ id: MODEL, pricing: { prompt: '0', completion: '0' } }] }) };
  }
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: {} }) };
};

const isRunnerEnv = (n) => n.startsWith('CAREER_OPS_') || n === 'OPENROUTER_API_KEY';

test('cmdApply prints the real candidate details, not the redaction placeholders', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-or-apply-'));
  const inherited = Object.fromEntries(Object.keys(process.env).filter(isRunnerEnv).map((n) => [n, process.env[n]]));
  const realFetch = globalThis.fetch;
  const realLog = console.log;
  const printed = [];
  try {
    mkdirSync(join(dataRoot, 'config'), { recursive: true });
    mkdirSync(join(dataRoot, 'reports'), { recursive: true });
    writeFileSync(join(dataRoot, 'config', 'profile.yml'), PROFILE);
    writeFileSync(join(dataRoot, 'reports', '001-northwind-labs-2026-12-12.md'), '# Northwind Labs\n\n**Score:** 4.5/5\n');
    for (const n of Object.keys(inherited)) delete process.env[n];
    process.env.CAREER_OPS_ROOT = dataRoot;
    process.env.CAREER_OPS_BATCH_STATE = join(dataRoot, 'batch-state.tsv');
    process.env.OPENROUTER_API_KEY = 'test-key';
    const runner = await import(`${pathToFileURL(join(ROOT, 'openrouter-runner.mjs')).href}?apply-restore`);
    process.env.CAREER_OPS_MODEL = MODEL;
    globalThis.fetch = replyFetch(REPLY);
    const ctx = runner.loadContext();
    assert.equal(ctx.profile.includes('Jane Doe'), false, 'the context sent to the model is redacted');
    console.log = (...args) => { printed.push(args.join(' ')); };
    const ok = await runner.cmdApply('1', ctx);
    console.log = realLog;
    assert.equal(ok, true);
    const out = printed.join('\n');
    assert.match(out, /please contact Jane Doe at jane\.doe@example\.org\./);
    assert.equal(out.includes(PLACEHOLDERS.name), false, 'a placeholder reached the printed answers');
  } finally {
    console.log = realLog;
    globalThis.fetch = realFetch;
    for (const n of Object.keys(process.env).filter(isRunnerEnv)) delete process.env[n];
    Object.assign(process.env, inherited);
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
