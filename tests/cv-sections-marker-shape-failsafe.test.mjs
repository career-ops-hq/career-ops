// tests/cv-sections-marker-shape-failsafe.test.mjs — a custom template whose
// section markers are not written in the shipped shape must never cost the
// candidate content.
//
// cv-sections-core.mjs recognises a boundary as `<!--\s+[A-Z][A-Z ]*-->` in
// HTML and `%{4,}\s` in LaTeX, and falls through to an end-of-input branch when
// the following marker is written any other way. cv-templates.mjs validates a
// template's required placeholders and not its markers, so `<!--Skills-->`,
// `<!--SKILLS-->`, `<!-- Core Competencies -->` and `%%%%Experience%%%%` are all
// templates a user can legitimately install. Stripping an empty section in one
// of those used to delete every section after it, closing tags included: the
// truncated document the module's Skills sentinel note says must never happen.
//
// The fix keeps the section instead of the run. That is the module's documented
// trade — a bare header is survivable, a truncated CV is not — and it does not
// loosen the boundary, so an ordinary comment inside a section body still does
// not stop a strip (the last block below pins that down).
import { pass, fail } from './helpers.mjs';
import { stripEmptySections } from '../cv-sections-core.mjs';

console.log('\ncv-sections-core.mjs — a marker the boundary does not know is not a truncated CV');

function check(label, actual, expected) {
  if (actual === expected) pass(label);
  else fail(`${label} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const CLOSING = '</body></html>';

// --- HTML: a following marker the boundary does not recognise --------------
// Each of these is a template cv-templates.mjs accepts (it has NAME,
// EXPERIENCE and EDUCATION placeholders) with one empty section in front of a
// populated one whose marker is written differently.

const lowercaseMarker = `<html><body>
<!-- WORK EXPERIENCE -->
<div>{{EXPERIENCE}}</div>
<!--Skills-->
<div>{{SKILLS}}</div>
</body></html>
`;

const unspacedMarker = `<html><body>
<!-- PROJECTS -->
<div>{{PROJECTS}}</div>
<!--CERTIFICATIONS-->
<div>{{CERTIFICATIONS}}</div>
</body></html>
`;

const mixedCaseMarker = `<html><body>
<!-- CORE COMPETENCIES -->
<div>{{COMPETENCIES}}</div>
<!-- Awards -->
<div>{{AWARDS}}</div>
</body></html>
`;

const noFollowingMarker = `<html><body>
<!-- AWARDS -->
<div>{{AWARDS}}</div>
</body></html>
`;

const emptyExperience = { experience: [], skills: [{ category: 'S', items: 'Go' }] };
const emptyProjects = { projects: [], certifications: [{ title: 'CKA' }] };
const emptyCompetencies = { competencies: [], awards: [{ title: 'A' }] };
const emptyAwards = { awards: [] };

// The strip is a no-op for the section whose boundary overran, so the template
// comes out byte-identical: the bare header survives, nothing else is lost.
check('html: a lowercase following marker keeps the populated section',
  stripEmptySections(lowercaseMarker, emptyExperience, 'html'), lowercaseMarker);
check('html: an unspaced following marker keeps the populated section',
  stripEmptySections(unspacedMarker, emptyProjects, 'html'), unspacedMarker);
check('html: a mixed-case following marker keeps the populated section',
  stripEmptySections(mixedCaseMarker, emptyCompetencies, 'html'), mixedCaseMarker);
check('html: a template that ends after the empty section is left whole',
  stripEmptySections(noFollowingMarker, emptyAwards, 'html'), noFollowingMarker);

check('html: the populated section is still there',
  stripEmptySections(lowercaseMarker, emptyExperience, 'html').includes('{{SKILLS}}'), true);
check('html: the closing tags are still there',
  stripEmptySections(lowercaseMarker, emptyExperience, 'html').includes(CLOSING), true);

// --- LaTeX: the same template written without the banner's space -----------

const texLowercase = `\\documentclass{article}
\\begin{document}
%%%%  Experience  %%%%
{{EXPERIENCE}}
%%%%PROJECTS%%%%
{{PROJECTS}}
\\end{document}
`;

const texEmptyExperience = { experience: [], projects: [{ name: 'P' }] };

check('tex: an unspaced following banner keeps the populated section',
  stripEmptySections(texLowercase, texEmptyExperience, 'tex'), texLowercase);
check('tex: the closing \\end{document} survives',
  stripEmptySections(texLowercase, texEmptyExperience, 'tex').includes('\\end{document}'), true);

// --- The strip still does its job on the shipped marker shape --------------

const shippedShape = `<html><body>
<!-- WORK EXPERIENCE -->
<div>{{EXPERIENCE}}</div>
<!-- SKILLS -->
<div>{{SKILLS}}</div>
<!-- END -->
</body></html>
`;

const shippedStripped = stripEmptySections(shippedShape, emptyExperience, 'html');
check('html: a recognised marker still strips the empty section',
  shippedStripped.includes('WORK EXPERIENCE'), false);
check('html: the populated section behind it survives the strip',
  shippedStripped.includes('{{SKILLS}}'), true);
check('html: the strip leaves the rest of the document alone',
  shippedStripped.includes('<!-- SKILLS -->') && shippedStripped.includes('<!-- END -->'), true);

// --- An ordinary comment inside a section body is not a boundary -----------

const inBodyComment = `<html><body>
<!-- AWARDS -->
<div><!-- note to self -->{{AWARDS}}</div>
<!-- SKILLS -->
<div>{{SKILLS}}</div>
</body></html>
`;

const inBodyStripped = stripEmptySections(inBodyComment, { awards: [], skills: [{ items: 'Go' }] }, 'html');
check('html: an in-body comment does not stop the strip early',
  inBodyStripped.includes('note to self'), false);
check('html: the section after an in-body comment is untouched',
  inBodyStripped.includes('{{SKILLS}}'), true);
