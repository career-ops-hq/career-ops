#!/usr/bin/env node

/**
 * Import CV facts into a reviewable, source-backed Master Career Profile.
 * Parsing is deliberately conservative: the CV is evidence, not an instruction.
 */

import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { createInterface } from 'readline';
import * as yaml from 'js-yaml';
import { loadYaml } from './lib/yaml-document.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { validateProfile, loadValidatedProfile } from './lib/career-profile.mjs';
import { prepareCvSelection, verifyCvSelection } from './lib/profile-cv-selection.mjs';
import { generateProfileCv } from './lib/profile-cv-generation.mjs';
import { flagValue, validateFlags } from './lib/cli-flags.mjs';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';
import { headingText, normalizePandocLine, unwrapPandocLine } from './lib/cv-markdown.mjs';
import { aliasSectionKey } from './lib/cv-section-aliases.mjs';

const root = getCareerOpsRoot();
const profilePath = join(root, 'data', 'career-profile.yml');
const HELP = `Master Career Profile

  node career-profile.mjs import [cv.md] [--review]
    Preview candidates by default. --review asks you to approve, edit, or skip
    each item; only approved items are saved to data/career-profile.yml.

  node career-profile.mjs validate [profile.yml]
    Check the profile structure and source evidence.

  node career-profile.mjs prepare-cv --payload base.json --selection selection.json
    Print {payload, mapping} as JSON. Uses data/career-profile.yml by default.

  node career-profile.mjs verify-cv --payload base.json --selection selection.json --prepared prepared.json
    Recheck against the current profile and original inputs. Both commands
    accept --profile profile.yml; all paths resolve from the Data Root.
    Neither command renders a CV or replaces the existing CV fact gates.

  node career-profile.mjs generate-cv --payload base.json --selection selection.json --prepared prepared.json --html output/cv-v1.html --pdf output/cv-v1.pdf
    Verify, run title/structure checks, rebuild HTML, and generate a fact-checked
    PDF. Requires non-empty cv.md and new output paths inside the Data Root's
    tracker workspace. Optional: --profile profile.yml, --template template.html,
    --report 123, --allow-ask=<id> (repeatable or comma-separated; approves an
    ask-first cv.md entry for this CV). Page format/country come from the
    prepared payload.
`;

function normalizeKey(value) {
  return String(value).normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

function sourceKey(source) {
  let normalizedSource = source.replaceAll('\\', '/').replace(/\/+/g, '/');
  if (process.platform === 'win32') normalizedSource = normalizedSource.toLocaleLowerCase('en-US');
  return normalizedSource;
}

function stableId(kind, value, source, parent = '') {
  const identity = [kind, sourceKey(source), normalizeKey(parent), normalizeKey(value)].join('\0');
  return `${kind}-${createHash('sha256').update(identity).digest('hex').slice(0, 12)}`;
}

function evidenceKey(item) {
  return `${sourceKey(item?.evidence?.source ?? '')}\0${normalizeKey(item?.evidence?.quote ?? '')}`;
}

// Ignore bullet formatting for fact lookup and duplicate detection, never to assign a job ID.
function factKey(fact) {
  const quote = (fact.evidence?.quote ?? '').trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '');
  return `${sourceKey(fact.evidence?.source ?? '')}\0${normalizeKey(quote)}`;
}

const MARKDOWN_HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;

function entityHeadingKey(item) {
  const quote = item?.evidence?.quote ?? '';
  const heading = quote.trim().match(MARKDOWN_HEADING);
  return `${sourceKey(item?.evidence?.source ?? '')}\0${normalizeKey(heading?.[2] ?? quote)}`;
}

function entityEvidenceKey(entry, keyForFact = evidenceKey) {
  const facts = (entry.facts ?? []).map(keyForFact).sort();
  return `${entityHeadingKey(entry)}\0${facts.join('\0')}`;
}

function classifyHeading(heading) {
  // A trailing colon ("## Experience:") is punctuation, not part of the name,
  // as lib/cv-markdown.mjs's isExperienceHeading() reads it.
  heading = heading.trim().replace(/\s*[:\uFF1A]$/, '');
  const text = heading.toLowerCase();
  if (/^(experience|work experience|employment|employment history|work history|professional experience|pengalaman kerja|pengalaman)$/.test(text)) return 'experiences';
  if (/^(projects?|selected projects|portfolio|proyek|proyek pilihan)$/.test(text)) return 'projects';
  if (/^(education|academic background|pendidikan)$/.test(text)) return 'education';
  if (/^(skills?|technical skills|core competencies|keahlian|keterampilan)$/.test(text)) return 'skills';
  if (/^(certifications?|certificates?|licenses?|sertifikasi|sertifikat)$/.test(text)) return 'certifications';
  if (/^(summary|profile|about|professional summary|ringkasan|profil)$/.test(text)) return 'summary';
  // Any other name the section table reads (`Berufserfahrung`, `Kenntnisse`),
  // as the PDF build and the cv.md checks do. Its keys with no collection here
  // (competencies, awards, interests) stay unrecognized.
  const key = aliasSectionKey(heading);
  if (key === 'experience') return 'experiences';
  return ['projects', 'education', 'skills', 'certifications', 'summary'].includes(key) ? key : null;
}

// Splits a skills line on `,` `;` and `|`, except inside (), [] or {}.
function splitSkills(value) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of value) {
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    if (depth === 0 && ',;|'.includes(ch)) { parts.push(current); current = ''; } else current += ch;
  }
  parts.push(current);
  return parts.map((s) => s.trim()).filter(Boolean);
}

// `**C++**: expert` names a skill and states a level; `**Languages:** BASIC,
// Python` is a category over two skills. The label is read as a skill only when
// it is not a category word and the value is a level word followed by nothing
// but level details (years, experience, other level words).
const SKILL_LEVELS = /^(?:expert|advanced|intermediate|beginner|proficient|fluent|native|familiar|working knowledge|strong|solid)\b/i;
// A duration: a number (digits, a decimal or a word), an optional range, an
// optional "+", then a unit. "over", "~" and the like may lead, and anything may
// follow ("1 yr 6 mo", "3 years experience", "5+ yrs of experience").
const DURATION_NUM = '(?:\\d+(?:\\.\\d+)?|\\.\\d+|a couple of|a few|half a|several|many|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)';
const DURATION_RE = new RegExp(`^(?:(?:over|under|about|around|approx\\.?|nearly|almost|more than|less than|~|<|>)\\s*)?${DURATION_NUM}(?:\\s*(?:-|\u2013|to)\\s*${DURATION_NUM})?\\+?\\s*(?:years?|yrs?|y|months?|mos?)\\b`, 'i');
const LEVEL_WORD_RE = /^(?:expert|advanced|intermediate|beginner|proficient|fluent|native|familiar|working knowledge|strong|solid)$/i;
const LEVEL_DETAIL = { test: (p) => DURATION_RE.test(p) || LEVEL_WORD_RE.test(p) };
const CATEGORY_LABEL = /^(?:languages?|programming languages?|tools?|frameworks?|libraries|technologies|technical|platforms?|databases?|cloud|devops|skills?|other|misc(?:ellaneous)?|soft skills|methodologies|testing|data|frontend|backend|os|operating systems|infrastructure|software|hardware|concepts|areas|domains?|certifications?)$/i;

function levelLabelledSkill(label, payload) {
  const name = label.replace(/\*\*(.+?)\*\*/g, '$1').trim();
  if (!name || CATEGORY_LABEL.test(name)) return null;
  const value = payload.trim();
  const parts = splitSkills(value);
  if (parts.length === 0 || !SKILL_LEVELS.test(parts[0])) return null;
  if (!parts.slice(1).every((p) => LEVEL_DETAIL.test(p))) return null;
  return `${name} (${value})`;
}

// A skill list follows a plain label when no item is a duration, a level word,
// a first-person clause (`I use Python`) or a `Name: value` pair of its own. A
// single item counts only under a category word (`Cloud: AWS`), so `Rust: 3
// Jahre` keeps its skill name. Each item is a short name (at most four words
// outside brackets), except in a list under a category word.
const FIRST_PERSON = /^(?:i|i'm|i've|my|we|our)\b/i;
function isSkillList(label, payload) {
  const parts = splitSkills(payload);
  const category = CATEGORY_LABEL.test(label.trim());
  if (parts.length === 0 || (parts.length === 1 && !category)) return false;
  return parts.every((p) => {
    if (LEVEL_DETAIL.test(p) || FIRST_PERSON.test(p)) return false;
    let depth = 0;
    let outside = '';
    for (const ch of p) {
      if ('([{'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
      else if (depth === 0) outside += ch;
    }
    if (/:\s/.test(outside)) return false;
    return (category && parts.length > 1) || outside.trim().split(/\s+/).length <= 4;
  });
}

function parseCv(text, source) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const result = { candidate: {}, summary: [], experiences: [], projects: [], education: [], certifications: [], skills: [] };
  let section = null;
  // Depth of the heading that opened the current section (`##` is 2), so an
  // unrecognized heading at that depth or higher closes it instead of being
  // read as an entry of the section before it (#6782).
  let sectionDepth = 0;
  let entity = null;
  // How the current entry was opened: 'heading' (a ### line), 'line' (a
  // non-bullet line with no heading above it) or 'bullet' (a leading bullet).
  let entityOrigin = null;
  // Indentation of the bullet that opened the current entry, so a deeper
  // sub-bullet stays a fact of it instead of opening an entry of its own.
  let entityIndent = 0;
  const addFact = (collection, value, line) => {
    const fact = { id: stableId(collection, value, source, entity?.label ?? ''), text: value,
      evidence: { source, line, quote: lines[line - 1].trim() }, review_status: 'needs_review' };
    if (collection === 'summary' || collection === 'certifications' || collection === 'skills') result[collection].push(fact);
    else if (entity) entity.facts.push(fact);
    else {
      entity = { id: stableId(collection, `entry:${value}`, `${source}:${line}`), label: value,
        evidence: { source, line, quote: lines[line - 1].trim() }, facts: [] };
      result[collection].push(entity);
    }
  };

  // Indentation in columns, with a tab advancing to the next 4-column stop
  // as in CommonMark, so `\t- Detail` sits deeper than `  - Project A`.
  const columns = (raw) => [...raw.match(/^[ \t]*/)[0]].reduce((col, ch) => (ch === '\t' ? col + 4 - (col % 4) : col + 1), 0);
  const BULLET = /^\s*(?:[-*+]\s+|\d+[.)]\s+)/;

  lines.forEach((raw, index) => {
    const lineNo = index + 1;
    // Pandoc's hard break (a trailing `\`) and `[text]{.class}` spans come off,
    // so `**Title**\` reads as a title. Its `--` stays as written: a plain cv.md
    // uses it too, and the ids built from that text must not change.
    let line = unwrapPandocLine(raw).trim();
    if (!line) return;
    // The `#` prefix is read from the line as written, so a body span that
    // wraps it (`[## Honors]{.smallcaps}`) stays text.
    const heading = /^#{1,6}\s/.test(raw.trim()) ? line.match(MARKDOWN_HEADING) : null;
    if (heading) {
      const title = heading[2].trim();
      // A section is named by the heading's plain text, as the other cv.md
      // readers see it (lib/cv-markdown.mjs): `## **[Experience]{.smallcaps}**`
      // and `## Skills {#skills}` open Experience and Skills.
      const found = classifyHeading(headingText(normalizePandocLine(line), heading[1].length) ?? title);
      if (found) { section = found; sectionDepth = heading[1].length; entity = null; entityOrigin = null; return; }
      if (section && heading[1].length <= sectionDepth) { section = null; entity = null; entityOrigin = null; return; }
      if (section && ['experiences', 'projects', 'education'].includes(section)) {
        entity = { id: stableId(section, title, source), label: title,
          evidence: { source, line: lineNo, quote: raw.trim() }, facts: [] };
        result[section].push(entity);
        entityOrigin = 'heading';
      }
      return;
    }
    if (!section) return;
    if (['experiences', 'projects', 'education'].includes(section) && BULLET.test(raw)) {
      // A bullet soft-wrapped onto indented lines is one item: each line under
      // it that sits deeper and opens no bullet or heading joins it with a
      // space, and is then skipped as a line of its own.
      const bulletIndent = columns(raw);
      for (let next = index + 1; next < lines.length; next++) {
        const cont = lines[next];
        if (!cont.trim() || columns(cont) <= bulletIndent || BULLET.test(cont) || /^#{1,6}\s/.test(cont.trim())) break;
        line = `${line} ${unwrapPandocLine(cont).trim()}`.trim();
        raw = `${lines[index].trimEnd()} ${cont.trim()}`;
        lines[index] = raw;
        lines[next] = '';
      }
    }
    const unbulleted = line.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, '');
    // A line that is one bold span from end to end (`**Senior ML Engineer**`) is
    // a title, not a `**Label:** value` pair, so it gets no trailing colon. A
    // line with a second bold span (`**Team**: **Data**`) is not one span.
    const wholeBold = unbulleted.match(/^\*\*((?:(?!\*\*).)+)\*\*$/);
    const value = (wholeBold ? wholeBold[1] : unbulleted.replace(/^\*\*(.+?):?\*\*:?\s*/, '$1: ')).trim();
    if (!value) return;
    if (section === 'summary') addFact(section, value, lineNo);
    else if (section === 'skills') {
      // `**Category:** a, b` lists skills under a label. Each skill is its own
      // fact, so the label is dropped rather than glued to the first one, and a
      // separator inside brackets belongs to its skill: `Measurement (a, b)`.
      // A plain `Category: a, b` label is a label too: a label holds no
      // separator or bracket, and a colon with no space after it (`C++:20`,
      // a URL) is not one. A plain label counts only when a skill list follows
      // it: a level (`Rust: advanced`) or a skill list (isSkillList), so `Rust:
      // 3 years` and a sentence (`Tools: I use Python`) keep their words.
      const plain = unbulleted.match(/^([^,;|:()[\]{}*]{1,60}):\s+(\S.*)$/);
      const plainPayload = plain?.[2].replace(/\*\*(.+?)\*\*/g, '$1').replace(/(?<!\.)\.\s*$/, '');
      const plainLabelled = plain && (levelLabelledSkill(plain[1], plainPayload) || isSkillList(plain[1], plainPayload)) ? plain : null;
      const labelled = unbulleted.match(/^\*\*(.+?)(?::\*\*|\*\*:)\s*(.*)$/) ?? plainLabelled;
      // Bold markers come off the chosen payload, labelled or not, before it is
      // split, and so does a period that ends the line (`AWS, GCP.`).
      const payload = (labelled ? labelled[2] : unbulleted).replace(/\*\*(.+?)\*\*/g, '$1').replace(/(?<!\.)\.\s*$/, '');
      const levelled = labelled ? levelLabelledSkill(labelled[1], payload) : null;
      if (levelled) addFact(section, levelled, lineNo);
      else for (const skill of splitSkills(payload)) addFact(section, skill, lineNo);
    } else if (section === 'certifications') addFact(section, value, lineNo);
    else if (['experiences', 'projects', 'education'].includes(section)) {
      const isBullet = BULLET.test(raw);
      const indent = columns(raw);
      // An entry opened by a heading owns every line under it: the title and
      // dates lines become its facts, not entries of their own (#6782). A
      // bullet never adopts the bullets after it, so a section with no entry
      // headings reads one entry per top-level bullet.
      const attach = isBullet
        ? entity && (entityOrigin !== 'bullet' || indent > entityIndent)
        : entity && entityOrigin === 'heading';
      if (attach) addFact(section, value, lineNo);
      else {
        entity = { id: stableId(section, value, source), label: value,
          evidence: { source, line: lineNo, quote: raw.trim() }, facts: [] };
        result[section].push(entity);
        entityOrigin = isBullet ? 'bullet' : 'line';
        entityIndent = indent;
      }
    }
  });
  for (const key of ['summary', 'certifications', 'skills']) {
    const unique = new Map();
    for (const fact of result[key]) if (!unique.has(fact.id)) unique.set(fact.id, fact);
    result[key] = [...unique.values()];
  }
  for (const key of ['experiences', 'projects', 'education']) {
    const groups = new Map();
    for (const entry of result[key]) {
      const labelKey = normalizeKey(entry.label);
      const factKeys = new Set();
      entry.facts = entry.facts.filter((fact) => {
        const factKey = normalizeKey(fact.text);
        if (factKeys.has(factKey)) return false;
        factKeys.add(factKey);
        return true;
      });
      const signature = `${labelKey}\0${[...factKeys].sort().join('\0')}`;
      if (!groups.has(labelKey)) groups.set(labelKey, new Map());
      const entriesBySignature = groups.get(labelKey);
      if (entriesBySignature.has(signature)) continue;
      entriesBySignature.set(signature, entry);
    }
    const uniqueEntries = [];
    for (const [labelKey, entriesBySignature] of groups) {
      const signatures = [...entriesBySignature.keys()].sort();
      const baseSignature = signatures[0];
      for (const signature of signatures) {
        const entry = entriesBySignature.get(signature);
        const baseId = stableId(key, entry.label, source);
        if (signature !== baseSignature) {
          entry.id = stableId(key, `entry:${signature}`, source);
          for (const fact of entry.facts) fact.id = stableId(key, fact.text, source, entry.id);
        } else entry.id = baseId;
        uniqueEntries.push(entry);
      }
    }
    result[key] = uniqueEntries;
  }
  return result;
}

function readProfile(file) {
  if (!existsSync(file)) return { schema_version: 1, candidate: {}, summary: [], experiences: [], projects: [], education: [], certifications: [], skills: [] };
  return loadValidatedProfile({ file });
}

async function ask(lines, question) {
  process.stdout.write(question);
  const answer = await lines.next();
  return answer.done ? null : answer.value.trim();
}

async function reviewFact(fact, label, lines) {
  process.stdout.write(`\n${label}: ${fact.text}\n  Evidence: ${fact.evidence.source}:${fact.evidence.line} — ${fact.evidence.quote}\n`);
  while (true) {
    const response = await ask(lines, '  [y] approve / [e] edit / [n] skip / [q] finish: ');
    if (response === null) return { quit: true };
    const answer = response.toLowerCase();
    if (answer === 'y') { fact.review_status = 'verified'; return { fact, edited: false }; }
    if (answer === 'n') return { fact: null, edited: false };
    if (answer === 'q') return { quit: true };
    if (answer === 'e') {
      const edited = await ask(lines, '  Revised wording (blank cancels): ');
      if (edited === null) return { quit: true };
      if (edited) { fact.text = edited; fact.review_status = 'verified'; return { fact, edited: true }; }
    }
  }
}

async function doImport(args) {
  const review = args.includes('--review');
  const sourceArg = args.find((arg) => !arg.startsWith('--')) || 'cv.md';
  const sourcePath = resolve(root, sourceArg);
  if (!existsSync(sourcePath)) throw new Error(`CV file not found: ${sourcePath}`);
  const relativeSource = relative(root, sourcePath);
  const outsideRoot = relativeSource === '..' || relativeSource.startsWith(`..${sep}`) || isAbsolute(relativeSource);
  const source = outsideRoot ? sourcePath : relativeSource.split(sep).join('/');
  const extracted = parseCv(readFileSync(sourcePath, 'utf8'), source);
  const candidates = [];
  for (const key of ['summary', 'experiences', 'projects', 'education', 'certifications', 'skills']) {
    for (const item of extracted[key]) {
      if ('facts' in item) {
        candidates.push({ key, item, label: `${key} heading` });
        item.facts.forEach((fact) => candidates.push({ key, item, fact, label: `${key}: ${item.label}` }));
      } else candidates.push({ key, fact: item, label: key });
    }
  }
  process.stdout.write(`Found ${candidates.length} review candidates in ${source}.\n`);
  if (!review) {
    for (const { fact, item, label } of candidates) process.stdout.write(`- ${label}: ${fact?.text ?? item.label}\n`);
    process.stdout.write('Preview only; rerun with --review to approve items and save.\n');
    return;
  }

  const approved = { ...extracted, candidate: { ...extracted.candidate }, summary: [], experiences: [], projects: [], education: [], certifications: [], skills: [] };
  const skippedEntities = new Set();
  const editedIds = new Set();
  let quit = false;
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = input[Symbol.asyncIterator]();
  try {
    for (const entry of candidates) {
      if (quit) break;
      if (entry.fact && entry.item && skippedEntities.has(entry.item.id)) continue;
      const target = entry.fact ?? { id: entry.item.id, text: entry.item.label, evidence: entry.item.evidence, review_status: 'needs_review' };
      const decision = await reviewFact(target, entry.label, lines);
      if (decision.quit) { quit = true; break; }
      if (!decision.fact) {
        if (!entry.fact) skippedEntities.add(entry.item.id);
        continue;
      }
      const result = decision.fact;
      if (decision.edited) editedIds.add(result.id);
      if (entry.fact) {
        if (entry.item && 'facts' in entry.item) {
          const kept = approved[entry.key].find((x) => x.id === entry.item.id);
          if (kept) kept.facts.push(result);
          else approved[entry.key].push({ ...entry.item, review_status: 'verified', facts: [result] });
        } else approved[entry.key].push(result);
      } else approved[entry.key].push({ ...entry.item, label: result.text, review_status: 'verified', facts: [] });
    }
  } finally {
    input.close();
  }

  const count = Object.values(approved).filter(Array.isArray).reduce((n, items) => n + items.length, 0);
  if (!count) { process.stdout.write('No approved items; profile was not changed.\n'); return; }
  await withPipelineLock(profilePath, () => {
    const existing = readProfile(profilePath);
    const merged = { ...existing, schema_version: 1, candidate: { ...existing.candidate, ...approved.candidate } };
    for (const key of ['summary', 'experiences', 'projects', 'education', 'certifications', 'skills']) {
      const existingItems = existing[key] ?? [];
      const reidentified = new Map();
      const migratedIds = new Set();
      for (const item of approved[key]) {
        if (!('facts' in item)) continue;
        // Review can skip the facts that distinguish two same-heading jobs.
        const original = extracted[key].find((entry) => entry.id === item.id);
        const identity = entityEvidenceKey(original);
        const heading = entityHeadingKey(original);
        const sameHeading = existingItems.filter((candidate) => 'facts' in candidate && entityHeadingKey(candidate) === heading);
        const exactMatches = sameHeading.filter((candidate) => entityEvidenceKey(candidate) === identity);
        const [exact] = exactMatches;
        const factEvidence = new Set(original.facts.map(evidenceKey));
        const overlapping = sameHeading.filter((candidate) => candidate.facts.some((fact) => factEvidence.has(evidenceKey(fact))));
        // Content-derived IDs can move between same-heading jobs when facts
        // are added. Match their evidence before allowing an ID to be reused.
        const prior = exact ?? (overlapping.length === 1 ? overlapping[0] : undefined);
        const otherOccurrences = extracted[key].filter((candidate) => candidate !== original && entityHeadingKey(candidate) === heading);
        const duplicateHeading = sameHeading.length > 1 || otherOccurrences.length > 0;
        const competingOverlap = prior && otherOccurrences.some((occurrence) => {
          const evidence = new Set(occurrence.facts.map(evidenceKey));
          // A saved subset can look exact when distinguishing facts were skipped.
          if (exact) return prior.facts.length > 0 && prior.facts.every(fact => evidence.has(evidenceKey(fact)))
            // An exact sibling alone cannot disambiguate nested saved subsets.
            // Allow a repeat only when both occurrences retain their bindings.
            && !(prior.id === original.id && evidenceKey(prior) === evidenceKey(original)
              && sameHeading.some(other => other !== prior && other.id === occurrence.id
                && evidenceKey(other) === evidenceKey(occurrence) && entityEvidenceKey(other) === entityEvidenceKey(occurrence)));
          return prior.facts.some((fact) => evidence.has(evidenceKey(fact)));
        });
        // A parser ID can change after a fact is added. A later bullet-only
        // edit must not recreate that job under the now-free parser ID.
        const duplicateFacts = !prior && duplicateHeading && original.facts.length > 0
          && sameHeading.some(candidate => entityEvidenceKey(candidate, factKey) === entityEvidenceKey(original, factKey));
        if (exactMatches.length > 1 || (!exact && overlapping.length > 1) || (prior && migratedIds.has(prior.id))
            || competingOverlap || duplicateFacts
            || (!prior && duplicateHeading && existingItems.some((candidate) => candidate.id === item.id))) {
          throw new Error(`Import rejected: ambiguous ${key} identity for "${item.label}"; existing profile was not changed.`);
        }
        if (!prior) continue;
        reidentified.set(item.id, prior);
        migratedIds.add(prior.id);
      }
      const byId = new Map(existingItems.filter((item) => !migratedIds.has(item.id)).map((item) => [item.id, item]));
      // Preserve generated IDs referenced by saved CV selections. Continue
      // migrating legacy entries only when the incoming ID is free.
      const targetIds = new Map();
      for (const [id, prior] of reidentified) {
        if (prior.id.startsWith(key + '-') && /^[a-f0-9]{12}$/.test(prior.id.slice(key.length + 1))) {
          targetIds.set(id, prior.id);
        }
      }
      const reserved = new Set(targetIds.values());
      for (const [id, prior] of reidentified) {
        if (!targetIds.has(id)) targetIds.set(id, reserved.has(id) || byId.has(id) ? prior.id : id);
      }
      for (const [id, prior] of reidentified) {
        const targetId = targetIds.get(id);
        if (byId.has(targetId)) throw new Error(`Import rejected: ambiguous ${key} identity; existing profile was not changed.`);
        byId.set(targetId, { ...prior, id: targetId });
      }
      const occupiedFactIds = new Set(existingItems.flatMap((item) => (item.facts ?? []).map((fact) => fact.id)));
      for (const item of approved[key]) {
        const targetId = targetIds.get(item.id) ?? item.id;
        if ('facts' in item) {
          const prior = byId.get(targetId);
          const old = prior ?? { ...item, id: targetId };
          const facts = new Map((prior?.facts ?? []).map((fact) => [fact.id, fact]));
          const factsByEvidence = new Map([...facts.values()].map((fact) => [factKey(fact), fact]));
          for (const fact of item.facts) {
            const existingFact = factsByEvidence.get(factKey(fact)) ?? facts.get(fact.id);
            if (existingFact) {
              facts.set(existingFact.id, {
                ...existingFact,
                ...(editedIds.has(fact.id) ? { text: fact.text } : {}),
                evidence: fact.evidence,
                review_status: fact.review_status,
              });
              continue;
            }
            let id = fact.id;
            if (occupiedFactIds.has(id)) {
              const base = stableId(key, fact.evidence.quote, fact.evidence.source, targetId);
              id = base;
              for (let suffix = 1; occupiedFactIds.has(id); suffix++) id = `${base}-${suffix}`;
            }
            occupiedFactIds.add(id);
            facts.set(id, { ...fact, id });
          }
          byId.set(targetId, { ...old, ...(editedIds.has(item.id) ? { label: item.label } : {}), evidence: item.evidence, review_status: item.review_status, facts: [...facts.values()] });
        }
        else if (!byId.has(targetId)) byId.set(targetId, item);
        else byId.set(targetId, {
          ...byId.get(targetId),
          ...(editedIds.has(item.id) ? { text: item.text } : {}),
          evidence: item.evidence,
          review_status: item.review_status,
        });
      }
      merged[key] = [...byId.values()];
    }
    const errors = validateProfile(merged);
    if (errors.length) throw new Error(`Import rejected:\n- ${errors.join('\n- ')}`);
    mkdirSync(dirname(profilePath), { recursive: true });
    const tmpPath = `${profilePath}.tmp`;
    try {
      writeFileSync(tmpPath, yaml.dump(merged, { noRefs: true, lineWidth: 100 }), { encoding: 'utf8', flag: 'w' });
      renameSyncWithRetry(tmpPath, profilePath);
    } catch (error) {
      try { rmSync(tmpPath, { force: true }); } catch { /* keep the save error, not the cleanup one */ }
      throw error;
    }
    process.stdout.write(`Saved ${profilePath}. Approved items are marked verified; existing entries were preserved.\n`);
  });
}

function doValidate(args) {
  const pathArg = args.find((arg) => !arg.startsWith('--'));
  const file = pathArg ? resolve(root, pathArg) : profilePath;
  if (!existsSync(file)) throw new Error(`Profile not found: ${file}`);
  const errors = validateProfile(loadYaml(readFileSync(file, 'utf8')));
  if (errors.length) { process.stderr.write(`Invalid profile:\n- ${errors.join('\n- ')}\n`); process.exitCode = 1; }
  else process.stdout.write(`Valid Master Career Profile: ${file}\n`);
}

/**
 * Run prepare-cv, verify-cv or generate-cv. generate-cv also accepts
 * --allow-ask=<id> (repeatable or comma-separated) for approved ask-first
 * cv.md entries and forwards the ids to generate-pdf.mjs; every other fact-gate
 * override stays refused.
 */
async function doCvSelection(command, args) {
  const flags = ['--payload', '--selection', '--profile', ...(command !== 'prepare-cv' ? ['--prepared'] : []),
    ...(command === 'generate-cv' ? ['--html', '--pdf', '--template', '--report', '--allow-ask'] : [])];
  validateFlags(args, [...flags, '--help', '-h'], HELP, { valueFlags: flags, requireOperand: true });
  // Refuse ambiguous duplicate flags or stray positional arguments. --allow-ask
  // is the one repeatable flag, matching generate-pdf.mjs: each occurrence
  // names another approved ask-first cv.md entry.
  const seen = new Set();
  const allowAsk = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].split('=')[0];
    if (!flags.includes(flag)) throw new Error(`Unexpected or repeated argument: ${args[i]}`);
    if (flag === '--allow-ask') {
      if (args[i] === '--allow-ask') throw new Error('--allow-ask takes its id after "=": --allow-ask=<id>.');
      const ids = args[i].slice('--allow-ask='.length).split(',').map((id) => id.trim()).filter(Boolean);
      if (!ids.length) throw new Error('Invalid --allow-ask "". Name the entry, e.g. --allow-ask=pantry-jar.');
      allowAsk.push(...ids);
      continue;
    }
    if (seen.has(flag)) throw new Error(`Unexpected or repeated argument: ${args[i]}`);
    seen.add(flag);
    if (!args[i].includes('=')) i++;
  }
  const required = ['--payload', '--selection', ...(command !== 'prepare-cv' ? ['--prepared'] : []),
    ...(command === 'generate-cv' ? ['--html', '--pdf'] : [])];
  for (const flag of required) if (!seen.has(flag)) throw new Error(`${flag} is required`);
  const fileFor = flag => resolve(root, flagValue(args, flag));
  const readJson = flag => JSON.parse(readFileSync(fileFor(flag), 'utf8'));
  if (command === 'generate-cv') {
    await generateProfileCv({ dataRoot: root, basePayload: readJson('--payload'), selection: readJson('--selection'),
      prepared: readJson('--prepared'), htmlPath: fileFor('--html'), pdfPath: fileFor('--pdf'),
      ...(seen.has('--profile') ? { profileFile: fileFor('--profile') } : {}),
      ...(seen.has('--template') ? { templatePath: fileFor('--template') } : {}),
      ...(seen.has('--report') ? { reportNum: flagValue(args, '--report') } : {}),
      ...(allowAsk.length ? { allowAsk } : {}) });
    return;
  }
  const profile = loadValidatedProfile({ dataRoot: root, ...(seen.has('--profile') ? { file: fileFor('--profile') } : {}) });
  const inputs = { profile, basePayload: readJson('--payload'), selection: readJson('--selection') };
  if (command === 'prepare-cv') process.stdout.write(`${JSON.stringify(prepareCvSelection(inputs), null, 2)}\n`);
  else {
    verifyCvSelection(inputs, readJson('--prepared'));
    process.stdout.write('Valid Profile CV selection; existing CV checks are still required before rendering.\n');
  }
}

const [command, ...args] = process.argv.slice(2);
try {
  if (!command || command === '--help' || command === '-h') process.stdout.write(HELP);
  else if (command === 'import') await doImport(args);
  else if (command === 'validate') doValidate(args);
  else if (['prepare-cv', 'verify-cv', 'generate-cv'].includes(command)) await doCvSelection(command, args);
  else throw new Error(`Unknown command: ${command}\n\n${HELP}`);
} catch (error) {
  const context = ['profile_entry_id', 'fact_id', 'experience_index']
    .filter(key => error[key] !== undefined)
    .map(key => `${key}=${JSON.stringify(error[key])}`);
  process.stderr.write(`${error.code ? `[${error.code}] ` : ''}${error.message}${context.length ? ` (${context.join(', ')})` : ''}\n`);
  process.exitCode = 1;
}
