import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findExperienceSections, isExperienceHeading } from '../lib/cv-markdown.mjs';

test('a trailing colon does not hide an Experience heading', () => {
  assert.equal(isExperienceHeading('Experience:'), true);
  assert.equal(isExperienceHeading('Work Experience\uFF1A'), true);
  assert.equal(isExperienceHeading('Berufserfahrung:'), true);
});

test('a colon inside a non-experience title stays unmatched', () => {
  assert.equal(isExperienceHeading('Experience: Skills'), false);
  assert.equal(isExperienceHeading('Education:'), false);
});

test('findExperienceSections finds "## Experience:"', () => {
  const sections = findExperienceSections('## Experience:\n### Acme - Remote\n- built x\n## Education\n- BS');
  assert.equal(sections.length, 1);
  assert.ok(sections[0].includes('- built x'));
  assert.ok(!sections[0].includes('- BS'));
});

test('findExperienceSections finds a linked heading', () => {
  const sections = findExperienceSections('## [Experience](#experience)\n- built x\n## [Education](#education)\n- BS');
  assert.equal(sections.length, 1);
  assert.ok(sections[0].includes('- built x'));
  assert.ok(!sections[0].includes('- BS'));
});

test('a plain heading is unchanged', () => {
  assert.equal(findExperienceSections('## Experience\n- a').length, 1);
  assert.equal(findExperienceSections('## Projects\n- a').length, 0);
});
