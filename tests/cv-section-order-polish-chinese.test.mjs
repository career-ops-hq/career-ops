// tests/cv-section-order-polish-chinese.test.mjs: the section-order guard reads
// Polish section titles (modes/pl) and the Chinese summary titles (modes/zh and
// modes/zh-TW). cv-section-order.test.mjs covers the other Chinese titles (#3658).
//
// The alias table once held English titles only. A Polish CV then had no
// section to compare with cv.md, and one that put Education above Work
// Experience printed without complaint while the same English CV was refused.
//
// Run:  node --test tests/cv-section-order-polish-chinese.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCvSectionOrder, sectionKey } from '../generate-pdf.mjs';

const html = (titles) => titles.map((t) => `<div class="section-title">${t}</div>`).join('\n');
const cvMd = '# CV\n## Professional Summary\n## Work Experience\n## Education\n## Certifications\n## Skills';
const scrambled = html(['Podsumowanie zawodowe', 'Wykształcenie', 'Doświadczenie zawodowe']);

test('sectionKey resolves the Polish spellings CVs use', () => {
  const cases = [
    ['Certyfikaty', 'certifications'],
    ['Doświadczenie zawodowe', 'experience'],
    ['Kluczowe kompetencje', 'competencies'],
    ['Kompetencje kluczowe', 'competencies'],
    ['Podsumowanie zawodowe', 'summary'],
    ['Przebieg kariery', 'experience'],
    ['Umiejętności', 'skills'],
    ['Wykształcenie', 'education'],
    // Typed without the Polish letters.
    ['Umiejetnosci', 'skills'],
    ['Wyksztalcenie', 'education'],
  ];
  const missed = cases.filter(([title, key]) => sectionKey(title) !== key)
    .map(([title, key]) => `${title} => ${sectionKey(title)} (expected ${key})`);
  assert.deepEqual(missed, []);
});

test('sectionKey resolves the Chinese summary titles in both scripts', () => {
  assert.equal(sectionKey('专业摘要'), 'summary');
  assert.equal(sectionKey('專業摘要'), 'summary');
});

test('a Polish CV in cv.md order is accepted', () => {
  assert.doesNotThrow(() => validateCvSectionOrder(html([
    'Podsumowanie zawodowe', 'Kompetencje kluczowe', 'Doświadczenie zawodowe',
    'Wykształcenie', 'Certyfikaty', 'Umiejętności',
  ]), cvMd));
});

test('a Polish CV with Education above Work Experience is refused', () => {
  assert.throws(() => validateCvSectionOrder(scrambled, cvMd), /diverges from cv\.md/);
});

test('allowReorder turns the refusal into a warning', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  validateCvSectionOrder(scrambled, cvMd, { allowReorder: true });
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /diverges from cv\.md/);
});
