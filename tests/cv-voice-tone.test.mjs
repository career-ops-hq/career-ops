import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BANNED_PHRASES, voiceIssues, voiceTellMessage, voiceDashWarning } from '../cv-voice.mjs';

test('flags template connectors like "resulting in" and "thereby"', () => {
  const issues = voiceIssues('- Built an API gateway, resulting in faster deploys.');
  assert.ok(issues.some((i) => /connector/i.test(i)));
});

test('flags 4+ consecutive "-ed" bullets across Markdown (+, -, *) and HTML <li>', () => {
  const md = [
    '+ Built service A.',
    '- Deployed service B.',
    '* Configured alerts.',
    '+ Updated pipelines.',
  ].join('\n');
  assert.ok(voiceIssues(md).some((i) => /4\+ consecutive bullets/i.test(i)));

  const html = '<ul><li>Built A.</li><li>Deployed B.</li><li>Configured C.</li><li>Updated D.</li></ul>';
  assert.ok(voiceIssues(html).some((i) => /4\+ consecutive bullets/i.test(i)));
});

test('decodes HTML entities like &mdash; before checking long dashes', () => {
  const html = '<p>Built A &mdash; fast &mdash; reliably.</p>';
  assert.ok(voiceIssues(html).length > 0);
});

test('HTML <li> normalization does not break source exemptions for lines with em-dashes', () => {
  const source = 'Owned the release calendar — the team copy';
  const html = '<ul><li>Owned the release calendar — the team copy</li></ul>';
  const issues = voiceIssues(html, source);
  assert.equal(issues.filter((i) => i.kind === 'em-dash').length, 0);
});

test('preserves bullet identity when <li> content starts on a newline', () => {
  const html = [
    '<ul>',
    '<li>\n  Built service A.\n</li>',
    '<li>\n  Deployed service B.\n</li>',
    '<li>\n  Configured alerts.\n</li>',
    '<li>\n  Updated pipelines.\n</li>',
    '</ul>',
  ].join('\n');
  const issues = voiceIssues(html);
  assert.ok(issues.some((i) => i.kind === 'bullet-verb-ed'));
});

test('resets bullet streak when heading interrupts bullet lists across roles', () => {
  const md = [
    '### Senior Engineer — Payments',
    '- Built service A.',
    '- Deployed service B.',
    '### Tech Lead — Platform',
    '- Configured alerts.',
    '- Updated pipelines.',
  ].join('\n');
  const issues = voiceIssues(md);
  assert.equal(issues.some((i) => i.kind === 'bullet-verb-ed'), false);
});

test('surfaces connector and bullet-streak issues in voiceDashWarning without blocking', () => {
  const md = [
    '- Built service A, resulting in faster deploys.',
    '- Deployed service B.',
    '- Configured alerts.',
    '- Updated pipelines.',
  ].join('\n');
  const issues = voiceIssues(md);
  assert.equal(voiceTellMessage(issues), null);
  const warning = voiceDashWarning(issues, 'cv.html');
  assert.ok(warning);
  assert.match(warning, /template connector/);
  assert.match(warning, /4\+ consecutive bullets/);
});

test('keeps bullet identity for <li><p> items, and a heading still resets the streak', () => {
  const items = ['Designed A.', 'Deployed B.', 'Configured C.', 'Updated D.'];
  const html = `<ul>${items.map((t) => `<li><p>${t}</p></li>`).join('')}</ul>`;
  assert.ok(voiceIssues(html).some((i) => i.kind === 'bullet-verb-ed'));

  const split = `<ul>${items.slice(0, 2).map((t) => `<li><p>${t}</p></li>`).join('')}</ul>`
    + '<h3>Platform</h3>'
    + `<ul>${items.slice(2).map((t) => `<li><p>${t}</p></li>`).join('')}</ul>`;
  assert.equal(voiceIssues(split).some((i) => i.kind === 'bullet-verb-ed'), false);
});

test('LaTeX \\resumeItem and \\item bullets count toward the -ed streak, without blocking', () => {
  const tex = [
    '\\resumeItemListStart',
    '  \\resumeItem{Designed service A.}',
    '  \\resumeItem{Deployed service B.}',
    '  \\resumeItem{Configured alerts.}',
    '  \\resumeItem{Updated pipelines.}',
    '\\resumeItemListEnd',
  ].join('\n');
  const issues = voiceIssues(tex);
  assert.ok(issues.some((i) => i.kind === 'bullet-verb-ed'));
  assert.equal(voiceTellMessage(issues), null);
  assert.match(voiceDashWarning(issues, 'cv.tex'), /4\+ consecutive bullets/);

  const items = [
    '\\begin{itemize}\\itemsep0pt',
    '\\item Designed service A.',
    '\\item Deployed service B.',
    '\\item Configured alerts.',
    '\\item Updated pipelines.',
    '\\end{itemize}',
  ].join('\n');
  assert.ok(voiceIssues(items).some((i) => i.kind === 'bullet-verb-ed'));
});

test('a commented-out LaTeX bullet is not read as printed text', () => {
  const cv = (...lines) => [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\begin{itemize}',
    ...lines,
    '\\end{itemize}',
    '\\end{document}',
  ].join('\n');
  const banned = `${BANNED_PHRASES[0]} payments`;
  for (const bullet of [`\\item ${banned}`, `\\resumeItem{${banned}}`]) {
    for (const comment of ['% ', '%', '  %% ', '\\item Ran the API. % ']) {
      assert.deepEqual(voiceIssues(cv(`${comment}${bullet}`), 'Ran the API.'), [], `${comment}${bullet}`);
    }
    // The same bullet without the comment is printed, so it still stops the file.
    assert.ok(voiceTellMessage(voiceIssues(cv(bullet), 'Ran the API.')), bullet);
  }
  // An escaped percent sign is text, so what follows it is still read.
  assert.ok(voiceTellMessage(voiceIssues(cv(`\\item Cut cost 20\\% and ${banned}`), 'Cut cost 20%')));
  // A commented bullet neither counts toward the "-ed" run nor breaks it.
  const ed = ['\\item Designed A.', '\\item Deployed B.', '\\item Configured C.'];
  const hasRun = (tex) => voiceIssues(tex).some((i) => i.kind === 'bullet-verb-ed');
  assert.equal(hasRun(cv(...ed, '% \\item Updated D.')), false);
  assert.equal(hasRun(cv(...ed, '% \\item Old text.', '\\item Updated D.')), true);
});
