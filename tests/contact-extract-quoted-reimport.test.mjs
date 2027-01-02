import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendContact } from '../contact-extract.mjs';
import { parseContacts } from '../contacts.mjs';
import { NODE, ROOT } from './helpers.mjs';

const email = 'team@example.test';
const oldName = String.raw`Hiring\\Ops`;
const decodedName = String.raw`Hiring\Ops`;
const sender = `"${oldName}" <${email}>`;
const note = 'Call on Friday afternoons';

function row(name, { company = 'Acme', address = email, phone = '5550101', tracker = '12', notes = note } = {}) {
  return [name, company, 'recruiter', 'Lead', phone, address, '', tracker, notes].join('\t');
}

function setup(t, from, saved) {
  const root = mkdtempSync(join(tmpdir(), 'contact-quoted-reimport-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  const data = join(root, 'data');
  mkdirSync(data);
  const tracker = join(data, 'applications.md');
  writeFileSync(tracker, '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
    + '|---|---|---|---|---|---|---|---|---|\n| 12 | 2026-06-01 | Acme | Engineer | 4.0/5 | Applied | - | - | |\n');
  const file = join(data, 'contacts.tsv');
  writeFileSync(file, ['# name\tcompany\ttype\ttitle\tphone\temail\tlinkedin\ttracker\tnotes', ...saved, ''].join('\n'));
  const message = join(root, 'message.txt');
  function importMessage(body = 'Can you meet on Friday?') {
    writeFileSync(message, `Subject: Interview with Acme\nFrom: ${from}\n\n${body}\n`);
    execFileSync(NODE, [join(ROOT, 'contact-extract.mjs'), '--file', message, '--tracker', '12', '--yes'], {
      cwd: root, env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker }, timeout: 30000, stdio: 'pipe',
    });
    return parseContacts(readFileSync(file, 'utf8')).contacts;
  }
  return { file, importMessage };
}

const nicknameHeader = String.raw`"Alex \"AJ\" Morgan" <team@example.test>`;
const commentedHeader = `Jordan <${email}> (Recruiting)`;
for (const [label, from, oldRow, name] of [
  ['escaped backslash', sender, row(oldName), decodedName],
  ['escaped nickname', nicknameHeader, row(nicknameHeader, { address: '' }), 'Alex "AJ" Morgan'],
  ['mailbox comment', commentedHeader, row(commentedHeader, { address: '' }), 'Jordan'],
]) {
  test(`reimporting a pre-upgrade ${label} preserves one contact and its saved details`, (t) => {
    const { importMessage } = setup(t, from, [oldRow]);
    for (let n = 0; n < 2; n++) {
      const contacts = importMessage();
      assert.equal(contacts.length, 1);
      const [contact] = contacts;
      assert.equal(contact.name, name);
      assert.equal(contact.email, email);
      assert.equal(contact.phone, '5550101');
      assert.equal(contact.title, 'Lead');
      assert.equal(contact.notes, note);
    }
  });
}

test('an empty display name with a rejected mailbox leaves the contacts file untouched', (t) => {
  const { file, importMessage } = setup(t, '"" <team>', [row('Existing person')]);
  const before = readFileSync(file);
  importMessage();
  assert.deepEqual(readFileSync(file), before);
});

for (const [from, name] of [
  [String.raw`"Alex \"AJ\" Morgan" <team>`, 'Alex "AJ" Morgan'],
  ['Jordan <team> (Recruiting)', 'Jordan'],
]) {
  for (const savedName of [name, from]) {
    test(`reimporting a rejected mailbox retains the existing ${savedName} contact`, (t) => {
      const { importMessage } = setup(t, from, [row(savedName, { address: '' })]);
      for (let n = 0; n < 2; n++) {
        const contacts = importMessage();
        assert.equal(contacts.length, 1);
        const [contact] = contacts;
        assert.equal(contact.name, name);
        assert.equal(contact.email, '');
        assert.equal(contact.tracker, '12');
        assert.equal(contact.phone, '5550101');
        assert.equal(contact.notes, note);
      }
    });
  }
}

for (const [reason, oldRow] of [
  ['a shared mailbox alone', row('Other recruiter')],
  ['a matching sender at another company', row(oldName, { company: 'Other company' })],
  ['a missing address with no address in the old name', row(oldName, { address: '' })],
]) {
  test(`${reason} cannot identify an old contact`, (t) => {
    const [original, added, ...extra] = setup(t, sender, [oldRow]).importMessage();
    assert.deepEqual(original, parseContacts(oldRow).contacts[0]);
    assert.deepEqual([added?.name, added?.email, added?.phone], [decodedName, email, '']);
    assert.equal(extra.length, 0);
  });
}

test('a rejected mailbox keeps a canonical contact and its existing address', (t) => {
  const { file, importMessage } = setup(t, 'Jordan <team> (Recruiting)', [row('Jordan')]);
  const before = readFileSync(file);
  assert.equal(importMessage().length, 1);
  assert.deepEqual(readFileSync(file), before);
});

for (const address of ['', email]) {
  test(`a rejected mailbox cannot reassign a canonical contact ${address ? 'with' : 'without'} an address`, (t) => {
    const { file, importMessage } = setup(t, 'Jordan <team> (Recruiting)', [row('Jordan', { address, tracker: '13' })]);
    const before = readFileSync(file);
    assert.throws(importMessage, (error) => {
      assert.equal(error.status, 1);
      assert.match(error.stderr.toString(), /valid sender email is required/i);
      return true;
    });
    assert.deepEqual(readFileSync(file), before);
  });
}

for (const [from, previousName] of [[sender, oldName], [commentedHeader, commentedHeader]]) {
  test(`conflicting legacy address for ${previousName} stops the import`, (t) => {
    const { file, importMessage } = setup(t, from, [row(previousName, { address: 'different@example.test' })]);
    const before = readFileSync(file);
    assert.throws(importMessage, (error) => {
      assert.equal(error.status, 1);
      assert.match(error.stderr.toString(), /previous sender name has a different email address/i);
      return true;
    });
    assert.deepEqual(readFileSync(file), before);
  });
}

test('two old rows matching the sender are ambiguous', (t) => {
  const existing = [row(oldName), row(oldName, { phone: '5550102' })];
  const saved = setup(t, sender, existing).importMessage();
  assert.deepEqual(saved.slice(0, -1), parseContacts(existing.join('\n')).contacts);
  assert.equal(saved.at(-1).name, decodedName);
  assert.equal(saved.at(-1).phone, '');
});

test('a decoded name takes precedence even if a matching old row was saved later', (t) => {
  const oldRow = row(oldName);
  const saved = setup(t, sender, [row(decodedName, { phone: '5550102', tracker: '13' }), oldRow]).importMessage();
  assert.equal(saved.length, 2);
  assert.equal(saved[0].phone, '5550102');
  assert.equal(saved[0].tracker, '12');
  assert.deepEqual(saved[1], parseContacts(oldRow).contacts[0]);
});

test('a decoded-name contact with a different address conflicts with a matching old contact', (t) => {
  const existing = [row(decodedName, { address: 'other@example.test' }), row(oldName)];
  const { file, importMessage } = setup(t, sender, existing);
  const before = readFileSync(file);
  assert.throws(importMessage, (error) => {
    assert.ok(Number.isInteger(error.status) && error.status !== 0);
    assert.match(error.stderr.toString(), /conflict|different (?:email )?address/i);
    return true;
  });
  assert.deepEqual(readFileSync(file), before);
});

for (const [label, from, name] of [
  ['quoted display name', sender, decodedName],
  ['mailbox comment', commentedHeader, 'Jordan'],
]) {
  test(`a different address for a canonicalized ${label} leaves the existing contact intact`, (t) => {
    const { file, importMessage } = setup(t, from, [row(name, { address: 'other@example.test' })]);
    const before = readFileSync(file);
    assert.throws(importMessage, (error) => {
      assert.equal(error.status, 1);
      assert.match(error.stderr.toString(), /different email address/i);
      return true;
    });
    assert.deepEqual(readFileSync(file), before);
  });
}

for (const priorType of ['Interview', 'Need Action']) {
  test(`a generated ${priorType} note refreshes when a legacy row is renamed`, (t) => {
    const notes = `extracted from pasted reply, 2000-01-02; reply type: ${priorType}`;
    const saved = setup(t, sender, [row(oldName, { notes })]).importMessage('We will not be moving forward.');
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, decodedName);
    assert.match(saved[0].notes, /^extracted from pasted reply, \d{4}-\d{2}-\d{2}; reply type: Rejected$/);
    assert.ok(!saved[0].notes.includes('2000-01-02'));
  });
}

test('a hand-edited Need Action note survives reimport', (t) => {
  const notes = 'extracted from pasted reply, 2000-01-02; reply type: Need Action after manager review';
  const saved = setup(t, sender, [row(oldName, { notes })]).importMessage('We will not be moving forward.');
  assert.equal(saved[0].notes, notes);
});

for (const [label, from, notes] of [
  ['hand-written', `Ordinary Sender <${email}>`, note],
  ['extended', `"Ordinary Sender" <${email}>`, 'extracted from pasted reply, 2000-01-02; reply type: Interview with Sam'],
  ['relabelled', `Ordinary Sender <${email}>`, 'extracted from pasted reply, 2000-01-02; reply type: Interview-Friday'],
]) {
  test(`reimporting an ordinary sender preserves the ${label} note when the tracker changes`, (t) => {
    const saved = setup(t, from, [row('Ordinary Sender', { tracker: '13', notes })]).importMessage();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].tracker, '12');
    assert.equal(saved[0].notes, notes);
  });
}

test('an explicit note can still replace a hand-written note', async (t) => {
  const { file } = setup(t, `Ordinary Sender <${email}>`, [row('Ordinary Sender')]);
  await appendContact({ name: 'Ordinary Sender', company: 'Acme', notes: 'Call on Monday' }, file);
  const { contacts } = parseContacts(readFileSync(file, 'utf8'));
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].notes, 'Call on Monday');
});

test('an ordinary sender still refreshes the import note', (t) => {
  const notes = 'extracted from pasted reply, 2000-01-02; reply type: Need Action';
  const saved = setup(t, `"Ordinary Sender" <${email}>`, [row('Ordinary Sender', { notes })])
    .importMessage('We will not be moving forward.');
  assert.equal(saved.length, 1);
  assert.match(saved[0].notes, /^extracted from pasted reply, \d{4}-\d{2}-\d{2}; reply type: Rejected$/);
  assert.ok(!saved[0].notes.includes('2000-01-02'));
  assert.equal(saved[0].phone, '5550101');
});
