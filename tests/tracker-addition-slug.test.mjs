import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugifyCompany } from '../lib/tracker-addition.mjs';

test('slugifyCompany folds accented letters instead of splitting the word on them', () => {
  assert.equal(slugifyCompany('Société Générale'), 'societe-generale');
  assert.equal(slugifyCompany('Telefónica'), 'telefonica');
  assert.equal(slugifyCompany('Ørsted'), 'orsted');
});

test('slugifyCompany keeps its ASCII behaviour and the unknown fallback', () => {
  assert.equal(slugifyCompany('Acme, Inc.'), 'acme-inc');
  assert.equal(slugifyCompany('  --  '), 'unknown');
  assert.equal(slugifyCompany('株式会社'), 'unknown');
  assert.equal(slugifyCompany(undefined), 'unknown');
});
