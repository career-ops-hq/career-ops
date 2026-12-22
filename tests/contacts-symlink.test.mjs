/**
 * contacts-symlink.test.mjs — writing contacts.tsv goes through the user's link.
 *
 * `data/contacts.tsv` holds recruiters' names, numbers and addresses, so people
 * keep it in a private folder and symlink it into the repo. Both writers
 * (contact-extract, and the rekey dedup-tracker runs when it removes a row)
 * wrote with `writeFileAtomic`, whose rename replaces the path itself: the link
 * became a regular file under the umask (644, even when the linked file was
 * 600) and the real file stopped receiving updates (#9765).
 *
 * `replaceUserFile()` already does the right thing for cv.md and portals.yml:
 * it follows the link, keeps the target's mode, and writes atomically. These
 * cases pin both writers to it.
 */

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEPARATOR = '|---|---|---|---|---|---|---|---|---|';
const CONTACT = 'Ana\tAcme\tRecruiter\tTalent\t+1\tana@acme.test\t\t9\tsaved';

let root;
let tracker;
let linked;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'contacts-symlink-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'private'), { recursive: true, mode: 0o700 });
  tracker = join(root, 'data', 'applications.md');
  linked = join(root, 'private', 'contacts.tsv');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A private 600 contacts file, with data/contacts.tsv linked to it. */
function linkContacts(contents) {
  writeFileSync(linked, contents);
  chmodSync(linked, 0o600);
  symlinkSync('../private/contacts.tsv', join(root, 'data', 'contacts.tsv'));
}

function env() {
  return {
    ...process.env,
    CAREER_OPS_ROOT: root,
    CAREER_OPS_TRACKER: tracker,
    CAREER_OPS_FOLLOWUPS: join(root, 'follow-ups.md'),
  };
}

function run(script, args) {
  return spawnSync(process.execPath, [join(ROOT, script), ...args], { cwd: root, encoding: 'utf8', env: env() });
}

describe('a symlinked contacts.tsv', () => {
  test('dedup-tracker rekeys through the link and keeps the linked file mode', () => {
    writeFileSync(tracker, [
      HEADER, SEPARATOR,
      '| 7 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | — | keep |',
      '| 9 | 2026-12-02 | Acme | Backend Engineer | 3.8/5 | Evaluated | ❌ | — | drop |',
      '',
    ].join('\n'));
    linkContacts(`${CONTACT}\n`);

    const { status, stderr } = run('dedup-tracker.mjs', []);
    assert.equal(status, 0, stderr);

    const link = join(root, 'data', 'contacts.tsv');
    assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
    assert.equal(statSync(linked).mode & 0o777, 0o600, 'the linked file keeps its private mode');
    assert.match(readFileSync(linked, "utf8"), /\t7\tsaved/, 'the contact follows the row that kept its place');
  });

  test('contact-extract writes through the link too', () => {
    writeFileSync(tracker, [
      HEADER, SEPARATOR,
      '| 7 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | — | keep |',
      '',
    ].join('\n'));
    linkContacts('');
    const email = join(root, 'email.txt');
    writeFileSync(email, [
      'From: Ana Diaz <ana@acme.test>',
      'To: me@example.test',
      'Subject: Backend Engineer at Acme',
      '',
      'Hi, I am the recruiter for the Backend Engineer role at Acme.',
      'Best, Ana',
      '',
    ].join('\n'));

    const { status, stderr } = run('contact-extract.mjs', ['--file', email, '--yes']);
    assert.equal(status, 0, stderr);

    const link = join(root, 'data', 'contacts.tsv');
    assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
    assert.equal(statSync(linked).mode & 0o777, 0o600, 'the linked file keeps its private mode');
    assert.match(readFileSync(linked, 'utf8'), /ana@acme\.test/, 'the contact landed in the linked file');
  });
});
