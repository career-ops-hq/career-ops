import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAtsText, parseCvMarkdown } from '../scripts/export-ats-text.mjs';

function exported(lines, section) {
  return formatAtsText(parseCvMarkdown(lines.join('\r\n')), { section });
}

test('ATS experience keeps wrapped achievements with the correct job and without extra bullets', () => {
  assert.equal(exported([
    '## Experience',
    '### Example Company -- Remote',
    '**Lead Engineer**',
    '2024 - Present',
    '- Reduced nightly processing time',
    '  from 80 minutes to 12 minutes.',
    '  Verified the result against a month of runs.',
    '',
    '**Engineer**',
    '2022 - 2024',
    '* Built a release checklist',
    '  for ten services.',
    '- Added rollback instructions.',
  ], 'experience'), [
    '--- EXPERIENCE ---',
    'Lead Engineer at Example Company, Remote (2024 - Present)',
    '- Reduced nightly processing time from 80 minutes to 12 minutes. Verified the result against a month of runs.',
    '',
    'Engineer at Example Company, Remote (2022 - 2024)',
    '- Built a release checklist for ten services.',
    '- Added rollback instructions.',
  ].join('\n'));
});

test('ATS projects keep wrapped text in both heading and list formats', () => {
  assert.equal(exported([
    '## Projects',
    '### Library catalogue',
    '- Indexed 200,000 records',
    '  without slowing the checkout desk.',
    '',
    'Outside the bullet.',
    '### Route planner',
    '+ Rebuilt the search index',
    '  and cut response times in half.',
  ], 'projects'), [
    '--- PROJECTS ---',
    'Library catalogue',
    '- Indexed 200,000 records without slowing the checkout desk.',
    '',
    'Route planner',
    '- Rebuilt the search index and cut response times in half.',
  ].join('\n'));

  assert.equal(exported([
    '## Projects',
    '- Captioning toolkit, maintained with the',
    '  local accessibility group.',
  ], 'projects'), '--- PROJECTS ---\nCaptioning toolkit, maintained with the local accessibility group.');
});

test('ATS certifications keep wrapped issuer details and ignore separate prose', () => {
  assert.equal(exported([
    '## Certifications',
    '  - Cloud Fundamentals,',
    '    Example Training Institute (2024)',
    '',
    '   A separate note, not part of this certification.',
    '  - Data Engineering Certificate',
  ], 'certifications'), [
    '--- CERTIFICATIONS ---',
    'Cloud Fundamentals, Example Training Institute (2024)',
    'Data Engineering Certificate',
  ].join('\n'));
});
