import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectTitle } from '../prescore.mjs';

// An ATS metadata label above the Title: line must not close the preamble
// scan: the labelled title is authoritative (detectTitle's documented order),
// and the residual first-line fallback used to return the salary line itself.
describe('preamble metadata labels', () => {
  it('reads the labelled title past a salary label', () => {
    assert.equal(detectTitle('Salary: $120k - $180k\nTitle: Senior Backend Engineer\n\nBody text here.'), 'Senior Backend Engineer');
  });
  it('reads the labelled title past compensation/benefits/perks labels', () => {
    for (const label of ['Compensation: competitive', 'Benefits: Health, dental', 'Perks: Free lunch']) {
      assert.equal(detectTitle(`${label}\nTitle: Senior Backend Engineer\n\nBody text here.`), 'Senior Backend Engineer');
    }
  });
  it('reads the labelled title past a salary label and a company heading', () => {
    assert.equal(detectTitle('Salary: $120k\nDepartment: Platform\n# Acme Corp\nTitle: Senior Backend Engineer\n\nBody.'), 'Senior Backend Engineer');
  });
  it('still treats Position: <work arrangement> as no title', () => {
    assert.equal(detectTitle('Position: Remote, full-time\n\nBody.'), null);
  });
  it('does not turn a title line containing the word compensation into metadata', () => {
    // No colon after the word, so the metadata skip cannot fire; the line is
    // handled exactly as before (SECTION_HEADING_RE already covered it).
    assert.equal(detectTitle('Title: Compensation Analyst\n\nBody.'), 'Compensation Analyst');
  });
  it('keeps the other metadata labels working', () => {
    for (const label of ['Location: Berlin', 'Department: Platform', 'Employment Type: Full-time', 'Start Date: ASAP']) {
      assert.equal(detectTitle(`${label}\nTitle: Senior Backend Engineer\n\nBody text here.`), 'Senior Backend Engineer');
    }
  });
});
