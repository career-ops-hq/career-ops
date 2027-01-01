import { readFileSync, writeFileSync } from 'node:fs';

function patch(file, from, to) {
  const text = readFileSync(file, 'utf8');
  if (text.includes(to)) { console.log('already patched:', file); return; }
  if (!text.includes(from)) throw new Error('pattern not found in ' + file);
  writeFileSync(file, text.replace(from, to));
}

patch('lib/role-change-compare.mjs',
  String.raw`  const isBullet = raw => /^[ \t]*[-*•] /.test(raw);`,
  String.raw`  const isBullet = raw => /^[ \t]*(?:[-*•]|\d+[.)]) /.test(raw);`);

patch('lib/role-change-compare.mjs',
  `      else if (bullet && singleNameHeading.test(clean)) section = clean;`,
  `      else if (bullet && singleNameHeading.test(clean)) {
        // A single-name heading nested inside a scoped section (for example "- Location" with its
        // own child under "- Skills and Qualifications") saves the section so later siblings return to it.
        if (scoped.length && indent > scoped.at(-1).indent) scoped.push({ indent, section });
        section = clean;
      }`);

const TEST = 'tests/role-change-compare-skills-heading.test.mjs';
const testText = readFileSync(TEST, 'utf8');
if (!testText.includes('numbered children under a paired parent heading')) {
  const append = String.raw`

test('numbered children under a paired parent heading keep its skills section', () => {
  const result = compareDescriptions(
    '- Skills and Qualifications\n  1. Excel, Tableau\n',
    '- Skills and Qualifications\n  1. Excel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('a nested single-name heading restores the paired section for a later child', () => {
  const result = compareDescriptions(
    '## Responsibilities\n- Skills and Qualifications\n  - Location\n    - Berlin\n  - Excel, Tableau\n',
    '## Responsibilities\n- Skills and Qualifications\n  - Location\n    - Berlin\n  - Excel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});
`;
  writeFileSync(TEST, testText + append);
}
