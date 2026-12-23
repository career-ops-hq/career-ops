// tests/add-entry-section-alias.test.mjs — `add` finds the CV's experience
// section under the name the CV gives it.
//
// modes/add.md sends a role to `Work Experience`. locateSection() matched only
// a heading with that exact name, so a cv.md whose section is `## Experience`
// or `## Professional Experience` was read as having none: the role went into
// a second experience section appended at the end of the file, and re-adding a
// role already in the CV was never seen as a duplicate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAdd, locateSection } from '../add-entry.mjs';

const cvWith = (heading) => `# Jane Doe

${heading}

### Globex — Remote
**Senior Engineer**
2020 - 2022
- Built the billing pipeline

## Skills

- Python
`;

const role = (dedupKey, entry) => ({ cv: { section: 'Work Experience', dedupKey, entry } });
const levelTwo = (md) => md.split('\n').filter(l => l.startsWith('## '));

for (const heading of ['## Experience', '## Professional Experience', '## Experience:']) {
  test(`a new role goes into the existing "${heading}" section`, () => {
    const cv = cvWith(heading);
    const entry = '### Initech — Austin, TX\n**Staff Engineer**\n2018 - 2020\n- Led the platform team';
    const out = applyAdd(role('Initech', entry), { cvText: cv });
    assert.equal(out.result.cv.status, 'added');
    assert.deepEqual(levelTwo(out.cv), [heading, '## Skills']);
    assert.ok(out.cv.indexOf('### Initech') < out.cv.indexOf('## Skills'));
  });

  test(`a role already under "${heading}" is a duplicate`, () => {
    const cv = cvWith(heading);
    const entry = '### Globex — Remote\n**Senior Engineer**\n2020 - 2022';
    const out = applyAdd(role('Globex', entry), { cvText: cv });
    assert.equal(out.result.cv.status, 'duplicate');
    assert.equal(out.cv, cv);
  });
}

test('a heading with the exact name wins over an alias of it', () => {
  const md = '## Experience\n\n- a\n\n## Work Experience\n\n- b\n';
  assert.equal(locateSection(md, 'Work Experience').heading, '## Work Experience');
});

test('an unrelated section is still created when absent', () => {
  const cv = cvWith('## Experience');
  const out = applyAdd({ cv: { section: 'Publications', dedupKey: 'Paper', entry: '- **Paper** (2024)' } }, { cvText: cv });
  assert.equal(out.result.cv.status, 'added');
  assert.deepEqual(levelTwo(out.cv), ['## Experience', '## Skills', '## Publications']);
});
