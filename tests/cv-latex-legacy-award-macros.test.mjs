// tests/cv-latex-legacy-award-macros.test.mjs — a custom .tex copied from a
// template that predates the award macros must keep validating and compiling.
//
// The awards section stopped reusing \resumeProjectHeading in favour of a
// dedicated \resumeAwardHeading plus \resumeAwardListStart/End. A user's own
// template in data/templates was copied from an earlier release and defines
// none of them, so after the update the builder would substitute an awards
// body that calls three undefined control sequences — the document stops
// compiling with no build-side complaint to explain it.
//
// build-cv-latex.mjs therefore fills the missing names in with
// \providecommand (so a template that defines its own keeps it, unchanged).
// These assertions run the real builder over a copy of the shipped template
// with the award macros stripped, then validate the output the same way
// generate-latex.mjs does.
import { pass, fail, ROOT, NODE, run, lastRunFailure } from './helpers.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { validateLatexContent } from '../generate-latex.mjs';
import { texMask, definesTexCommand, callsTexCommand } from '../lib/tex-macros.mjs';

console.log('\nbuild-cv-latex — legacy templates without the award macros');

const PAYLOAD = {
  name: 'Legacy Template',
  contact_line: 'Berlin, Germany',
  summary: 'Summary.',
  experience: [{
    company: 'Corp',
    role: 'Engineer',
    location: 'Remote',
    dates: '2024 - Present',
    bullets: ['Shipped things.'],
  }],
  projects: [{
    name: 'Proj',
    context: 'Python',
    dates: '2024',
    bullets: ['Built it.'],
  }],
  awards: [
    { title: 'First Award', org: 'Org A', year: '2025' },
    { title: 'Second Award', year: '2024' },
  ],
  education: [{
    institution: 'Uni',
    degree: 'BSc',
    dates: '2019',
  }],
  skills: [{ category: 'Core', items: 'Python' }],
};

/**
 * The shipped template as a custom .tex copied before this release looks:
 * no award macro definitions, awards listed through the shared subheading
 * list like the builder used to expect.
 */
function legacyTemplate() {
  const lines = readFileSync(join(ROOT, 'templates', 'cv-template.tex'), 'utf-8').split('\n');
  const kept = [];
  let inHeading = false;
  for (const line of lines) {
    if (line.startsWith('\\newcommand{\\resumeAwardHeading}')) { inHeading = true; continue; }
    if (inHeading) { if (line === '}') inHeading = false; continue; }
    if (line.startsWith('\\newcommand{\\resumeAwardListStart}') || line.startsWith('\\newcommand{\\resumeAwardListEnd}')) continue;
    kept.push(line
      .replace('\\resumeAwardListStart', '\\resumeSubHeadingListStart')
      .replace('\\resumeAwardListEnd', '\\resumeSubHeadingListEnd'));
  }
  return kept.join('\n');
}

const dir = mkdtempSync(join(tmpdir(), 'cv-latex-legacy-'));
try {
  const templates = join(dir, 'data', 'templates');
  mkdirSync(templates, { recursive: true });
  const legacy = legacyTemplate();
  if (legacy.includes('resumeAward')) {
    fail('could not build a legacy template — the shipped template no longer isolates the award macros');
  } else {
    writeFileSync(join(templates, 'cv-template.legacy.tex'), legacy);
    const input = join(dir, 'legacy.json');
    const output = join(dir, 'legacy.tex');
    writeFileSync(input, JSON.stringify(PAYLOAD));

    const status = run(NODE, [join(ROOT, 'build-cv-latex.mjs'), input, output, '--template=legacy'], {
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    if (status === null || !existsSync(output)) {
      const f = lastRunFailure();
      fail(`build-cv-latex.mjs produced no .tex for a legacy template (exit ${f?.status}) - ${(f?.stderr || '').trim().split('\n').pop()}`);
    } else {
      const tex = readFileSync(output, 'utf-8');

      for (const cmd of ['resumeAwardHeading', 'resumeAwardListStart', 'resumeAwardListEnd']) {
        tex.includes(`\\providecommand{\\${cmd}}`)
          ? pass(`a legacy template gets a \\providecommand fallback for \\${cmd}`)
          : fail(`no \\providecommand fallback for \\${cmd} — the awards body calls an undefined control sequence`);
      }

      const headAt = tex.indexOf('\\providecommand{\\resumeAwardHeading}');
      const beginAt = tex.indexOf('\\begin{document}');
      headAt !== -1 && beginAt !== -1 && headAt < beginAt
        ? pass('the fallbacks sit in the preamble, ahead of \\begin{document}')
        : fail('the fallbacks are missing or land after \\begin{document}');

      // The boundary is the one TeX runs: masking it must leave
      // \begin{document} itself intact, or the fallbacks land at the top of
      // the file (above \documentclass) and a preamble \input that defines
      // the same names fails with "already defined".
      const outLines = tex.split('\n');
      const boundaryLine = outLines.findIndex((l) => l.trim() === '\\begin{document}');
      const preambleFallbacks = boundaryLine >= 3
        ? outLines.slice(boundaryLine - 3, boundaryLine)
        : [];
      preambleFallbacks.length === 3 && preambleFallbacks.every((l) => l.startsWith('\\providecommand{\\resumeAward'))
        ? pass('the fallbacks are inserted immediately before the active \\begin{document}, not at the top of the file')
        : fail(`expected the three fallbacks directly above \\begin{document}, found ${JSON.stringify(preambleFallbacks)}`);

      const firstUse = tex.indexOf('\\resumeAwardHeading\n');
      firstUse === -1 || (headAt !== -1 && headAt < firstUse)
        ? pass('the fallback is defined before the first award uses it')
        : fail('the awards body calls \\resumeAwardHeading before the fallback defines it');

      const awardCount = (tex.match(/\\resumeAwardHeading\s*\n/g) || []).length;
      awardCount === PAYLOAD.awards.length
        ? pass(`all ${PAYLOAD.awards.length} awards render through the fallback heading`)
        : fail(`expected ${PAYLOAD.awards.length} award rows, found ${awardCount} occurrences`);

      const { issues } = validateLatexContent(tex, false, null);
      issues.length === 0
        ? pass('the legacy-template .tex validates clean')
        : fail(`the legacy-template .tex validates with issues: ${JSON.stringify(issues)}`);
    }

    // A template that only MENTIONS the macro in a comment defines nothing:
    // the substring check counted the comment as a definition, injected no
    // fallback, and the awards body called a command the preamble never
    // defined. A definition is what counts, a comment and a use are not.
    const commented = legacy.replace(
      '\\begin{document}',
      '% \\resumeAwardHeading is unavailable in this copy - see templates/README.md\n\\begin{document}',
    );
    writeFileSync(join(templates, 'cv-template.commented.tex'), commented);
    const commentedOut = join(dir, 'commented.tex');
    const commentedStatus = run(NODE, [join(ROOT, 'build-cv-latex.mjs'), input, commentedOut, '--template=commented'], {
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    if (commentedStatus === null || !existsSync(commentedOut)) {
      const f = lastRunFailure();
      fail(`build-cv-latex.mjs produced no .tex for the commented template (exit ${f?.status}) - ${(f?.stderr || '').trim().split('\n').pop()}`);
    } else {
      const tex = readFileSync(commentedOut, 'utf-8');
      tex.includes('\\providecommand{\\resumeAwardHeading}')
        ? pass('a template that names the macro only in a comment still gets the fallback')
        : fail('a comment mentioning \\resumeAwardHeading was read as a definition, so no fallback was injected');
    }

    // The built-in template defines its own macros: nothing may be injected,
    // or \providecommand would be dead weight (and hide a real template edit).
    const bundledOut = join(dir, 'bundled.tex');
    const bundledStatus = run(NODE, [join(ROOT, 'build-cv-latex.mjs'), input, bundledOut], {
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    if (bundledStatus === null || !existsSync(bundledOut)) {
      const f = lastRunFailure();
      fail(`build-cv-latex.mjs produced no .tex for the bundled template (exit ${f?.status}) - ${(f?.stderr || '').trim().split('\n').pop()}`);
    } else {
      const tex = readFileSync(bundledOut, 'utf-8');
      !tex.includes('\\providecommand{\\resumeAwardHeading}')
        ? pass('a template that defines the award macros gets no fallback injected')
        : fail('the fallback was injected into the bundled template that already defines \\resumeAwardHeading');
    }

    // Definitions TeX would never run are not definitions: a \iffalse branch,
    // a line break followed by the word (\\newcommand), and a definition
    // nested inside another macro's body. Each one was read as a live
    // definition, so no fallback was injected and the awards body called a
    // name the preamble never defined.
    const dormantDefinitions = [
      ['iffalse', '\\iffalse\n\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}\n\\fi\n'],
      ['escaped', '\\\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}\n'],
      ['nested', '\\newcommand{\\unusedBody}{\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}}\n'],
    ];
    for (const [name, snippet] of dormantDefinitions) {
      const variant = legacy.replace('\\begin{document}', `${snippet}\\begin{document}`);
      writeFileSync(join(templates, `cv-template.${name}.tex`), variant);
      const variantOut = join(dir, `${name}.tex`);
      const variantStatus = run(NODE, [join(ROOT, 'build-cv-latex.mjs'), input, variantOut, `--template=${name}`], {
        env: { ...process.env, CAREER_OPS_ROOT: dir },
      });
      if (variantStatus === null || !existsSync(variantOut)) {
        const f = lastRunFailure();
        fail(`build-cv-latex.mjs produced no .tex for the ${name} template (exit ${f?.status}) - ${(f?.stderr || '').trim().split('\n').pop()}`);
      } else {
        const tex = readFileSync(variantOut, 'utf-8');
        tex.includes('\\providecommand{\\resumeAwardHeading}')
          ? pass(`a ${name} definition of \\resumeAwardHeading still gets the fallback`)
          : fail(`a ${name} definition was read as live, so no fallback was injected`);
        const { issues } = validateLatexContent(tex, false, null);
        issues.length === 0
          ? pass(`the ${name}-template .tex validates clean`)
          : fail(`the ${name}-template .tex validates with issues: ${JSON.stringify(issues)}`);
      }
    }

    // TeX does run a definition in the \else arm of an \iffalse, and a
    // \gdef inside an ordinary group is a global definition like any other;
    // neither may get a fallback on top (\providecommand would be harmless
    // there, but the template's own definition is what should render).
    const liveDefinitions = [
      ['elsearm', '\\iffalse\\else\n\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}\n\\fi\n'],
      ['gdefgroup', '{\\gdef\\resumeAwardHeading#1#2{\\resumeProjectHeading{#1}{#2}}}\n'],
      ['atbegin', '\\AtBeginDocument{\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}}\n'],
    ];
    for (const [name, snippet] of liveDefinitions) {
      const variant = legacy.replace('\\begin{document}', `${snippet}\\begin{document}`);
      writeFileSync(join(templates, `cv-template.${name}.tex`), variant);
      const variantOut = join(dir, `${name}.tex`);
      const variantStatus = run(NODE, [join(ROOT, 'build-cv-latex.mjs'), input, variantOut, `--template=${name}`], {
        env: { ...process.env, CAREER_OPS_ROOT: dir },
      });
      if (variantStatus === null || !existsSync(variantOut)) {
        const f = lastRunFailure();
        fail(`build-cv-latex.mjs produced no .tex for the ${name} template (exit ${f?.status}) - ${(f?.stderr || '').trim().split('\n').pop()}`);
      } else {
        const tex = readFileSync(variantOut, 'utf-8');
        !tex.includes('\\providecommand{\\resumeAwardHeading}')
          ? pass(`a ${name} definition of \\resumeAwardHeading is read as live and kept`)
          : fail(`a ${name} definition was read as dormant, so a fallback was injected over it`);
        const { issues } = validateLatexContent(tex, false, null);
        issues.length === 0
          ? pass(`the ${name}-template .tex validates clean`)
          : fail(`the ${name}-template .tex validates with issues: ${JSON.stringify(issues)}`);
      }
    }

    // A \begin{document} inside a skipped \iffalse branch is not the boundary
    // either: the fallbacks would land in code TeX never runs.
    const skippedBoundary = legacy.replace('\\begin{document}', '\\iffalse\n\\begin{document}\n\\fi\n\\begin{document}');
    writeFileSync(join(templates, 'cv-template.skippedboundary.tex'), skippedBoundary);
    const skippedOut = join(dir, 'skippedboundary.tex');
    const skippedStatus = run(NODE, [join(ROOT, 'build-cv-latex.mjs'), input, skippedOut, '--template=skippedboundary'], {
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    if (skippedStatus === null || !existsSync(skippedOut)) {
      const f = lastRunFailure();
      fail(`build-cv-latex.mjs produced no .tex for the skipped-boundary template (exit ${f?.status}) - ${(f?.stderr || '').trim().split('\n').pop()}`);
    } else {
      const tex = readFileSync(skippedOut, 'utf-8');
      const skippedLines = tex.split('\n');
      const liveBoundary = skippedLines.reduce((acc, l, i) => (l.trim() === '\\begin{document}' ? i : acc), -1);
      const skippedFallbacks = liveBoundary >= 3 ? skippedLines.slice(liveBoundary - 3, liveBoundary) : [];
      skippedFallbacks.length === 3 && skippedFallbacks.every((l) => l.startsWith('\\providecommand{\\resumeAward'))
        ? pass('a \\begin{document} inside \\iffalse is not where the fallbacks go')
        : fail(`expected the three fallbacks above the live \\begin{document}, found ${JSON.stringify(skippedFallbacks)}`);
      const iffalseLine = skippedLines.findIndex((l) => l.trim() === '\\iffalse');
      iffalseLine !== -1 && liveBoundary !== -1 && iffalseLine < liveBoundary
        ? pass('the skipped block stays above the live boundary')
        : fail('the \\iffalse block was rewritten while inserting the fallbacks');
    }

    // A commented \begin{document} is not the boundary. Inserting there
    // commented out the first fallback and turned the comment into a second,
    // live document boundary.
    const commentedBoundary = legacy.replace('\\begin{document}', '% Body starts at \\begin{document}\n\\begin{document}');
    writeFileSync(join(templates, 'cv-template.commentedboundary.tex'), commentedBoundary);
    const boundaryOut = join(dir, 'commentedboundary.tex');
    const boundaryStatus = run(NODE, [join(ROOT, 'build-cv-latex.mjs'), input, boundaryOut, '--template=commentedboundary'], {
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    if (boundaryStatus === null || !existsSync(boundaryOut)) {
      const f = lastRunFailure();
      fail(`build-cv-latex.mjs produced no .tex for the commented-boundary template (exit ${f?.status}) - ${(f?.stderr || '').trim().split('\n').pop()}`);
    } else {
      const tex = readFileSync(boundaryOut, 'utf-8');
      const lines = tex.split('\n');
      const activeBoundaries = lines.filter((l) => l.includes('\\begin{document}') && !l.trimStart().startsWith('%'));
      activeBoundaries.length === 1
        ? pass('a commented \\begin{document} does not become a second document boundary')
        : fail(`expected 1 active \\begin{document}, found ${activeBoundaries.length}`);
      const activeFallbacks = lines.filter((l) => /^\s*\\providecommand\{\\resumeAward(Heading|ListStart|ListEnd)\}/.test(l)).length;
      activeFallbacks === 3
        ? pass('all three fallbacks stay active when a commented boundary sits above the real one')
        : fail(`expected ${3} active fallbacks, found ${activeFallbacks}`);
      tex.includes('% Body starts at \\begin{document}')
        ? pass('the commented boundary is left as written')
        : fail('the comment text around \\begin{document} was rewritten');
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}


// --- Validation: the award heading is required only when a document calls it
//
// A .tex exported from the previous template has no awards section calling
// \resumeAwardHeading and no definition either. Requiring the name outright
// rejected those files before compilation; the check now asks for the heading
// only when the document uses it, and then wants a definition, not a mention.

function minimalTex(body) {
  return [
    '\\documentclass{article}',
    '\\pdfgentounicode=1',
    '\\begin{document}',
    '\\section{Education}',
    '\\section{Projects}',
    '\\section{Skills}',
    '\\resumeSubheading',
    '\\resumeItem',
    '\\resumeProjectHeading',
    body,
    '\\end{document}',
  ].join('\n');
}

{
  const legacyExport = validateLatexContent(minimalTex(''), false, null);
  legacyExport.issues.length === 0
    ? pass('a .tex exported before the award macro validates without it')
    : fail(`a legacy export was rejected for a macro it never calls: ${JSON.stringify(legacyExport.issues)}`);

  const called = validateLatexContent(minimalTex('\\resumeAwardHeading\n  {\\textbf{Gold}}{2024}'), false, null);
  called.issues.some((i) => /resumeAwardHeading/.test(i))
    ? pass('a document that calls \\resumeAwardHeading without defining it is flagged')
    : fail(`an undefined \\resumeAwardHeading went unreported: ${JSON.stringify(called.issues)}`);

  const defined = validateLatexContent(
    minimalTex('\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}\n\\resumeAwardHeading\n  {\\textbf{Gold}}{2024}'),
    false, null);
  defined.issues.length === 0
    ? pass('a document that defines the award heading validates clean')
    : fail(`a defined \\resumeAwardHeading was flagged: ${JSON.stringify(defined.issues)}`);

  const commentOnly = validateLatexContent(minimalTex('% \\resumeAwardHeading is unavailable in this copy'), false, null);
  commentOnly.issues.length === 0
    ? pass('a comment naming the award heading is neither a call nor a definition')
    : fail(`a comment mentioning \\resumeAwardHeading was read as a call: ${JSON.stringify(commentOnly.issues)}`);

  // \verb**\resumeAwardHeading* is valid TeX: the first * is the starred form,
  // the second * is the delimiter. Reading it as code reported a missing
  // definition for a call that never happens.
  const verbStar = validateLatexContent(minimalTex('\\verb**\\resumeAwardHeading*'), false, null);
  verbStar.issues.length === 0
    ? pass('a \\verb* with the * delimiter is verbatim, not a call')
    : fail(`a \\verb**\\resumeAwardHeading* was read as a call: ${JSON.stringify(verbStar.issues)}`);

  // Definition detection and call detection have to agree on what "dormant"
  // means. A document whose only mention is a definition inside \iffalse (or
  // inside a macro nobody invokes) is neither a call nor a definition, so
  // there is nothing to report.
  const dormantOnly = [
    ['iffalse', '\\iffalse\n\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}\n\\fi'],
    ['unusedbody', '\\newcommand{\\unusedBody}{\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}}'],
  ];
  for (const [name, body] of dormantOnly) {
    const res = validateLatexContent(minimalTex(body), false, null);
    res.issues.length === 0
      ? pass(`a ${name} definition is neither a call nor a definition`)
      : fail(`a ${name} definition was reported: ${JSON.stringify(res.issues)}`);
  }

  // \iffalse\else<definition>i and {\gdef...} are executed by TeX.
  const liveDefs = [
    ['elsearm', '\\iffalse\\else\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}\\fi\n\\resumeAwardHeading{x}{y}'],
    ['gdefgroup', '{\\gdef\\resumeAwardHeading#1#2{\\resumeProjectHeading{#1}{#2}}}\n\\resumeAwardHeading{x}{y}'],
    ['hook', '\\AtBeginDocument{\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}}\n\\resumeAwardHeading{x}{y}'],
  ];
  for (const [name, body] of liveDefs) {
    const res = validateLatexContent(minimalTex(body), false, null);
    !res.issues.some((i) => /resumeAwardHeading/.test(i))
      ? pass(`a ${name} definition counts as a live definition`)
      : fail(`a ${name} definition was not counted: ${JSON.stringify(res.issues)}`);
  }

  // A call held in a macro body is only a call when the macro is invoked.
  const invokedCall = validateLatexContent(
    minimalTex('\\newcommand{\\awardRow}{\\resumeAwardHeading{x}{y}}\n\\awardRow'), false, null);
  invokedCall.issues.some((i) => /resumeAwardHeading/.test(i))
    ? pass('a call inside an invoked macro is still flagged as undefined')
    : fail(`an invoked macro calling \\resumeAwardHeading went unreported: ${JSON.stringify(invokedCall.issues)}`);

  const unusedCall = validateLatexContent(
    minimalTex('\\newcommand{\\awardRow}{\\resumeAwardHeading{x}{y}}'), false, null);
  unusedCall.issues.length === 0
    ? pass('a call inside a macro nobody invokes is not a call')
    : fail(`an unused macro body was read as a call: ${JSON.stringify(unusedCall.issues)}`);
}


// --- Review round 3: shapes TeX reads differently from their spelling
//
// A definition or a call only counts where TeX would actually run it: the
// dead arm of an \iftrue, a definition local to a { … } group, a default
// argument an invocation leaves out, a definition stored inside an invoked
// body, and the document boundary stored in a macro nobody runs.
{
  const issuesOf = (body) => validateLatexContent(minimalTex(body), false, null).issues;
  const flagged = (body) => issuesOf(body).some((i) => /resumeAwardHeading/.test(i));

  // \iftrue runs the true arm: a definition in the \else arm never happens.
  flagged('\\iftrue\\else\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}\\fi\n\\resumeAwardHeading{x}{y}')
    ? pass('a definition in the \\else arm of \\iftrue is not a definition')
    : fail('a \\iftrue\\else definition was counted as live');

  const iftrueLive = issuesOf('\\iftrue\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}\\else\\fi\n\\resumeAwardHeading{x}{y}');
  iftrueLive.length === 0
    ? pass('a definition in the true arm of \\iftrue is live')
    : fail(`a \\iftrue true-arm definition was not counted: ${JSON.stringify(iftrueLive)}`);

  // {\newcommand…} is local to the braces: after the group closes the name
  // is undefined again, so the fallback is still needed.
  flagged('{\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}}\n\\resumeAwardHeading{x}{y}')
    ? pass('a \\newcommand local to a { … } group is not a definition')
    : fail('a grouped \\newcommand was counted as a live definition');

  // Truncated input (`\def\` at the very end) reaches validation: it must
  // answer, not throw a TypeError out of the scanner.
  let truncated = null;
  try { truncated = definesTexCommand('\\def\\', 'resumeAwardHeading') || callsTexCommand('\\def\\', 'resumeAwardHeading'); }
  catch (e) { truncated = `threw: ${e.message}`; }
  typeof truncated === 'boolean'
    ? pass('a truncated \\def\\ does not throw out of validation')
    : fail(`validation threw on \\def\\: ${truncated}`);

  // The optional default is code: an invocation that omits the argument runs it.
  flagged('\\newcommand{\\awardRow}[1][\\resumeAwardHeading{x}{y}]{#1}\n\\awardRow')
    ? pass('a default argument an invocation uses is a call')
    : fail('a call in a used optional default went unreported');
  const defaultUnused = issuesOf('\\newcommand{\\awardRow}[1][\\resumeAwardHeading{x}{y}]{#1}');
  defaultUnused.length === 0
    ? pass('a default argument of a macro nobody invokes is not a call')
    : fail(`an unused macro default was read as a call: ${JSON.stringify(defaultUnused)}`);
  const defaultGiven = issuesOf('\\newcommand{\\awardRow}[1][\\resumeAwardHeading{x}{y}]{#1}\n\\awardRow[plain]');
  defaultGiven.length === 0
    ? pass('a default argument the invocation overrides is not a call')
    : fail(`an overridden default was read as a call: ${JSON.stringify(defaultGiven)}`);

  // An invoked body that defines another macro calls nothing.
  const nestedInInvoked = issuesOf('\\newcommand{\\mk}{\\newcommand{\\bar}{\\resumeAwardHeading}}\n\\mk');
  nestedInInvoked.length === 0
    ? pass('a definition nested in an invoked macro is not a call')
    : fail(`a nested definition in an invoked body was read as a call: ${JSON.stringify(nestedInInvoked)}`);

  // The boundary search ignores a \begin{document} stored in a macro body.
  const boundarySource = '\\newcommand{\\unused}{\\begin{document}}\n\\begin{document}\n';
  const masked = texMask(boundarySource);
  masked.indexOf('\\begin{document}') === boundarySource.lastIndexOf('\\begin{document}')
    && masked.length === boundarySource.length
    ? pass('a \\begin{document} inside a macro body is not the boundary')
    : fail(`texMask kept the wrong boundary: ${JSON.stringify(masked)}`);
}


// --- Review round 5: conditionals, hook arguments and unused defaults
{
  const boxed = '\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}';

  // \ifthenelse is not a primitive conditional: it has no \fi, so it must not
  // raise the \if depth past the \fi that really closes the \iftrue.
  const afterIfthenelse = `\\iftrue\\else\\ifthenelse{\\boolean{a}}{x}{y}\\fi${boxed}`;
  definesTexCommand(afterIfthenelse, 'resumeAwardHeading')
    ? pass('an \\ifthenelse does not swallow the \\fi that ends an \\iftrue arm')
    : fail('\\ifthenelse raised the conditional depth past the real \\fi');

  const falseArmIfthenelse = `\\iffalse\\ifthenelse{a}{b}{c}\\fi${boxed}`;
  definesTexCommand(falseArmIfthenelse, 'resumeAwardHeading')
    ? pass('an \\ifthenelse does not hide the definition after an \\iffalse block')
    : fail('\\ifthenelse inside \\iffalse swallowed the code after \\fi');

  // The true arm of an \iftrue can hold an skipped block of its own.
  const nestedSkip = `\\iftrue\\iffalse${boxed}\\fi\\else\\fi`;
  !definesTexCommand(nestedSkip, 'resumeAwardHeading')
    ? pass('an \\iffalse block nested in the retained \\iftrue arm still hides its definition')
    : fail('a definition inside a nested \\iffalse block was read as live');

  // \AtBeginDocument is written over several lines in real templates.
  const hookNextLine = `\\AtBeginDocument\n{${boxed}}`;
  definesTexCommand(hookNextLine, 'resumeAwardHeading')
    ? pass('a multi-line \\AtBeginDocument argument is a live definition')
    : fail('a \\AtBeginDocument argument on the next line was treated as a local group');

  const relaxNextLine = `\\relax\n{${boxed}}`;
  !definesTexCommand(relaxNextLine, 'resumeAwardHeading')
    ? pass('a brace after a line break that is not a hook still opens a local group')
    : fail('a brace on the next line after \\relax was treated as an argument');

  // A default the body never reads is discarded by TeX.
  const unusedDefault = '\\newcommand{\\awardRow}[1][\\resumeAwardHeading{x}{y}]{plain}\n\\awardRow';
  !callsTexCommand(unusedDefault, 'resumeAwardHeading')
    ? pass('a default the replacement text never reads with #1 is not a call')
    : fail('a discarded optional default was read as a call');
}

// --- Review round 6: conditional aliases and end-hook definitions
{
  const boxed = '\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}';

  // \let\ifdraft\iftrue makes a conditional under another name: it opens a
  // branch whose own \fi must be counted, or the skipped \iffalse arm ends
  // early and the dormant definition reads as live.
  const alias = `\\let\\ifdraft\\iftrue\n\\iffalse\n  \\ifdraft x\\fi\n  ${boxed}\n\\fi`;
  !definesTexCommand(alias, 'resumeAwardHeading')
    ? pass('a \\\\let alias of a conditional is counted when its \\\\fi is nested')
    : fail('a \\\\let conditional alias was not counted, so the skipped arm ended early');

  const ordinaryAlias = `\\let\\ifdraft\\relax\n\\iffalse\n  \\ifdraft x\\fi\n  ${boxed}\n\\fi`;
  definesTexCommand(ordinaryAlias, 'resumeAwardHeading')
    ? pass('a \\\\let of an ordinary command is not a conditional')
    : fail('a \\\\let of \\\\relax was counted as a conditional');

  // A definition inside \AtEndDocument runs after the body has called it, so
  // it does not answer a body call.
  const endHook = `\\begin{document}\n\\resumeAwardHeading{A}{B}\n\\AtEndDocument{${boxed}}\n\\end{document}\n`;
  !definesTexCommand(endHook, 'resumeAwardHeading')
    ? pass('a definition in \\\\AtEndDocument is not available to a body call')
    : fail('an \\\\AtEndDocument definition answered a body call');

  const endHookBoxed = `\\begin{document}\n\\resumeAwardHeading{A}{B}\n\\AtEndDocument{\\mbox{${boxed}}}\n\\end{document}\n`;
  !definesTexCommand(endHookBoxed, 'resumeAwardHeading')
    ? pass('a definition nested in an \\\\AtEndDocument argument is not available to a body call')
    : fail('a nested definition in \\\\AtEndDocument answered a body call');

  const beginHook = `\\begin{document}\n\\resumeAwardHeading{A}{B}\n\\AtBeginDocument{${boxed}}\n\\end{document}\n`;
  definesTexCommand(beginHook, 'resumeAwardHeading')
    ? pass('a definition in \\\\AtBeginDocument still answers a body call')
    : fail('an \\\\AtBeginDocument definition stopped counting');
}

// --- Review round 7: positional conditional aliases, global end-hook defs
{
  const boxed = '\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}';

  // A \let written after the skipped branch does not act inside it: \ifdraft
  // is not yet a conditional there, so its \fi closes the \iffalse and the
  // definition after it is live.
  const lateAlias = `\\documentclass{article}\n\\iffalse\\ifdraft ignored\\fi\n${boxed}\n\\let\\ifdraft\\iftrue\n\\begin{document}\n\\resumeAwardHeading{A}{B}\n\\end{document}\n`;
  definesTexCommand(lateAlias, 'resumeAwardHeading')
    ? pass('a \\\\let alias after a skipped branch does not count inside it')
    : fail('a later \\\\let alias masked code before it');

  // The alias still counts from where it is written.
  const earlyAlias = `\\let\\ifdraft\\iftrue\n\\iffalse\n  \\ifdraft x\\fi\n  ${boxed}\n\\fi\n`;
  !definesTexCommand(earlyAlias, 'resumeAwardHeading')
    ? pass('an alias written before the skipped branch still counts')
    : fail('an alias established before the branch stopped counting');

  // A global definition in \AtEndDocument still runs after the body call.
  const endHookGdef = `\\begin{document}\n\\resumeAwardHeading{A}{B}\n\\AtEndDocument{\\gdef\\resumeAwardHeading#1#2{#1#2}}\n\\end{document}\n`;
  !definesTexCommand(endHookGdef, 'resumeAwardHeading')
    ? pass('a \\\\gdef in \\\\AtEndDocument does not answer a body call')
    : fail('an \\\\AtEndDocument \\\\gdef answered a body call');

  const endHookGlobal = `\\begin{document}\n\\resumeAwardHeading{A}{B}\n\\AtEndDocument{\\global\\def\\resumeAwardHeading#1#2{#1#2}}\n\\end{document}\n`;
  !definesTexCommand(endHookGlobal, 'resumeAwardHeading')
    ? pass('a \\\\global\\\\def in \\\\AtEndDocument does not answer a body call')
    : fail('an \\\\AtEndDocument \\\\global\\\\def answered a body call');
}
