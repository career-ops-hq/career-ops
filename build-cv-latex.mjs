#!/usr/bin/env node

import { randomUUID } from 'node:crypto';
import { readFile, writeFile, stat } from 'fs/promises';
import { accessSync, chmodSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'fs';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';
import { resolve, dirname, basename, join } from 'path';
import { fileURLToPath } from 'url';
import { tmpdir } from 'os';
import { escapeLatex, sanitizeUrl } from './lib/latex-escape.mjs';
import { resolveTemplate } from './cv-templates.mjs';
import { stripEmptySections } from './cv-sections-core.mjs';
import { hasRequiredFields, hasText, validatePayload } from './lib/cv-payload-schema.mjs';
import { latexPayloadFactHtml } from './lib/cv-payload-facts.mjs';
import { definesTexCommand, stripTexComments, texMask } from './lib/tex-macros.mjs';
import { resolvePageFormat } from './lib/page-format.mjs';
import { getCareerOpsRoot, getProfilePath } from './path-resolver.mjs';
import { isWorkspaceOrTempOutput } from './tracker-utils.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = resolve(__dirname, 'templates', 'cv-template.tex');
const PLACEHOLDER_RE = /\{\{[A-Z_]+\}\}/g;

// Markdown bold inside bullets — the LaTeX half of #1728, which taught the HTML
// path to render `**text**` as <strong> (normalizeTextForATS in generate-pdf.mjs).
// escapeLatex() leaves `*` alone because it is not a LaTeX special character, so
// the markers reached the .tex verbatim and printed as literal asterisks (#3351).
//
// Order is the safety property, and it mirrors the HTML twin: escapeLatex() runs
// FIRST, so every backslash and brace in the payload is already neutralized
// (`\` becomes \textbackslash{}, braces become \{ \}). Nothing the candidate wrote
// can survive as a real control sequence — this pass only reinterprets the `**`
// markers, which escaping deliberately left untouched. Same regex as the HTML
// path so the two twins agree on what counts as bold.
//
// The gate covers every field this builder emits inside a \resumeItem: experience
// bullets, project bullets, and the education coursework line. Coursework does not
// carry the payload key `bullets`, but it renders as a bullet, and a bullet whose
// emphasis silently prints as `**` is the bug being fixed — the shape of the
// output decides what goes through the gate, not the name of the payload field.
const MARKDOWN_BOLD_RE = /\*\*([^*]+?)\*\*/g;

/**
 * Escape bullet text, then restore markdown bold as \textbf.
 *
 * Use this for every value that ends up inside a \resumeItem; use escapeLatex
 * directly everywhere else, where `**` is meant to stay literal.
 *
 * @param {string} text raw payload text, not yet escaped
 * @returns {string} LaTeX-safe text with `**…**` spans rendered as \textbf{…}
 */
function escapeLatexBullet(text) {
  // Replacer FUNCTION, not a string: escaped text is full of `\$` and `\&`, and a
  // string replacement would reinterpret `$&` and friends as match references
  // (same trap the render path documents below).
  return escapeLatex(text).replace(MARKDOWN_BOLD_RE, (_, inner) => `\\textbf{${inner}}`);
}

/**
 * Render the Education section as \resumeSubheading blocks.
 *
 * An entry's optional `coursework` becomes a single \resumeItem line, which is
 * why it goes through escapeLatexBullet rather than escapeLatex.
 *
 * @param {Array<object>} entries `education[]` from the payload
 * @returns {string} LaTeX for the section body, or '' when there is nothing to render
 */
function buildEducation(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  const blocks = [];
  for (const e of entries) {
    if (!hasRequiredFields(e, 'education', 'tex')) continue;
    let block = `    \\resumeSubheading\n      {${escapeLatex(e.institution)}}{${escapeLatex(e.location)}}\n      {${escapeLatex(e.degree)}}{${escapeLatex(e.dates)}}`;
    if (Array.isArray(e.coursework) && e.coursework.length > 0) {
      const courses = e.coursework.map(c => escapeLatexBullet(c)).join(', ');
      block += `\n        \\resumeItemListStart\n            \\resumeItem{\\textbf{Coursework:} ${courses}}\n        \\resumeItemListEnd`;
    }
    blocks.push(block);
  }
  return blocks.join('\n\n');
}

/**
 * Render the Work Experience section as \resumeSubheading blocks.
 *
 * @param {Array<object>} entries `experience[]` from the payload
 * @returns {string} LaTeX for the section body, or '' when there is nothing to render
 */
function buildExperience(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  const blocks = [];
  for (const e of entries) {
    if (!hasRequiredFields(e, 'experience', 'tex')) continue;
    const bullets = Array.isArray(e.bullets) ? e.bullets.map(b => `            \\resumeItem{${escapeLatexBullet(b)}}`).join('\n') : '';
    blocks.push(`    \\resumeSubheading\n      {${escapeLatex(e.company)}}{${escapeLatex(e.dates)}}\n      {${escapeLatex(e.role)}}{${escapeLatex(e.location)}}\n      \\resumeItemListStart\n${bullets}\n      \\resumeItemListEnd`);
  }
  return blocks.join('\n\n');
}

/**
 * Render the Projects section as \resumeProjectHeading blocks.
 *
 * A valid `url` turns the project name into an \href link (#3198); the name
 * itself stays escaped either way.
 *
 * @param {Array<object>} entries `projects[]` from the payload
 * @returns {string} LaTeX for the section body, or '' when there is nothing to render
 */
function buildProjects(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  const blocks = [];
  for (const e of entries) {
    if (!hasRequiredFields(e, 'projects', 'tex')) continue;
    const context = e.context ? ` \\emph{$|$ ${escapeLatex(e.context)}}` : '';
    const url = sanitizeUrl(e.url);
    const nameFormatted = url
      ? `\\href{${escapeLatex(url, 'url')}}{\\textbf{${escapeLatex(e.name)}}}`
      : `\\textbf{${escapeLatex(e.name)}}`;
    const bullets = Array.isArray(e.bullets) ? e.bullets.map(b => `            \\resumeItem{${escapeLatexBullet(b)}}`).join('\n') : '';
    blocks.push(`    \\resumeProjectHeading\n      {${nameFormatted}${context}}{${escapeLatex(e.dates || '')}}\n      \\resumeItemListStart\n${bullets}\n      \\resumeItemListEnd`);
  }
  return blocks.join('\n\n');
}

// Awards are one line each — no bullet list — so they use
// \resumeAwardHeading (bold left column, year right): \resumeProjectHeading
// would fit the row but its -7pt tail pulls whatever follows into the award
// line, and a blank line between two awards would start a new paragraph and
// widen the gap. One newline keeps them a single list. The issuing body
// follows the title in the same $|$ style buildProjects() uses for context.
function buildAwards(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  const blocks = [];
  for (const e of entries) {
    if (!hasRequiredFields(e, 'awards', 'tex')) continue;
    const org = e.org ? ` \\emph{$|$ ${escapeLatex(e.org)}}` : '';
    blocks.push(`    \\resumeAwardHeading\n      {\\textbf{${escapeLatex(e.title)}}${org}}{${escapeLatex(e.year)}}`);
  }
  return blocks.join('\n');
}

// The award macros ship with the templates in this release. A user's own .tex
// copied from an earlier template (data/templates/cv-template.<name>.tex) has
// only \resumeProjectHeading and the shared subheading list, while the awards
// body now calls \resumeAwardHeading and its list pair — three undefined
// control sequences that stop the document compiling the moment the core
// updates, with no build-side complaint to explain it. Define the missing
// names as the rendering that template already had, and use \providecommand
// so a template that does define its own keeps it.
//
// "Missing" means no DEFINITION, not no mention: a comment that names the
// command (`% \resumeAwardHeading is unavailable here`) or a template that
// calls it does not provide it, and counting either would leave the built .tex
// with an undefined control sequence.
const LEGACY_AWARD_MACROS = [
  ['\\resumeAwardHeading', '\\providecommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}'],
  ['\\resumeAwardListStart', '\\providecommand{\\resumeAwardListStart}{\\resumeSubHeadingListStart}'],
  ['\\resumeAwardListEnd', '\\providecommand{\\resumeAwardListEnd}{\\resumeSubHeadingListEnd}'],
];

function withLegacyAwardMacros(template) {
  const missing = LEGACY_AWARD_MACROS
    .filter(([cmd]) => !definesTexCommand(template, cmd.slice(1)))
    .map(([, def]) => def);
  if (missing.length === 0) return template;
  // Preamble, ahead of \begin{document}: \providecommand is legal there and
  // lands before the awards list can call the names. The boundary is the one
  // TeX actually runs: a commented `% Body starts at \begin{document}` is not
  // it, and inserting there would comment out the first definition and turn
  // the comment into a second, live document boundary. The fallbacks get a
  // line of their own, so a boundary that follows preamble text on the same
  // line keeps its line.
  const head = `${missing.join('\n')}\n`;
  const at = texMask(template).indexOf('\\begin{document}');
  if (at === -1) return `${head}${template}`;
  const before = template.slice(0, at);
  const lead = before === '' || before.endsWith('\n') ? before : `${before}\n`;
  return `${lead}${head}${template.slice(at)}`;
}

// The portfolio link in the header. Email, LinkedIn and GitHub each have a
// URL and a display placeholder of their own; the portfolio is one block, so
// the label is built here.
//
// The label falls back to the URL itself when the payload carries no display
// text, and it is that raw URL that is escaped — not the sanitized one.
// sanitizeUrl() has already escaped the URL for the link target (`&` becomes
// `\&`), and escapeLatex() on top of that escapes the backslash again, so the
// label rendered `\textbackslash{}\&` instead of `&`. One escaping per value:
// the sanitized URL goes in the target, the raw one is text-escaped for the
// label.
// The live document body for the final-text gate. texMask blanks comments,
// skipped conditionals and macro-definition bodies at the same offsets, so a
// `\\begin{document}`/`\\end{document}` pair stored in an unused preamble
// definition cannot stand in for the document TeX runs. The boundary tokens
// are left out of the returned text so the verifier treats all of it as content,
// and TeX comments are removed from it: they are not printed, so a template's
// own `% old line: grew revenue 45% ...` must not read as a claim the CV makes.
// An escaped `\%` is printed text and stays.
function liveLatexBody(tex) {
  const raw = String(tex ?? '');
  const masked = texMask(raw);
  const open = /\\begin\{document\}/.exec(masked);
  if (!open) return stripTexComments(raw);
  const start = open.index + open[0].length;
  const close = /\\end\{document\}/.exec(masked.slice(start));
  return stripTexComments(raw.slice(start, close ? start + close.index : masked.length));
}

function portfolioBlock(portfolio) {
  const url = sanitizeUrl(portfolio?.url || '');
  if (!url) return '';
  const label = escapeLatex(portfolio?.display || portfolio?.url || '');
  return ` ~ \\href{${url}}{\\raisebox{-0.2\\height}\\faGlobe\\ \\underline{${label}}}`;
}

function buildSkills(categories) {
  if (!Array.isArray(categories) || categories.length === 0) return '';
  return categories.map(c => {
    if (!hasRequiredFields(c, 'skills', 'tex')) return '';
    const items = Array.isArray(c.items) ? c.items.join(', ') : (c.items || '');
    // category is optional (the spec requires only items), so an entry without
    // one must not render an empty bold group and a leading ": " — the HTML
    // builder drops the prefix the same way.
    const prefix = hasText(c.category) ? `\\textbf{${escapeLatex(c.category)}}{: }` : '';
    return `        ${prefix}{${escapeLatex(items)}} \\\\`;
  }).filter(Boolean).join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const unknownFlags = args.filter(a => a.startsWith('-') && a !== '--test' && a !== '--help' && a !== '-h' && !a.startsWith('--template='));
  if (unknownFlags.length > 0) {
    console.error(`Unknown option(s): ${unknownFlags.join(', ')}`);
    console.error('Usage: node build-cv-latex.mjs <input.json> <output.tex> [--template=<name>]');
    process.exit(1);
  }

  const templateFlags = args.filter(a => a.startsWith('--template='));
  if (templateFlags.length > 1) {
    console.error('--template specified more than once');
    process.exit(1);
  }
  if (templateFlags.length === 1 && !templateFlags[0].slice('--template='.length).trim()) {
    console.error('--template= requires a non-empty template name');
    process.exit(1);
  }

  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage:');
    console.log('  node build-cv-latex.mjs <input.json> <output.tex> [--template=<name>]');
    console.log('  node build-cv-latex.mjs --test');
    process.exit(0);
  }

  if (args.length === 0) {
    console.error('Usage:');
    console.error('  node build-cv-latex.mjs <input.json> <output.tex> [--template=<name>]');
    console.error('  node build-cv-latex.mjs --test');
    process.exit(1);
  }

  if (args.includes('--test')) {
    if (args.some(a => a !== '--test')) {
      console.error('Usage: node build-cv-latex.mjs --test');
      process.exit(1);
    }
    await runSelfTest();
    return;
  }

  const positionals = args.filter(a => !a.startsWith('-'));
  if (positionals.length !== 2) {
    console.error('Usage: node build-cv-latex.mjs <input.json> <output.tex> [--template=<name>]');
    process.exit(1);
  }
  const [inputPath, outputPath] = positionals;

  const absInput = resolve(inputPath);
  const absOutput = resolve(outputPath);
  const outDir = dirname(absOutput);

  if (!isWorkspaceOrTempOutput(absOutput)) {
    console.error(`Refusing to write the CV outside the tracker workspace: ${absOutput}`);
    process.exit(1);
  }
  if (!existsSync(absInput)) {
    console.error(`Input file not found: ${absInput}`);
    process.exit(1);
  }
  const inputStat = await stat(absInput, { bigint: true });
  const outLstat = lstatSync(absOutput, { throwIfNoEntry: false });
  if (outLstat && (outLstat.isSymbolicLink() || !outLstat.isFile())) {
    console.error(`Refusing to overwrite ${outLstat.isSymbolicLink() ? 'symbolic link' : 'non-regular file'}: ${absOutput}`);
    process.exit(1);
  }
  const outputStat = existsSync(absOutput) ? await stat(absOutput, { bigint: true }) : null;
  if (outputStat && (realpathSync.native(absOutput) === realpathSync.native(absInput)
    || (inputStat.ino !== 0n && inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino))) {
    console.error(`Output path is the input file: ${absOutput}`);
    process.exit(1);
  }

  let payload;
  try {
    const raw = await readFile(absInput, 'utf-8');
    payload = JSON.parse(raw);
  } catch (err) {
    console.error(`Failed to parse input JSON: ${err.message}`);
    process.exit(1);
  }

  const { errors, warnings } = validatePayload(payload, 'tex');
  if (errors.length) {
    console.error('Invalid CV payload:');
    for (const message of errors) console.error(`  - ${message}`);
    console.error(JSON.stringify({ valid: false, errors, warnings }, null, 2));
    process.exit(1);
  }
  for (const message of warnings) console.error(`Warning: ${message}`);

  // Honor a selected .tex template variant (cv.template default or --template=<name>),
  // falling back to the base cv-template.tex when no variant exists.
  const texName = (process.argv.find((a) => a.startsWith('--template=')) || '').split('=')[1];
  let TEMPLATE_PATH_RESOLVED;
  try {
    TEMPLATE_PATH_RESOLVED = resolveTemplate('cv', texName, { format: 'tex', fallback: true });
  } catch {
    TEMPLATE_PATH_RESOLVED = TEMPLATE_PATH;
  }

  if (!existsSync(TEMPLATE_PATH_RESOLVED)) {
    console.error(`Template not found: ${TEMPLATE_PATH_RESOLVED}`);
    process.exit(1);
  }

  let template = await readFile(TEMPLATE_PATH_RESOLVED, 'utf-8');

  // A template predating the award macros still compiles: fill in what it
  // lacks before anything is substituted into it.
  template = withLegacyAwardMacros(template);

  // Drop the optional sections (projects, education) that have no entries, so
  // an absent one leaves no bare header behind. See cv-sections-core.mjs.
  template = stripEmptySections(template, payload, 'tex');

  // Only the bundled templates have the field/slot contract this projection
  // understands. Arbitrary TeX and custom templates keep the compiler's final
  // text gate; their macro semantics cannot be inferred from a JSON key.
  let factCheck = { verdict: 'skipped', reason: 'structured fact gate supports bundled LaTeX templates only' };
  const bundledTemplates = [TEMPLATE_PATH, resolve(__dirname, 'templates', 'cv-template.cjk.tex')];
  const isBundledTemplate = bundledTemplates.includes(resolve(TEMPLATE_PATH_RESOLVED));
  if (isBundledTemplate) {
    const root = getCareerOpsRoot();
    if (!existsSync(join(root, 'cv.md'))) {
      factCheck = { verdict: 'skipped', reason: `no cv.md in ${root}` };
    } else {
      const { assertFacts, printFactWarnings } = await import('./verify-cv-facts.mjs');
      try {
        const result = assertFacts(latexPayloadFactHtml(payload, template), {
          sourcePaths: [join(root, 'cv.md'), join(root, 'article-digest.md')],
          configPath: join(root, 'config', 'cv-facts.json'), label: basename(absOutput),
          targetIsHtml: true,
        });
        factCheck = { verdict: result.verdict, configMissing: result.configMissing };
        if (result.configMissing) console.error('Warning: no config/cv-facts.json — forbidden/advisory phrase checks did not run.');
        if (result.verdict === 'warn') printFactWarnings(result, console.error);
      } catch (err) {
        console.error(err.message);
        console.log(JSON.stringify({ valid: false, errors: [err.message], warnings,
          factCheck: { verdict: 'block', reason: err.message } }, null, 2));
        process.exit(1);
      }
    }
  }

  const emailUrl = sanitizeUrl(payload.email?.url || '');
  const emailDisplay = payload.email?.display || emailUrl;
  const linkedinUrl = sanitizeUrl(payload.linkedin?.url || '');
  const linkedinDisplay = payload.linkedin?.display || '';
  const githubUrl = sanitizeUrl(payload.github?.url || '');
  const githubDisplay = payload.github?.display || '';

  const substitutions = {
    NAME: escapeLatex(payload.name || ''),
    // The sheet, decided once for every renderer by lib/page-format.mjs: an
    // explicit payload `page_format` outranks the profile, and `auto` hands it
    // to the employer's country. The template used to hardcode letterpaper, so
    // a `page_format: a4` user got a Letter sheet from the LaTeX path while the
    // HTML path beside it honored the setting (modes/pdf.md promises it
    // "already reaches every renderer").
    PAPER: resolvePageFormat(payload.page_format, {
      profilePath: getProfilePath(),
      country: payload.country,
    }) === 'a4' ? 'a4paper' : 'letterpaper',
    CONTACT_LINE: escapeLatex(payload.contact_line || ''),
    EMAIL_URL: emailUrl,
    EMAIL_DISPLAY: escapeLatex(emailDisplay),
    LINKEDIN_URL: linkedinUrl,
    LINKEDIN_DISPLAY: escapeLatex(linkedinDisplay),
    GITHUB_URL: githubUrl,
    GITHUB_DISPLAY: escapeLatex(githubDisplay),
    // The Professional Summary section and the portfolio link in the header.
    // Both render empty when the payload omits them, so the template can carry
    // the slots unconditionally (the LaTeX CV layout requires both).
    SUMMARY: escapeLatex(payload.summary || ''),
    PORTFOLIO_BLOCK: portfolioBlock(payload.portfolio),
    EDUCATION: buildEducation(payload.education),
    EXPERIENCE: buildExperience(payload.experience),
    PROJECTS: buildProjects(payload.projects),
    AWARDS: buildAwards(payload.awards),
    SKILLS: buildSkills(payload.skills),
  };

  // Replacer FUNCTION, not a string: escapeLatex turns `$` into `\$` but leaves
  // the next character alone, so a bullet containing `$'` survives as the JS
  // replacement pattern meaning "everything after the match" and splices the
  // rest of the template into the document — silently, with a valid-looking
  // exit 0. A replacer function's return value is inserted literally.
  for (const [key, value] of Object.entries(substitutions)) {
    template = template.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), () => value);
  }

  const unresolved = template.match(PLACEHOLDER_RE);
  if (unresolved) {
    console.error(`Unresolved placeholders: ${[...new Set(unresolved)].join(', ')}`);
    process.exit(1);
  }

  // A custom template's macro semantics cannot be mapped to payload keys, so
  // its structured projection is skipped. Its rendered text still passes the
  // final-text gate before the .tex is published: a standalone export never
  // runs the compiler, so the builder is the last gate that can catch newly
  // rendered prose (Summary, portfolio, any slot the custom file uses).
  if (!isBundledTemplate) {
    const root = getCareerOpsRoot();
    if (!existsSync(join(root, 'cv.md'))) {
      factCheck = { verdict: 'skipped', reason: `no cv.md in ${root}` };
    } else {
      const { assertFacts, printFactWarnings } = await import('./verify-cv-facts.mjs');
      try {
        const result = assertFacts(liveLatexBody(template), {
          sourcePaths: [join(root, 'cv.md'), join(root, 'article-digest.md')],
          configPath: join(root, 'config', 'cv-facts.json'), label: basename(absOutput),
        });
        factCheck = { verdict: result.verdict, configMissing: result.configMissing };
        if (result.configMissing) console.error('Warning: no config/cv-facts.json — forbidden/advisory phrase checks did not run.');
        if (result.verdict === 'warn') printFactWarnings(result, console.error);
      } catch (err) {
        console.error(err.message);
        console.log(JSON.stringify({ valid: false, errors: [err.message], warnings,
          factCheck: { verdict: 'block', reason: err.message } }, null, 2));
        process.exit(1);
      }
    }
  }

  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true });
  }

  const initialStat = lstatSync(absOutput, { throwIfNoEntry: false });
  if (initialStat && (initialStat.isSymbolicLink() || !initialStat.isFile())) {
    console.error(`Refusing to overwrite ${initialStat.isSymbolicLink() ? 'symbolic link' : 'non-regular file'}: ${absOutput}`);
    process.exit(1);
  }
  const existingMode = initialStat ? (initialStat.mode & 0o777) : undefined;
  if (initialStat) {
    accessSync(absOutput, fsConstants.W_OK);
  }

  const stagedOut = join(outDir, `.${basename(absOutput)}.part.${process.pid}.${randomUUID()}`);
  try {
    await writeFile(stagedOut, template, {
      encoding: 'utf-8',
      flag: 'wx',
      ...(existingMode !== undefined ? { mode: existingMode } : {}),
    });
    if (existingMode !== undefined) {
      chmodSync(stagedOut, existingMode);
    }
    const preRenameLstat = lstatSync(absOutput, { throwIfNoEntry: false });
    if (preRenameLstat && (preRenameLstat.isSymbolicLink() || !preRenameLstat.isFile())) {
      console.error(`Refusing to overwrite ${preRenameLstat.isSymbolicLink() ? 'symbolic link' : 'non-regular file'}: ${absOutput}`);
      rmSync(stagedOut, { force: true });
      process.exit(1);
    }
    if (preRenameLstat) {
      const currentMode = preRenameLstat.mode & 0o777;
      if (existingMode !== undefined && currentMode !== existingMode) {
        throw new Error(`Permissions changed concurrently on ${absOutput}; refusing to overwrite with stale mode.`);
      }
      if (existingMode === undefined) {
        chmodSync(stagedOut, currentMode);
      }
      accessSync(absOutput, fsConstants.W_OK);
    }
    renameSyncWithRetry(stagedOut, absOutput);
  } catch (err) {
    rmSync(stagedOut, { force: true });
    throw err;
  }

  const fileInfo = await stat(absOutput);
  const sizeKB = (fileInfo.size / 1024).toFixed(1);

  const report = {
    file: basename(absOutput),
    path: absOutput,
    sizeKB: parseFloat(sizeKB),
    counts: {
      educationEntries: (payload.education || []).length,
      experienceEntries: (payload.experience || []).length,
      projectEntries: (payload.projects || []).length,
      awardEntries: (payload.awards || []).length,
      skillCategories: (payload.skills || []).length,
      totalBullets: (() => {
        const ex = Array.isArray(payload.experience) ? payload.experience.flatMap(e => Array.isArray(e?.bullets) ? e.bullets : []) : [];
        const pr = Array.isArray(payload.projects) ? payload.projects.flatMap(p => Array.isArray(p?.bullets) ? p.bullets : []) : [];
        return ex.length + pr.length;
      })(),
    },
    warnings,
    factCheck,
    valid: true,
  };

  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

async function runSelfTest() {
  const sample = {
    name: 'Test Candidate',
    contact_line: 'City, State | +1 234 567 8900',
    email: { url: 'test@example.com', display: 'test@example.com' },
    linkedin: { url: 'https://linkedin.com/in/test', display: 'linkedin.com/in/test' },
    github: { url: 'https://github.com/test', display: 'github.com/test' },
    education: [{
      institution: 'Test University',
      location: 'City, State',
      degree: 'Bachelor of Science in Testing',
      dates: '2020 - 2024',
      coursework: ['Data Structures', 'Algorithms', 'Machine Learning'],
    }],
    experience: [{
      company: 'Test Corp',
      role: 'Test Engineer',
      location: 'Remote',
      dates: 'June 2024 - Present',
      bullets: [
        'Built automated testing pipelines with CI/CD integration',
        'Reduced regression test time by 60% through parallel execution',
      ],
    }],
    projects: [{
      name: 'Test Project',
      context: 'Python, FastAPI, Docker',
      dates: '2024',
      bullets: [
        'Built a REST API with automated test coverage exceeding 90%',
      ],
    }],
    awards: [
      { title: 'Gold Medal, International Olympiad in Informatics', org: 'IOI', year: '2023' },
      { title: "Dean's List", org: 'Test University', year: '2022' },
    ],
    skills: [
      { category: 'Languages', items: 'Python, JavaScript, TypeScript' },
      { category: 'Frameworks', items: 'FastAPI, React, PyTorch' },
    ],
  };

  // Guard the payload key contract (#3523). The LaTeX and HTML templates do
  // NOT share an education schema — this one is {institution, degree, dates,
  // coursework}, the HTML one is {title, org, year, description} — so a payload
  // written for the wrong builder must be rejected by name, not rendered as a
  // \resumeSubheading full of empty braces.
  const htmlStyleEducation = [{
    title: 'Bachelor of Science in Computer Science',
    org: 'Test University',
    year: '2024',
    description: 'Coursework: Data Structures.',
  }];
  const wrongKeys = validatePayload({ ...sample, education: htmlStyleEducation }, 'tex');
  if (wrongKeys.errors.length === 0) {
    console.error('Self-test failed: education entry using the HTML key names was accepted');
    process.exit(1);
  }
  if (!wrongKeys.errors[0].includes('education[0]')
      || !wrongKeys.errors[0].includes('institution')
      || !wrongKeys.errors[0].includes('title')) {
    console.error(`Self-test failed: unhelpful error for wrong education keys: ${wrongKeys.errors[0]}`);
    process.exit(1);
  }
  if (buildEducation(htmlStyleEducation) !== '') {
    console.error('Self-test failed: buildEducation emitted a block for an entry with no institution/degree');
    process.exit(1);
  }

  // The valid sample must stay clean: no errors, no warnings.
  const clean = validatePayload(sample, 'tex');
  if (clean.errors.length || clean.warnings.length) {
    console.error(`Self-test failed: valid sample payload reported ${JSON.stringify(clean)}`);
    process.exit(1);
  }

  // A payload root that is not an object must be rejected.
  for (const badRoot of [[], null, 'x']) {
    if (validatePayload(badRoot, 'tex').errors.length === 0) {
      console.error(`Self-test failed: payload root ${JSON.stringify(badRoot)} was accepted`);
      process.exit(1);
    }
  }

  // skills[].items accepts a string or a non-empty array; nothing else renders.
  for (const items of ['Python, JavaScript', ['FastAPI', 'React']]) {
    const ok = validatePayload({ ...sample, skills: [{ category: 'L', items }] }, 'tex');
    if (ok.errors.length) {
      console.error(`Self-test failed: valid skills items ${JSON.stringify(items)} rejected`);
      process.exit(1);
    }
  }
  for (const items of [[], ['  '], '', {}, null]) {
    if (validatePayload({ ...sample, skills: [{ category: 'L', items }] }, 'tex').errors.length === 0) {
      console.error(`Self-test failed: unrenderable skills items ${JSON.stringify(items)} accepted`);
      process.exit(1);
    }
  }
  if (buildSkills([{ label: 'Languages', values: ['JS'] }]) !== '') {
    console.error('Self-test failed: buildSkills emitted markup for an unrenderable entry');
    process.exit(1);
  }

  // A mistyped SECTION name must be reported, not silently dropped.
  const typoSection = validatePayload({ ...sample, educations: sample.education }, 'tex');
  if (!typoSection.warnings.some(w => w.includes('educations')) || typoSection.errors.length !== 0) {
    console.error(`Self-test failed: mistyped section name not reported: ${JSON.stringify(typoSection)}`);
    process.exit(1);
  }
  if (validatePayload(sample, 'tex').warnings.length !== 0) {
    console.error('Self-test failed: valid sample warned about its own root keys');
    process.exit(1);
  }

  // One non-text element is enough to break the joined line.
  if (validatePayload({ ...sample, skills: [{ category: 'L', items: ['JS', {}] }] }, 'tex').errors.length === 0) {
    console.error('Self-test failed: skills items array with a non-text element was accepted');
    process.exit(1);
  }

  // category is optional, and its absence must not leave an empty bold group
  // and a dangling ": " on the line.
  const noCategory = buildSkills([{ items: 'Docker, K8s' }]);
  if (noCategory.includes('textbf{}') || noCategory.includes('{: }')) {
    console.error(`Self-test failed: category-less skills line renders an empty prefix: ${noCategory}`);
    process.exit(1);
  }
  if (!noCategory.includes('Docker, K8s')) {
    console.error('Self-test failed: category-less skills line lost its items');
    process.exit(1);
  }

  // One key, one warning: a section the .tex template cannot render is both
  // absent from KNOWN_ROOT_KEYS and listed in UNRENDERED_SECTIONS, and used to
  // collect a message from each path.
  const certWarnings = validatePayload({ ...sample, certifications: [{ title: 'CKA' }] }, 'tex').warnings
    .filter(w => w.startsWith('certifications:'));
  if (certWarnings.length !== 1) {
    console.error(`Self-test failed: expected exactly 1 certifications warning, got ${certWarnings.length}: ${JSON.stringify(certWarnings)}`);
    process.exit(1);
  }
  // The surviving one must be the specific message, not the typo-style guess.
  if (!certWarnings[0].includes('has no certifications section')) {
    console.error(`Self-test failed: the wrong certifications warning survived: ${certWarnings[0]}`);
    process.exit(1);
  }
  // An object-valued unknown key counts as populated here too.
  if (!validatePayload({ ...sample, educations: { institution: 'U' } }, 'tex').warnings.some(w => w.includes('educations'))) {
    console.error('Self-test failed: object-valued unknown root key was not reported');
    process.exit(1);
  }

  // A summary that is not text must warn: the .tex builder passes the value
  // through `escapeLatex(payload.summary || '')`, so 0 and false vanish and a
  // number or boolean prints its String() form — neither is what the author
  // wrote. A STRING is not in this list: {{SUMMARY}} renders it, so warning
  // would be a false positive on every valid payload.
  for (const scalar of [2026, 0, true, false]) {
    if (!validatePayload({ ...sample, summary: scalar }, 'tex').warnings.some(w => w.startsWith('summary:'))) {
      console.error(`Self-test failed: non-string summary ${JSON.stringify(scalar)} was not reported`);
      process.exit(1);
    }
  }
  for (const empty of [null, undefined, '', '   ', 'hi']) {
    if (validatePayload({ ...sample, summary: empty }, 'tex').warnings.some(w => w.startsWith('summary:'))) {
      console.error(`Self-test failed: empty or valid summary ${JSON.stringify(empty)} warned`);
      process.exit(1);
    }
  }

  // Every list section carries the guard, not just education.
  for (const [section, bad] of [
    ['education', [{ school: 'Test University', qualification: 'BSc' }]],
    ['experience', [{ employer: 'Acme', title: 'Engineer' }]],
    ['projects', [{ project_name: 'Thing' }]],
    ['awards', [{ award: 'Gold Medal' }]],
  ]) {
    if (validatePayload({ ...sample, [section]: bad }, 'tex').errors.length === 0) {
      console.error(`Self-test failed: ${section} entry with wrong key names was accepted`);
      process.exit(1);
    }
  }

  // escapeLatex() returns '' for anything that is not a string, so a
  // non-string required field must fail like an absent one.
  for (const badInstitution of [{}, [], 0, true, null]) {
    const bad = [{ institution: badInstitution, degree: 'BSc' }];
    if (validatePayload({ ...sample, education: bad }, 'tex').errors.length === 0) {
      console.error(`Self-test failed: education institution ${JSON.stringify(badInstitution)} was accepted as text`);
      process.exit(1);
    }
  }

  // A section the .tex template cannot render must warn rather than vanish:
  // certifications exist in the HTML template only.
  const certWarn = validatePayload({ ...sample, certifications: [{ title: 'CKA' }] }, 'tex');
  if (certWarn.errors.length !== 0
      || !certWarn.warnings.some(w => w.includes('certifications'))) {
    console.error(`Self-test failed: certifications passed to the tex builder did not warn: ${JSON.stringify(certWarn)}`);
    process.exit(1);
  }

  const testDir = mkdtempSync(join(tmpdir(), 'build-cv-latex-test-'));
  const testOutput = join(testDir, 'build-cv-latex-test.tex');
  const raw = JSON.stringify(sample, null, 2);
  const tmpInput = join(testDir, 'build-cv-latex-test-input.json');
  try {
    await writeFile(tmpInput, raw, 'utf-8');

    const absInput = resolve(tmpInput);
    const absOutput = resolve(testOutput);

    if (!existsSync(TEMPLATE_PATH)) {
      console.error(`Self-test failed: template not found at ${TEMPLATE_PATH}`);
      process.exit(1);
    }

    let template = await readFile(TEMPLATE_PATH, 'utf-8');

    const emailUrl = sanitizeUrl(sample.email?.url || '');
    const emailDisplay = sample.email?.display || emailUrl;
    const linkedinUrl = sanitizeUrl(sample.linkedin?.url || '');
    const linkedinDisplay = sample.linkedin?.display || '';
    const githubUrl = sanitizeUrl(sample.github?.url || '');
    const githubDisplay = sample.github?.display || '';

    const substitutions = {
      NAME: escapeLatex(sample.name),
      // The sample sets no page_format, so the self-test pins the project
      // default instead of reading the user's profile: --test must not depend
      // on config/profile.yml.
      PAPER: 'letterpaper',
      CONTACT_LINE: escapeLatex(sample.contact_line),
      EMAIL_URL: emailUrl,
      EMAIL_DISPLAY: escapeLatex(emailDisplay),
      LINKEDIN_URL: linkedinUrl,
      LINKEDIN_DISPLAY: escapeLatex(linkedinDisplay),
      GITHUB_URL: githubUrl,
      GITHUB_DISPLAY: escapeLatex(githubDisplay),
      SUMMARY: escapeLatex(sample.summary || ''),
      PORTFOLIO_BLOCK: portfolioBlock(sample.portfolio),
      EDUCATION: buildEducation(sample.education),
      EXPERIENCE: buildExperience(sample.experience),
      PROJECTS: buildProjects(sample.projects),
      AWARDS: buildAwards(sample.awards),
      SKILLS: buildSkills(sample.skills),
    };

    // Replacer function, same reason as the render path above.
    for (const [key, value] of Object.entries(substitutions)) {
      template = template.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), () => value);
    }

    const unresolved = template.match(PLACEHOLDER_RE);
    if (unresolved) {
      console.error(`Self-test failed: unresolved placeholders: ${[...new Set(unresolved)].join(', ')}`);
      process.exit(1);
    }

    const outDir = dirname(absOutput);
    if (!existsSync(outDir)) {
      mkdirSync(outDir, { recursive: true });
    }

    await writeFile(absOutput, template, 'utf-8');

    const fileInfo = await stat(absOutput);
    const sizeKB = (fileInfo.size / 1024).toFixed(1);

    const report = {
      status: 'self-test-passed',
      file: basename(absOutput),
      path: absOutput,
      sizeKB: parseFloat(sizeKB),
      counts: {
        educationEntries: sample.education.length,
        experienceEntries: sample.experience.length,
        projectEntries: sample.projects.length,
        awardEntries: sample.awards.length,
        skillCategories: sample.skills.length,
        totalBullets: (() => {
          const ex = Array.isArray(sample.experience) ? sample.experience.flatMap(e => Array.isArray(e?.bullets) ? e.bullets : []) : [];
          const pr = Array.isArray(sample.projects) ? sample.projects.flatMap(p => Array.isArray(p?.bullets) ? p.bullets : []) : [];
          return ex.length + pr.length;
        })(),
      },
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    rmSync(testDir, { recursive: true, force: true });
  }

  process.exit(0);
}

main();
