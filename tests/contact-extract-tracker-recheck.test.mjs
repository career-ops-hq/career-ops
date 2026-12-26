// tests/contact-extract-tracker-recheck.test.mjs — a contact is not saved under
// a tracker number that disappeared while the save prompt was open.
//
// contact-extract reaches the tracker row (and its company) before the [y/N]
// prompt. A dedup run that removes that row while the prompt waits left the
// contact pointing at a number that no longer exists — later dedup runs move a
// removed row's contacts, but this one was not in the file yet when it ran.
// The tracker is re-read after the answer and the save is refused when the row
// is gone or now names a different company.
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';
import assert from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';

const HEADER = '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|---|---|---|---|---|---|---|---|\n';

/** Run contact-extract without --yes; `whilePrompt` runs while it waits for the answer. */
function extractInteractive({ tracker, whilePrompt }) {
  const root = mkdtempSync(join(tmpdir(), 'contact-extract-recheck-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  const trackerPath = join(root, 'data', 'applications.md');
  writeFileSync(trackerPath, tracker);
  const email = join(root, 'email.txt');
  writeFileSync(email, 'Subject: Interview next week\nFrom: Jane Doe <jane@example.com>\n\nWe would like to schedule a call.\n');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const contactsPath = join(root, 'data', 'contacts.tsv');
  return new Promise((resolve, reject) => {
    const child = spawn(NODE, [join(ROOT, 'contact-extract.mjs'), '--file', email, '--company', 'ExampleCorp', '--tracker', '9'], {
      cwd: root, env,
    });
    let output = '';
    let answered = false;
    let raceError = null;
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (!answered && output.includes('Save this contact')) {
        answered = true;
        try { whilePrompt(trackerPath); } catch (err) { raceError = err; }
        child.stdin.write('y\n');
        child.stdin.end();
      }
    });
    child.stderr.on('data', (chunk) => { output += chunk; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`contact-extract did not answer: ${output}`)); }, 30000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (raceError) { reject(raceError); return; }
      const contacts = existsSync(contactsPath) ? readFileSync(contactsPath, 'utf-8') : '';
      rmSync(root, { recursive: true, force: true });
      resolve({ code, output, contacts });
    });
  });
}

const TWO_ROWS = HEADER
  + '| 7 | 2026-06-01 | ExampleCorp | Platform Engineer | 4.2/5 | Evaluated | ❌ | - | |\n'
  + '| 9 | 2026-06-01 | ExampleCorp | Platform Engineer | 3.8/5 | Evaluated | ❌ | - | |\n';

console.log('\ncontact-extract — the tracker is re-read after the save prompt');

try {
  const removed = await extractInteractive({
    tracker: TWO_ROWS,
    // dedup removes row 9 and keeps row 7 while the prompt is open.
    whilePrompt: (trackerPath) => writeFileSync(trackerPath, `${HEADER}| 7 | 2026-06-01 | ExampleCorp | Platform Engineer | 4.2/5 | Evaluated | ❌ | - | |\n`),
  });
  assert.strictEqual(removed.code, 1, removed.output);
  assert.match(removed.output, /tracker #9 no longer exists/);
  assert.match(removed.output, /Re-run contact-extract/);
  assert.strictEqual(removed.contacts, '', 'no contact is written under the removed tracker number');
  pass('a tracker row removed while the prompt is open saves nothing');

  const retargeted = await extractInteractive({
    tracker: TWO_ROWS,
    whilePrompt: (trackerPath) => writeFileSync(trackerPath, HEADER + '| 9 | 2026-06-01 | OtherCo | Analyst | 3.8/5 | Evaluated | ❌ | - | |\n'),
  });
  assert.strictEqual(retargeted.code, 1, retargeted.output);
  assert.match(retargeted.output, /tracker #9 is now "OtherCo", not "ExampleCorp"/);
  assert.strictEqual(retargeted.contacts, '');
  pass('a tracker number that now names another company saves nothing');

  const kept = await extractInteractive({ tracker: TWO_ROWS, whilePrompt: () => {} });
  assert.strictEqual(kept.code, 0, kept.output);
  assert.match(kept.contacts, /^Jane Doe\tExampleCorp\trecruiter\t.*\t9\t/m, kept.output);
  pass('an unchanged tracker row still saves the contact');
} catch (err) {
  fail(`contact-extract tracker recheck — ${err.message}`);
}
