// tests/contacts-symlink.test.mjs — contact-extract and dedup-tracker write
// through a symlinked contacts.tsv (#9765).
//
// contacts.tsv is a user file: people keep it in a private folder and symlink
// it into data/. Both writers used writeFileAtomic() on the link's own path, whose
// rename replaced the link with a regular file at the default mode and left the
// private copy behind. They now use replaceUserFile(), like cv.md and portals.yml,
// which follows the link, keeps the target's mode and still writes atomically.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';
import { appendContact } from '../contact-extract.mjs';
import { rekeyContacts } from '../lib/contacts-rekey.mjs';

// A file symlink needs SeCreateSymbolicLinkPrivilege on Windows, which a
// non-elevated account without Developer Mode lacks (tests/followups-symlink.test.mjs).
const canSymlinkFiles = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'contacts-symlink-probe-'));
  try {
    writeFileSync(join(dir, 'target.tsv'), '');
    symlinkSync(join(dir, 'target.tsv'), join(dir, 'link.tsv'));
    return true;
  } catch (err) {
    if (err.code === 'EPERM') return false;
    throw err;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();
const skip = !canSymlinkFiles && 'needs a file symlink, which this account cannot create (EPERM)';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEPARATOR = '|---|---|---|---|---|---|---|---|---|';
const CONTACTS_HEADER = '# name\tcompany\ttype\ttitle\tphone\temail\tlinkedin\ttracker\tnotes';

let root;
let tracker;
let linked;
let link;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'contacts-symlink-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'private'), { recursive: true, mode: 0o700 });
  tracker = join(root, 'data', 'applications.md');
  linked = join(root, 'private', 'contacts.tsv');
  link = join(root, 'data', 'contacts.tsv');
  writeFileSync(tracker, [
    '# Applications', '', HEADER, SEPARATOR,
    '| 7 | 2026-12-01 | Acme | Platform Engineer | 4.2/5 | Evaluated | ❌ | — | |',
    '| 9 | 2026-12-02 | Acme | Platform Engineer | 3.8/5 | Evaluated | ❌ | — | |',
    '',
  ].join('\n'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeLinkedContacts(...rows) {
  writeFileSync(linked, [CONTACTS_HEADER, ...rows, ''].join('\n'));
  chmodSync(linked, 0o600);
  symlinkSync('../private/contacts.tsv', link);
}

function assertLinkAndMode() {
  assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
  if (process.platform !== 'win32') {
    assert.equal(statSync(linked).mode & 0o777, 0o600, 'the linked file keeps its private mode');
  }
}

describe('a symlinked contacts.tsv', () => {
  test('contact-extract CLI writes through the link', { skip }, () => {
    writeLinkedContacts('\tAcme\tRecruiter\t\t\told@acme.example\t\t9\tfirst contact');
    const email = join(root, 'email.txt');
    writeFileSync(email, 'Subject: Interview invitation\nFrom: Jane Doe <jane@acme.example>\n\nCould we talk next week?\n');

    const { status, stderr } = spawnSync(process.execPath, [
      join(ROOT, 'contact-extract.mjs'), '--file', email, '--company', 'Acme', '--tracker', '7', '--yes',
    ], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker },
    });
    assert.equal(status, 0, stderr);

    assertLinkAndMode();
    const text = readFileSync(linked, 'utf8');
    assert.match(text, /^Jane Doe\tAcme\t.*jane@acme\.example.*\t7\t/m, 'the contact landed in the linked file');
    assert.match(text, /old@acme\.example.*\t9\tfirst contact/, 'the earlier contact is still there');
  });

  test('appendContact updates an existing contact through the link', { skip }, async () => {
    writeLinkedContacts('\tAcme\tRecruiter\t\t\told@acme.example\t\t9\tfirst contact');
    const total = await appendContact({
      name: 'Jane Doe', company: 'Acme', type: 'recruiter', email: 'jane@acme.example', tracker: '7', notes: 'updated',
    }, link);
    assert.equal(total, 2);
    assertLinkAndMode();
    assert.match(readFileSync(linked, 'utf8'), /Jane Doe\tAcme\t.*\t7\tupdated/);
  });

  test('dedup-tracker re-keys a contact through the link', { skip }, () => {
    writeLinkedContacts('\tAcme\tRecruiter\t\t\told@acme.example\t\t9\tfirst contact');

    const result = spawnSync(process.execPath, [join(ROOT, 'dedup-tracker.mjs')], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
    });
    assert.equal(result.status, 0, result.stderr);

    assert.doesNotMatch(readFileSync(tracker, 'utf8'), /^\| 9 \|/m, 'row 9 was merged into row 7');
    assertLinkAndMode();
    const cells = readFileSync(linked, 'utf8').split('\n').find((line) => line.includes('old@acme.example')).split('\t');
    assert.equal(cells[7], '7', 'the removed row\'s contact points at the kept row');
  });

  test('rekeyContacts returns moved without touching the link itself', { skip }, async () => {
    writeLinkedContacts('\tAcme\tRecruiter\t\t\told@acme.example\t\t9\tfirst contact');
    const { moved } = await rekeyContacts(link, [{ from: 9, to: 7 }]);
    assert.equal(moved, 1);
    assertLinkAndMode();
    assert.match(readFileSync(linked, 'utf8'), /old@acme\.example\t\t7\t/);
  });
});
