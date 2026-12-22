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
import { appendContact } from '../contact-extract.mjs';
import { rekeyContacts } from '../lib/contacts-rekey.mjs';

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
    if (process.platform !== 'win32') {
      assert.equal(statSync(linked).mode & 0o777, 0o600, 'the linked file keeps its private mode');
    }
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
    if (process.platform !== 'win32') {
      assert.equal(statSync(linked).mode & 0o777, 0o600, 'the linked file keeps its private mode');
    }
    assert.match(readFileSync(linked, 'utf8'), /ana@acme\.test/, 'the contact landed in the linked file');
  });

  test('rekeyContacts keeps the link and reports what it moved', async () => {
    linkContacts(`${CONTACT}\n`);
    const link = join(root, 'data', 'contacts.tsv');

    const { moved } = await rekeyContacts(link, [{ from: 9, to: 7 }]);

    assert.equal(moved, 1, 'the count it reports is the rows it rewrote');
    assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
    if (process.platform !== 'win32') {
      assert.equal(statSync(linked).mode & 0o777, 0o600, 'the linked file keeps its private mode');
    }
    assert.match(readFileSync(linked, 'utf8'), /\t7\tsaved/, 'and it is the linked file that changed');
  });

  test('appendContact writes through the link', async () => {
    linkContacts(`${CONTACT}\n`);
    const link = join(root, 'data', 'contacts.tsv');

    const total = await appendContact({ name: 'Bo', company: 'Beta', email: 'bo@beta.test' }, link);

    assert.equal(total, 2, 'both contacts are counted');
    assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
    if (process.platform !== 'win32') {
      assert.equal(statSync(linked).mode & 0o777, 0o600, 'the linked file keeps its private mode');
    }
    assert.match(readFileSync(linked, 'utf8'), /bo@beta\.test/, 'the new contact is in the linked file');
  });

  test('appendContact on a dangling link creates the referent, not a file at the link', async () => {
    // article-digest.md and friends are linked before they exist; the write has
    // to land where the link points instead of replacing the link with a file.
    symlinkSync('../private/contacts.tsv', join(root, 'data', 'contacts.tsv'));
    const link = join(root, 'data', 'contacts.tsv');

    const total = await appendContact({ name: 'Bo', company: 'Beta', email: 'bo@beta.test' }, link);

    assert.equal(total, 1, 'one contact written');
    assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
    assert.match(readFileSync(linked, 'utf8'), /bo@beta\.test/, 'the referent was created and holds the contact');
  });

  test('a read-only referent is still written, so dedup is not left half done', async () => {
    // contacts.tsv is machine-written. Refusing a read-only referent would throw
    // after dedup-tracker has already removed the row, and the contact would be
    // left pointing at the number that went away (#9778 review).
    linkContacts(`${CONTACT}\n`);
    if (process.platform !== 'win32') chmodSync(linked, 0o400);
    const link = join(root, 'data', 'contacts.tsv');

    const { moved } = await rekeyContacts(link, [{ from: 9, to: 7 }]);

    assert.equal(moved, 1, 'the move is reported, not thrown');
    assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
    assert.match(readFileSync(linked, 'utf8'), /\t7\tsaved/, 'and the linked file is the one updated');
  });
});
