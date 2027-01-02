// tests/title-filter-hyphen-spelling.test.mjs — a title keyword matches its
// hyphenated and its spaced spelling, whichever one the user wrote.
//
// Matching compared the two as different words, so "full stack" never kept
// "Full-Stack Engineer" and the exclusion "part time" let "Part-Time Teller"
// through (#10586). A wanted job lost this way is counted in the scan's
// "Filtered by title" total, where it looks the same as a correct rejection.
// The wrong matches a looser rule would bring in are pinned here too.
//
// Run:  node --test tests/title-filter-hyphen-spelling.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDomainFilter, buildTitleFilter } from '../title-keywords.mjs';
import {
  buildContentFilter, buildCooldownFilter, buildTitleFilterOverrides, buildTitleFilterWithOverrides, matchedTitleKeywords,
} from '../scan.mjs';

const keeps = (keyword, title) => buildTitleFilter({ positive: [keyword] })(title);
const drops = (keyword, title) => !buildTitleFilter({ negative: [keyword] })(title);

test('a space in a wanted keyword also matches a hyphen', () => {
  for (const [keyword, title] of [
    ['full stack', 'Full-Stack Engineer'],
    ['Full Stack', 'Full Stack Engineer'],
    ['go to market', 'Go-to-Market Lead'],
    ['go to market', 'Go-to Market Lead'],
    ['e commerce', 'E-Commerce Manager'],
    ['level 2', 'Level-2 Support Analyst'],
    ['stack engineer', 'Fullstack-Engineer'],
    ['бизнес аналитик', 'Бизнес-аналитик'],
    ['डेटा विश्लेषक', 'डेटा-विश्लेषक'],
  ]) assert.equal(keeps(keyword, title), true, `${keyword} | ${title}`);
});

test('a hyphen in a wanted keyword also matches a space', () => {
  for (const [keyword, title] of [
    ['full-stack', 'Full Stack Engineer'],
    ['Full-Stack', 'Senior Full-Stack Engineer'],
    ['go-to-market', 'Go to Market Lead'],
    ['go-to-market', 'Go-to Market Lead'],
    ['co-op', 'Marketing Co Op'],
    ['24-hour', '24 Hour Support Agent'],
    ['web-app', 'Web Applications Engineer'],
    ['full-stack web developer', 'Full Stack Web-Developer'],
    ['бизнес-аналитик', 'Старший бизнес аналитик'],
    ['फ्रंट-एंड', 'फ्रंट एंड डेवलपर'],
    ['full-stack', '高级Full Stack工程师'],
  ]) assert.equal(keeps(keyword, title), true, `${keyword} | ${title}`);
});

test('a hyphenated keyword does not match across a word it lands inside', () => {
  for (const [keyword, title] of [
    ['e-learning', 'Machine Learning Engineer'],
    ['co-op', 'Técnico Operador'],
  ]) assert.equal(keeps(keyword, title), false, `${keyword} | ${title}`);
});

test('a hyphen next to a single letter or digit matches only as written', () => {
  for (const [keyword, title] of [
    ['control-m', 'Export Control Manager'],
    ['a-level', 'Class A Level 2 Driver'],
    ['tier-1', 'Tier 1st Line Support'],
  ]) assert.equal(keeps(keyword, title), false, `${keyword} | ${title}`);
  for (const [keyword, title] of [
    ['control-m', 'Control-M Administrator'],
    ['e-learning', 'E-Learning Designer'],
  ]) assert.equal(keeps(keyword, title), true, `${keyword} | ${title}`);
});

test('word: and stem: accept both spellings and keep their boundaries', () => {
  for (const [keyword, title, want] of [
    ['word:full stack', 'Full-Stack Engineer', true],
    ['word:full-stack', 'Full Stack Engineer', true],
    ['word:smart contract', 'Smart-Contracts Engineer', false],
    ['word:smart-contract', 'Smart Contracts Engineer', false],
    ['stem:smart contract', 'Smart-Contracts Engineer', true],
    ['stem:smart-contract', 'Smart Contracts Engineer', true],
    ['stem:end developer', 'Backend-Developer', false],
    ['stem:end-developer', 'Backend Developer', false],
    ['stem:control-m', 'Export Control Manager', false],
    ['stem:e commerce', 'E-Commerce Manager', true],
    ['stem:e commerce', 'Mobile Commerce Manager', false],
  ]) assert.equal(keeps(keyword, title), want, `${keyword} | ${title}`);
});

test('an exclusion drops both spellings', () => {
  for (const [keyword, title] of [
    ['part time', 'Part-Time Teller'],
    ['part-time', 'Part Time Teller'],
  ]) assert.equal(drops(keyword, title), true, `${keyword} | ${title}`);
  assert.equal(drops('co-op', 'Técnico Operador'), false);
});

test('each term of a " + " group accepts both spellings', () => {
  for (const [keyword, title, want] of [
    ['full stack + part-time', 'Part Time Full-Stack Engineer', true],
    ['full stack + part-time', 'Full-Stack Engineer', false],
  ]) assert.equal(keeps(keyword, title), want, `${keyword} | ${title}`);
});

test('an "unless" entry accepts both spellings on each side', () => {
  for (const [keyword, title, want] of [
    ['engineer unless full stack', 'Full-Stack Engineer', false],
    ['engineer unless full-stack', 'Full Stack Engineer', false],
    ['part time unless full stack', 'Part-Time Teller', true],
    ['part time unless full stack', 'Part-Time Full-Stack Engineer', false],
  ]) assert.equal(drops(keyword, title), want, `${keyword} | ${title}`);
});

test('the spelling written still matches in the middle of a word', () => {
  for (const [keyword, title] of [
    ['stack-engineer', 'Fullstack-Engineer'],
    ['stack engineer', 'Fullstack Engineer'],
  ]) assert.equal(keeps(keyword, title), true, `${keyword} | ${title}`);
});

test('a keyword with no hyphen or space between letters is unchanged', () => {
  for (const [keyword, title, want] of [
    ['crypto', 'Cryptocurrency Analyst', true],
    ['fullstack', 'Full-Stack Engineer', false],
    ['coo', 'Sales Coordinator', false],
    ['c++', 'C++ Developer', true],
    ['.net', 'Senior .NET Developer', true],
    ['r & d', 'R & D Technician', true],
    ['r & d', 'R-&-D Technician', false],
    ['c++ developer', 'C++-Developer', false],
    ['software (backend)', 'Software-(Backend) Engineer', false],
  ]) assert.equal(keeps(keyword, title), want, `${keyword} | ${title}`);
});

test('a per-company positive_extra keyword accepts both spellings', () => {
  const keepsAt = buildTitleFilterWithOverrides(
    { positive: ['nurse'] },
    buildTitleFilterOverrides([{ companies: ['acme'], positive_extra: ['full stack', 'back-end'] }]),
  );
  assert.equal(keepsAt('Full-Stack Engineer', 'acme'), true);
  assert.equal(keepsAt('Back End Engineer', 'acme'), true);
  assert.equal(keepsAt('Full-Stack Engineer', 'globex'), false);
});

test('a cooldown holds back the other spelling of the role applied to', () => {
  const window = (role) => ({ Acme: { same_role_days: 180, last_apply_date: '2026-06-01', applied_to: [role] } });
  for (const [role, title] of [
    ['Full Stack Engineer', 'Full-Stack Engineer'],
    ['Full-Stack Engineer', 'Full Stack Engineer'],
  ]) assert.equal(buildCooldownFilter(window(role), '2026-06-15')({ company: 'Acme', title }).skip, true, `${role} | ${title}`);
});

test('matchedTitleKeywords names the keyword as written, whichever spelling matched', () => {
  for (const [keyword, title] of [
    ['Full Stack', 'Full-Stack Engineer'],
    ['Full-Stack', 'Full Stack Engineer'],
  ]) assert.deepEqual(matchedTitleKeywords(title, { positive: [keyword] }), [keyword], `${keyword} | ${title}`);
});

test('content_filter and domain_filter still match only the spelling written', () => {
  for (const [keyword, text] of [
    ['full stack', 'Full-Stack'],
    ['full-stack', 'Full Stack'],
  ]) {
    for (const entry of [keyword, `word:${keyword}`, `stem:${keyword}`]) {
      assert.equal(buildContentFilter({ positive: [entry] })(`A ${text} role`), false, `content_filter ${entry} | ${text}`);
      assert.equal(buildContentFilter({ positive: [entry] })(`A ${keyword} role`), true, `content_filter ${entry} | ${keyword}`);
      assert.equal(buildDomainFilter([entry])(`${text} Engineer`), false, `domain_filter ${entry} | ${text}`);
      assert.equal(buildDomainFilter([entry])(`${keyword} Engineer`), true, `domain_filter ${entry} | ${keyword}`);
    }
  }
});
