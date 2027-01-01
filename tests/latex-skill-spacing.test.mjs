import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPatches, buildManifest } from '../lib/latex-content.mjs';

test('spaced resume skill macros expose only the skill value for editing', () => {
  const tex = String.raw`\begin{document}
\resumeSubheading{Acme}{2026}{Engineer}{Remote}
\resumeItem{Built internal tools}
\resumeSubItem {Languages}{PHP}
\resumeSubItem
  {Frameworks} {Laravel}
\resumeSubItemExtra {Example}{Ignored}
\end{document}`;
  const skills = buildManifest('cv.tex', tex).slots.filter(({ kind }) => kind === 'skill');
  assert.deepEqual(skills.map(({ text }) => text), ['PHP', 'Laravel']);
  assert.equal(applyPatches(tex, [{ id: skills[0].id, text: 'PHP and SQL' }], skills),
    tex.replace('{PHP}', '{PHP and SQL}'));
});
