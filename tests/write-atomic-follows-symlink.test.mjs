// tests/write-atomic-follows-symlink.test.mjs — a write through a symlink lands
// on the file the user linked to, and the link stays.
//
// Measured on main @ b81db1d0: writeFileAtomic() renamed onto the link's own
// path, so a symlinked data/contacts.tsv came back as a regular file under the
// umask, the linked file in the private folder stopped getting updates, and its
// 600 mode was lost (#9765). replaceUserFile() already follows the link for
// cv.md and portals.yml; this is the same rule for every atomic write.
//
// Run: node --test tests/write-atomic-follows-symlink.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, lstatSync, statSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomic } from '../tracker-utils.mjs';
import { rekeyContacts } from '../lib/contacts-rekey.mjs';
import { appendContact } from '../contact-extract.mjs';

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'atomic-symlink-'));
  const privateDir = join(dir, 'private');
  mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  const linked = join(privateDir, 'contacts.tsv');
  writeFileSync(linked, 'old\n', { mode: 0o600 });
  const linkPath = join(dir, 'contacts.tsv');
  symlinkSync(linked, linkPath);
  return { dir, privateDir, linked, linkPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a write through a symlink keeps the link and the linked file', () => {
  const ws = workspace();
  try {
    writeFileAtomic(ws.linkPath, 'new\n');
    assert.ok(lstatSync(ws.linkPath).isSymbolicLink(), 'the link is still a link');
    assert.equal(readFileSync(ws.linked, 'utf8'), 'new\n', 'the linked file got the content');
    assert.equal(statSync(ws.linked).mode & 0o777, 0o600, 'the linked file kept its mode');
  } finally { ws.cleanup(); }
});

test('a dangling symlink is followed to the file an in-place write would create', () => {
  const ws = workspace();
  try {
    const missing = join(ws.privateDir, 'article-digest.md');
    const linkPath = join(ws.dir, 'article-digest.md');
    symlinkSync(missing, linkPath);
    writeFileAtomic(linkPath, 'first entry\n');
    assert.ok(lstatSync(linkPath).isSymbolicLink(), 'the link is still a link');
    assert.equal(readFileSync(missing, 'utf8'), 'first entry\n', 'the write landed on the link target');
  } finally { ws.cleanup(); }
});

const CONTACTS_HEADER = '# name\tcompany\ttype\ttitle\tphone\temail\tlinkedin\ttracker\tnotes';
const CONTACT_ROW = 'Jane Doe\tExampleCorp\trecruiter\t\t\tjane@example.test\t\t9\tnote';

function contactsWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'atomic-symlink-contacts-'));
  const privateDir = join(dir, 'private');
  mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  const linked = join(privateDir, 'contacts.tsv');
  writeFileSync(linked, [CONTACTS_HEADER, CONTACT_ROW, ''].join('\n'), { mode: 0o600 });
  const linkPath = join(dir, 'contacts.tsv');
  symlinkSync(linked, linkPath);
  return { dir, linked, linkPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const trackerCells = (text) => text.split('\n').filter(Boolean).slice(1).map((line) => line.split('\t')[7]);

test('a rekey through a symlinked contacts file moves the linked file, not the link', async () => {
  const ws = contactsWorkspace();
  try {
    const { moved } = await rekeyContacts(ws.linkPath, [{ from: 9, to: 7 }], { live: new Set([7]) });
    assert.equal(moved, 1, 'the move is reported');
    assert.ok(lstatSync(ws.linkPath).isSymbolicLink(), 'the link is still a link');
    assert.deepEqual(trackerCells(readFileSync(ws.linked, 'utf8')), ['7'], 'the linked file carries the move');
    assert.equal(statSync(ws.linked).mode & 0o777, 0o600, 'the linked file kept its mode');
  } finally { ws.cleanup(); }
});

test('a saved contact through a symlinked contacts file lands in the linked file', async () => {
  const ws = contactsWorkspace();
  try {
    const total = await appendContact({ name: 'Al Roe', company: 'ExampleCorp', email: 'al@example.test', tracker: '7' }, ws.linkPath);
    assert.equal(total, 2, 'the contact is counted');
    assert.ok(lstatSync(ws.linkPath).isSymbolicLink(), 'the link is still a link');
    assert.deepEqual(trackerCells(readFileSync(ws.linked, 'utf8')), ['9', '7'], 'the linked file holds both contacts');
    assert.equal(statSync(ws.linked).mode & 0o777, 0o600, 'the linked file kept its mode');
  } finally { ws.cleanup(); }
});

test('a plain file is written where it is, with the mode it had', () => {
  const ws = workspace();
  try {
    const plain = join(ws.dir, 'applications.md');
    writeFileSync(plain, 'old\n', { mode: 0o640 });
    writeFileAtomic(plain, 'new\n');
    assert.equal(readFileSync(plain, 'utf8'), 'new\n');
    assert.equal(statSync(plain).mode & 0o777, 0o640, 'the mode is carried over');
  } finally { ws.cleanup(); }
});
