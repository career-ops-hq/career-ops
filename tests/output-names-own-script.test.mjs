// A candidate, company or role written without a Latin letter keeps its own
// script in a file name. kebab() folds it to nothing, so buildOutputName()
// refused every "张伟", and two cover letters for Chinese companies and roles
// were both `company-role-cover.pdf`: the second was written over the first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOutputName, kebab, nameSlug, parseOutputName } from '../lib/output-names.mjs';
import { defaultCoverName } from '../generate-cover-letter.mjs';

const DATE = '2026-11-07';
const cover = (company, role_title) => defaultCoverName({ candidate: { name: '张伟' }, letter: { company, role_title } }, undefined);

test('nameSlug keeps a non-Latin name and leaves every other slug as kebab() gives it', () => {
  assert.equal(nameSlug('张伟'), '张伟');
  assert.equal(nameSlug(' Иван  Петров '), 'иван-петров');
  assert.equal(nameSlug('株式会社アクメ（東京）'), '株式会社アクメ-東京');
  for (const name of ['David Gitman', 'Zoë Café', 'Ørsted', "Ana O'Brien", '张伟 David', '---', '', undefined]) assert.equal(nameSlug(name), kebab(name), String(name));
});

test('a non-Latin candidate gets a standard name that reads back', () => {
  for (const [candidate, slug] of [['张伟', '张伟'], ['Иван Петров', 'иван-петров'], ['김 민준', '김-민준']]) {
    for (const kind of ['cv', 'cover']) {
      const name = buildOutputName({ report: 24, company: 'zep', kind, candidate, date: DATE, variant: 'ats' });
      assert.equal(name, `024-zep-${kind}-${slug}-${DATE}-ats.pdf`);
      assert.equal(parseOutputName(name).candidate, slug);
      assert.equal(parseOutputName(name, { company: 'zep' }).kind, kind);
      // A file system may hand the same name back decomposed.
      assert.equal(parseOutputName(name.normalize('NFD')).candidate, slug);
    }
  }
});

test('the company slug stays ASCII, and nothing that is not a slug reads as standard', () => {
  assert.throws(() => buildOutputName({ report: 1, company: '腾讯', kind: 'cv', candidate: '张伟', date: DATE }), /company slug/);
  for (const name of [`024-腾讯-cv-david-${DATE}.pdf`, `024-zep-cv-张伟 (1)-${DATE}.pdf`, `024-zep-cv-张伟-David-${DATE}.pdf`, `024-zep-cv-zoë-${DATE}.pdf`]) assert.equal(parseOutputName(name), null, name);
});

test('a path character never reaches the name, and a long one is cut whole', () => {
  assert.equal(nameSlug('张/伟\\..\u0000'), '张-伟');
  const long = nameSlug('𠮷'.repeat(80));
  assert.ok(Buffer.byteLength(long) <= 60);
  assert.match(long, /^(?:𠮷)+$/u);
});

test('cover letters for different Chinese companies and roles do not share a name', () => {
  assert.equal(cover('腾讯', '后端工程师'), '腾讯-后端工程师-cover.pdf');
  assert.equal(cover('字节跳动', '后端工程师'), '字节跳动-后端工程师-cover.pdf');
  assert.equal(cover('腾讯', 'Data Engineer'), '腾讯-data-engineer-cover.pdf');
  assert.equal(cover('---', ''), 'company-role-cover.pdf');
});

test('role truncation never splits astral Unicode code points and respects atomic filename budget', () => {
  const astralRole = 'ведущий-разработчик-программ-𠮷';
  const got = cover('яндекс', astralRole);
  assert.equal(got, `яндекс-${astralRole}-cover.pdf`);
  assert.ok(got.isWellFormed(), 'no lone surrogate');

  const astralOver30 = 'ведущий-разработчик-программа-𠮷';
  const cut = cover('яндекс', astralOver30);
  assert.equal(cut, 'яндекс-ведущий-разработчик-программа-cover.pdf');
  assert.ok(cut.isWellFormed(), 'astral char at boundary is not split');

  // 117-byte ASCII company + 60-byte own-script candidate must still leave room
  // for writeFileAtomic()'s ~65-byte temporary suffix under 255-byte NAME_MAX.
  const longCompany = 'a'.repeat(117);
  const longCandidate = '张'.repeat(20); // 60 UTF-8 bytes
  const standard = buildOutputName({ report: 24, company: longCompany, kind: 'cover', candidate: longCandidate, date: DATE });
  assert.ok(Buffer.byteLength(standard) <= 185, `standard basename too long: ${Buffer.byteLength(standard)}`);
  assert.ok(parseOutputName(standard)?.candidate, 'truncated standard name still parses back');

  // Legacy cover fallback with 130-byte ASCII company + 30 Cyrillic letters.
  const longLegacy = cover('a'.repeat(130), 'а'.repeat(30));
  assert.ok(Buffer.byteLength(longLegacy) <= 185, `legacy basename too long: ${Buffer.byteLength(longLegacy)}`);
  assert.ok(longLegacy.isWellFormed());
});
