// tests/scan-role-dedup-key.test.mjs — the company+role key the scanner dedups
// on. A board names the ATS organization ("Intercom") where the tracker has the
// brand ("Fin"), and one role is posted once per city ("Engineer (Berlin)").
// Both have to land on one key, and two different roles never may, in any script.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildCompanyCanonicalizer, companyRoleDedupKey, normalizeRoleForDedup } from '../scan.mjs';

const canon = buildCompanyCanonicalizer({ Fin: ['Intercom', 'Intercom Inc'] });

test('every alias and the canonical name resolve to the canonical name', () => {
  for (const name of ['Intercom', 'intercom inc', 'Fin']) assert.equal(canon(name), 'fin', name);
  assert.equal(canon('Acme Corp'), 'acme corp', 'an unlisted company is only lowercased');
});

test('a missing or malformed alias map leaves names lowercased', () => {
  assert.equal(buildCompanyCanonicalizer(undefined)('Intercom'), 'intercom');
  assert.equal(buildCompanyCanonicalizer(['Intercom'])('Intercom'), 'intercom', 'a list is not read as { 0: alias }');
  assert.equal(buildCompanyCanonicalizer({ '': ['x'], Fin: [null, 'Intercom', 42] })('Intercom'), 'fin');
});

test('a colliding alias resolves the same way whatever the order in the config', () => {
  // A canonical name keeps its own identity.
  assert.equal(buildCompanyCanonicalizer({ Fin: ['Intercom'], Intercom: [] })('Intercom'), 'intercom');
  assert.equal(buildCompanyCanonicalizer({ Intercom: [], Fin: ['Intercom'] })('Intercom'), 'intercom');
  // An alias two companies claim belongs to neither.
  assert.equal(buildCompanyCanonicalizer({ Fin: ['Shared ATS'], Acme: ['Shared ATS'] })('Shared ATS'), 'shared ats');
  assert.equal(buildCompanyCanonicalizer({ Acme: ['Shared ATS'], Fin: ['Shared ATS'] })('Shared ATS'), 'shared ats');
});

test('a trailing location or remote tag is dropped from the role', () => {
  for (const [title, key] of [
    ['AI Infrastructure Engineer (Berlin)', 'ai infrastructure engineer'],
    ['Platform Engineer [Remote]', 'platform engineer'],
    ['Platform Engineer (Berlin) [Remote]', 'platform engineer'],
    ['Senior Engineer (Senior) (Berlin, Germany)', 'senior engineer senior'],
    // Full-width brackets only strip because NFKC runs before the suffix loop.
    ['Engineer （Remote）', 'engineer'],
    ['Engineer ［Berlin］', 'engineer'],
  ]) assert.equal(normalizeRoleForDedup(title), key, title);
});

test('a tag that tells two roles apart stays in the key', () => {
  assert.equal(normalizeRoleForDedup('Engineer (Senior)'), 'engineer senior');
  assert.equal(normalizeRoleForDedup('Engineer (Junior)'), 'engineer junior');
  assert.equal(normalizeRoleForDedup('Engineer (Backend), Platform'), 'engineer backend platform');
  assert.equal(normalizeRoleForDedup('Engineer (Frontend), Platform'), 'engineer frontend platform');
});

test('punctuation and doubled spaces do not split a key', () => {
  for (const title of [
    'Engineering Manager, AI Models  Infrastructure',
    'Engineering Manager — AI Models Infrastructure',
  ]) assert.equal(normalizeRoleForDedup(title), 'engineering manager ai models infrastructure', title);
});

test('a board posting and its tracker row share one key', () => {
  for (const [boardTitle, trackerTitle] of [
    ['AI Infrastructure Engineer (Berlin)', 'AI Infrastructure Engineer'],
    ['Engineering Manager, AI Models Infrastructure', 'Engineering Manager, AI Models Infrastructure'],
    ['Senior Product Engineer', 'Senior Product Engineer'],
  ]) {
    assert.equal(
      companyRoleDedupKey('Intercom', boardTitle, canon),
      companyRoleDedupKey('Fin', trackerTitle, canon),
      boardTitle,
    );
  }
  assert.notEqual(companyRoleDedupKey('Acme', 'Engineer', canon), companyRoleDedupKey('Globex', 'Engineer', canon));
});

test('a Japanese title keeps its text, so two roles at one company stay apart', () => {
  const backend = companyRoleDedupKey('株式会社アカネ', 'バックエンドエンジニア');
  assert.equal(backend, '株式会社アカネ::バックエンドエンジニア');
  assert.notEqual(backend, companyRoleDedupKey('株式会社アカネ', 'フロントエンドエンジニア'));
});

test('half-width kana and full-width spaces give the same key', () => {
  assert.equal(
    companyRoleDedupKey('株式会社アカネ', '　ﾊﾞｯｸｴﾝﾄﾞｴﾝｼﾞﾆｱ　'),
    companyRoleDedupKey('株式会社アカネ', 'バックエンドエンジニア'),
  );
  assert.equal(normalizeRoleForDedup('ｴﾝｼﾞﾆｱ'), 'エンジニア');
});
