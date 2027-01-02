// An interview email or a rejection can be older than the offer. `--apply` must
// not move a row at Offer or Hired back because of it, unless --id names the row.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { pass, fail } from './helpers.mjs';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'invite-match.mjs');
const EMAILS = {
  Interview: 'Company: Fabrikam\nWe would like to invite you to schedule your phone screen.\n',
  Rejected: 'Company: Fabrikam\nUnfortunately, we have decided not to move forward with your application.\n',
};

function check(name, ok, detail) {
  if (ok) pass(name);
  else fail(`${name}: ${detail}`);
}

/** Run the real command on a one-row tracker in a data root of its own. */
function apply(status, email, args = []) {
  const root = mkdtempSync(join(tmpdir(), 'co-invitematch-offer-'));
  const tracker = join(root, 'data', 'applications.md');
  try {
    mkdirSync(dirname(tracker));
    const before = [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      `| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | ${status} | ❌ | — | — |`, '',
    ].join('\n');
    writeFileSync(tracker, before);
    const run = spawnSync(process.execPath, [SCRIPT, '--apply', ...args], {
      encoding: 'utf-8',
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
      input: email,
    });
    const after = readFileSync(tracker, 'utf-8');
    const row = after.split('\n').find((line) => line.startsWith('| 1 ')) ?? '';
    return { code: run.status, stderr: run.stderr, unchanged: after === before, status: row.split('|')[6]?.trim() };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

for (const [target, email] of Object.entries(EMAILS)) {
  for (const status of ['Offer', 'Hired', 'oferta', 'accepted', '**Offer** 2026-06-20']) {
    const refused = apply(status, email);
    check(`a row at ${status} is not set to ${target} without --id`,
      refused.code === 2 && refused.unchanged, JSON.stringify(refused));
    check(`the refusal says that ${status} would change to ${target}, and how to go ahead`,
      refused.stderr.includes(`it is at ${status} and would change to ${target}; re-run with --id 1`), refused.stderr);
  }

  const confirmed = apply('Offer', email, ['--id', '1']);
  check(`--id 1 still sets a row at Offer to ${target}`,
    confirmed.code === 0 && confirmed.status === target, JSON.stringify(confirmed));

  for (const status of ['Applied', 'Responded', 'Interview']) {
    const applied = apply(status, email);
    check(`a row at ${status} is still set to ${target} without --id`,
      applied.code === 0 && applied.status === target, JSON.stringify(applied));
  }
}

const placeholder = apply('--', EMAILS.Rejected);
check('a rejection still sets a row whose status is a -- placeholder to Rejected',
  placeholder.code === 0 && placeholder.status === 'Rejected', JSON.stringify(placeholder));
