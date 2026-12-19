#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { validateCvExperienceOrder } from './cv-experience-order.mjs';
import { isWorkspaceOutputPath, pageBudgetFor, runFactGate, sectionKey, validateLockedSections } from './generate-pdf.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { normalizePageFormat, resolvePageFormat } from './lib/page-format.mjs';
import { getCareerOpsRoot, getProfilePath, hasProfileOverride } from './path-resolver.mjs';
import { readCvPageBudget, readCvSectionOrder, readLockedSections } from './theme-style.mjs';
import { resolveWorkspaceRootFor, writeFileAtomic } from './tracker-utils.mjs';

const THEMES = ['classic', 'ember', 'engineeringclassic', 'engineeringresumes', 'harvard', 'ink', 'moderncv', 'opal', 'sb2nov'];
const codePath = (file) => fileURLToPath(new URL(file, import.meta.url));

// RenderCV intentionally accepts Markdown, Typst expressions and math in content.
// Encode punctuation at the data boundary so it is printed as literal CV text.
// The only Typst expressions we pass are fixed text calls with hex arguments.
function literal(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  return String(value).trim().replace(/[\s]+/gu, ' ')
    .replace(/[#*_$<>\x60\x5b\x5d\x5c&!@+=|~]/gu, char => (
      `#text("\\u{${char.codePointAt(0).toString(16)}}")`
    )) || undefined;
}

function list(items) {
  return (Array.isArray(items) ? items : []).map(literal).filter(Boolean);
}

function contactLink(value, icon) {
  if (!value?.url) return undefined;
  const raw = value.url.trim();
  if (/^[a-z][a-z\d+.-]*:/i.test(raw) && !/^https?:\/\//i.test(raw)) {
    throw new Error('CV contact links must use HTTP(S).');
  }
  const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new Error('CV contact links must be public-format HTTP(S) URLs without credentials.');
  }
  // RenderCV interpolates a custom connection URL in a Typst string.
  const safeUrl = url.href.replace(/["\\]/g, encodeURIComponent);
  return { fontawesome_icon: icon, placeholder: literal(value.display || url.host), url: safeUrl };
}

export function toRenderCv(payload, { format, theme, locale, sectionOrder = [] }) {
  const candidate = payload.candidate || {};
  if (!literal(candidate.name)) throw new Error('candidate.name is required for RenderCV.');
  if (candidate.photo) throw new Error('RenderCV export currently supports CVs without a photo.');

  const names = {
    summary: 'Professional Summary', competencies: 'Core Competencies', experience: 'Work Experience',
    projects: 'Projects', education: 'Education', certifications: 'Certifications',
    awards: 'Awards & Honors', interests: 'Interests', skills: 'Skills', consent: 'Consent',
  };
  const named = (items) => (items || []).map(item => ({
    name: literal(item.title), summary: literal(item.org), date: literal(item.year),
  }));
  const content = {
    summary: list([payload.summary]),
    competencies: [list(payload.competencies).join(', ')].filter(Boolean),
    experience: (payload.experience || []).map(entry => ({
      company: literal(entry.company), position: literal(entry.role), location: literal(entry.location),
      date: literal(entry.dates || entry.period), summary: literal(entry.context), highlights: list(entry.bullets),
    })),
    projects: (payload.projects || []).map(entry => ({
      name: literal(entry.name), summary: literal(entry.description), location: literal(entry.badge),
      highlights: list([...(entry.description ? [] : entry.bullets || []), entry.tech, entry.url]),
    })),
    education: (payload.education || []).map(entry => ({
      name: literal(entry.title), location: literal(entry.location), date: literal(entry.year),
      summary: list([entry.org, entry.description]).join(' — ') || undefined,
    })),
    certifications: named(payload.certifications),
    awards: named(payload.awards),
    interests: [list(payload.interests).join(', ')].filter(Boolean),
    skills: (payload.skills || []).map(entry => {
      const details = list(Array.isArray(entry.items) ? entry.items : [entry.items]).join(', ');
      return entry.category ? { label: literal(entry.category), details } : details;
    }),
    consent: list([payload.consent]),
  };
  const sections = Object.create(null);
  const visible = Object.keys(content).filter(key => content[key].length);
  const selected = [...new Set(sectionOrder.map(sectionKey))].filter(key => visible.includes(key));
  const selectedKeys = new Set(selected);
  let selectionIndex = 0;
  const ordered = visible.map(key => selectedKeys.has(key) ? selected[selectionIndex++] : key);
  for (const key of ordered) {
    const label = literal(payload.sections?.[key] || names[key]);
    if (Object.hasOwn(sections, label)) throw new Error(`Duplicate RenderCV section title: ${key}`);
    // RenderCV sections require entries of the same type.
    sections[label] = key === 'skills'
      ? content[key].map(entry => typeof entry === 'string' ? { label: 'Skills', details: entry } : entry)
      : content[key];
  }

  const links = [
    literal(candidate.email) && { fontawesome_icon: 'envelope', placeholder: literal(candidate.email), url: null },
    contactLink(candidate.linkedin, 'linkedin'),
    contactLink(candidate.github, 'github'),
    contactLink(candidate.portfolio, 'link'),
  ].filter(Boolean);
  // A phone in the user's local format is still useful. Render it as provided
  // instead of inventing a country code merely to satisfy the E.164 validator.
  if (literal(candidate.phone)) links.unshift({ fontawesome_icon: 'phone', placeholder: literal(candidate.phone), url: null });

  return {
    cv: { name: literal(candidate.name), headline: literal(candidate.title),
      location: literal(candidate.location),
      custom_connections: links, sections },
    design: { theme, page: { size: format === 'letter' ? 'us-letter' : 'a4', show_top_note: false } },
    locale: { language: locale },
  };
}

function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'], timeout: 60_000, ...options });
}

async function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node generate-rendercv.mjs <cv.json> <output.pdf> [--theme=engineeringresumes] [--locale=english] [--format=a4|letter] [--allow-ask=<id>]');
    console.log(`Themes: ${THEMES.join(', ')}`);
    return;
  }
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { theme: { type: 'string', default: 'engineeringresumes' }, locale: { type: 'string' },
      format: { type: 'string' }, 'allow-ask': { type: 'string', multiple: true } },
  });
  if (positionals.length !== 2) throw new Error('Provide a CV JSON payload and PDF output path. See --help.');
  if (!THEMES.includes(values.theme)) throw new Error(`Unknown RenderCV theme. Use: ${THEMES.join(', ')}`);

  const dataRoot = getCareerOpsRoot();
  const workspace = resolveWorkspaceRootFor(dataRoot);
  const profilePath = hasProfileOverride() ? getProfilePath() : join(workspace, 'config', 'profile.yml');
  const [input, output] = positionals.map(path => resolve(path));
  if (!input.toLowerCase().endsWith('.json')) throw new Error('RenderCV input must be a .json CV payload.');
  if (!output.toLowerCase().endsWith('.pdf') || !isWorkspaceOutputPath(output, workspace)) {
    throw new Error('RenderCV output must be a .pdf file inside the tracker workspace.');
  }
  const source = join(workspace, 'cv.md');
  if (!existsSync(source)) throw new Error('cv.md is required for the Career Ops fact check.');
  const payload = JSON.parse(readFileSync(input, 'utf8'));
  const requestedFormat = values.format ?? payload?.page_format;
  if (requestedFormat && requestedFormat !== 'auto' && !normalizePageFormat(requestedFormat)) {
    throw new Error('Invalid page format. Use a4 or letter.');
  }
  const format = resolvePageFormat(requestedFormat, {
    profilePath, country: payload?.country,
  });
  const locale = values.locale ?? (/^vi(?:-|$)/i.test(payload?.lang) ? 'vietnamese' : 'english');
  const sectionOrder = readCvSectionOrder(profilePath);
  const budget = pageBudgetFor('cv', { maxPages: 2 }, readCvPageBudget(profilePath));
  const model = toRenderCv(payload, { theme: values.theme, format, locale, sectionOrder });
  const scratch = mkdtempSync(join(tmpdir(), 'career-ops-rendercv-'));
  try {
    // Both the checked HTML and RenderCV are built from the same private copy.
    const jsonPath = join(scratch, 'cv.json');
    const htmlPath = join(scratch, 'cv.html');
    writeFileSync(jsonPath, JSON.stringify(payload), { mode: 0o600 });
    run(process.execPath, [codePath('build-cv-html.mjs'), jsonPath, htmlPath]);
    const html = readFileSync(htmlPath, 'utf8');
    const cvMarkdown = readFileSync(source, 'utf8');
    validateCvExperienceOrder(html);
    validateLockedSections(html, cvMarkdown, readLockedSections(profilePath, sectionKey));
    await runFactGate(html, 'RenderCV payload', html, { allowAsk: values['allow-ask'] || [] });

    const modelPath = join(scratch, 'rendercv.json');
    const pdfPath = join(scratch, 'cv.pdf');
    writeFileSync(modelPath, JSON.stringify(model), { mode: 0o600 });
    const python = process.env.CAREER_OPS_RENDERCV_PYTHON || 'python3';
    try {
      run(python, [codePath('scripts/rendercv-export.py'), modelPath, pdfPath]);
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Python unavailable. Set CAREER_OPS_RENDERCV_PYTHON to the interpreter with RenderCV installed.');
      throw error;
    }
    const pdf = readFileSync(pdfPath);
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data: new Uint8Array(pdf), isEvalSupported: false, verbosity: 0 });
    let pages;
    try {
      pages = (await task.promise).numPages;
    } finally {
      await task.destroy();
    }
    if (pages > budget.maxPages) throw new Error(`RenderCV produced ${pages} pages (budget: ${budget.maxPages}). Trim the payload and export again.`);
    mkdirSync(dirname(output), { recursive: true });
    writeFileAtomic(output, pdf, { mode: 0o600 });
    console.log(`PDF generated: ${output} (${pages} page${pages === 1 ? '' : 's'}, ${values.theme}, ${format.toUpperCase()})`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(`RenderCV export failed: ${error.message}`);
    process.exitCode = 1;
  });
}
