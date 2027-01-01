#!/usr/bin/env node
/**
 * ATS Form Plain-Text Exporter (#2887)
 * Formats profile and experience data for seamless copy-pasting into ATS forms.
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadYaml } from '../lib/yaml-document.mjs';
import {
  headingTextWithoutLinks,
  isExperienceHeading,
  parseCompanyHeading,
  unescapeMarkdownPunctuation,
  unwrapPandocLine,
} from '../lib/cv-markdown.mjs';
import { aliasSectionKey } from '../lib/cv-section-aliases.mjs';
import { isMainModule } from '../lib/is-main-module.mjs';
import { getCareerOpsRoot, getProfilePath, hasProfileOverride } from '../path-resolver.mjs';
import { validateFlags } from '../lib/cli-flags.mjs';

/**
 * Sanitizes plain text for ATS forms (converting bullets, dashes, quotes, and stripping emojis/non-breaking spaces).
 */
export function sanitizeAtsText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[\u2022\u2023\u25B6\u25C6\u25CA\u25E6\u25AA\u25AB]/g, '-')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u00A0/g, ' ')
    // Only remove a joiner inside an emoji sequence; scripts such as Malayalam
    // use U+200D to form letters (\u0D28\u0D4D\u200D).
    // Extended_Pictographic also covers ordinary text symbols such as ©, ®, ™
    // and ↔; keep those when bare and remove them only in emoji presentation.
    .replace(/(?:[\p{Extended_Pictographic}\p{Regional_Indicator}\u2600-\u26FF\u2700-\u27BF][\uFE0F]?[\u{1F3FB}-\u{1F3FF}\u{20E3}]?(?:\u{200D}[\p{Extended_Pictographic}\p{Regional_Indicator}\u2600-\u26FF\u2700-\u27BF][\uFE0F]?[\u{1F3FB}-\u{1F3FF}\u{20E3}]?)*|[\u{FE0F}\u{20E3}\u{1F3FB}-\u{1F3FF}])/gu, (match) => (/^[\u00A9\u00AE\u203C\u2049\u2122\u2139\u2194-\u2199\u21A9\u21AA]$/u.test(match) ? match : ''))
    .trim();
}

// A bullet read from profile.yml can already carry its own bullet glyph
// ("• Led ...", "– Cut ..."). sanitizeAtsText turns that glyph into "-", so
// adding the list marker again would write "- - Led ...". Remove a raw leading
// bullet glyph before sanitizing, otherwise strip a leading "- " afterwards.
function atsBullet(value) {
  const unmarked = value.replace(/^\s*[\u2022\u2023\u25B6\u25C6\u25CA\u25E6\u25AA\u25AB][\uFE0E\uFE0F]?\s*/, '');
  const sanitized = sanitizeAtsText(unmarked);
  // Skip the hyphen strip when a glyph was removed so a content dash survives
  // ("• - 5% churn" -> "- - 5% churn").
  return unmarked === value ? sanitized.replace(/^-\s+/, '') : sanitized;
}

// A job date line. Year-first ("2020-2024"), a month and a year
// ("Jan 2020 - Present"), or a numeric month ("09/2021 - Present").
const YEAR_FIRST_DATE = String.raw`\d{4}(?:[-/]\d{1,2}(?:[-/]\d{1,2})?)?\b`;
const CV_DATE_POINT = String.raw`(?:${YEAR_FIRST_DATE}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{4}|\d{1,2}\/\d{4}\b)`;
const CV_DATE_LINE = new RegExp(`^${CV_DATE_POINT}`, 'i');
// A bold line can also be a job title, e.g. "2024 Graduate Engineer".
const CV_DATE_ONLY = new RegExp(`^${CV_DATE_POINT}(?:\\s*(?:[-–—]+|to)\\s*(?:${CV_DATE_POINT}|present|current|now))?$`, 'i');
const ROLE_SUBHEADING = /^(?:highlights|achievements|responsibilities):?$/i;

// Strip the field's outer emphasis without changing identifiers such as __dirname.
function boldValue(line) {
  return line.match(/^(\*\*|__)(.+?)\1$/)?.[2].trim();
}

function isEmploymentPeriod(rawLine) {
  const line = unwrapPandocLine(rawLine).trimEnd();
  return CV_DATE_ONLY.test(boldValue(line) ?? line);
}

// The separator after the marker is whitespace, and a CV written in a word
// processor carries U+00A0 there: a marker followed by a non-breaking space is
// one item, not prose. It counts as one column below, like a space, so a
// wrapped continuation still lines up under the item's text.
const BULLET_LINE = /^([ \t]*)[-*+•]([ \t\u00a0]+)(\S.*)$/;

function indentation(text) {
  let column = 0;
  for (const char of text) column += char === '\t' ? 4 - (column % 4) : 1;
  return column;
}

// A line indented to the bullet's text column continues that bullet. Keep
// blank lines as boundaries so later prose, job titles and dates stay separate.
function joinWrappedBullets(body) {
  const lines = [];
  let textColumn = null;
  for (const line of body.split(/\r?\n/)) {
    const item = line.match(BULLET_LINE);
    if (item) {
      textColumn = indentation(`${item[1]}-${item[2]}`);
    } else if (textColumn !== null && line.trim() && indentation(line.match(/^[ \t]*/)[0]) >= textColumn) {
      lines[lines.length - 1] += ` ${line.trim()}`;
      continue;
    } else {
      textColumn = null;
    }
    lines.push(line.trim());
  }
  return lines;
}

function bulletItems(body) {
  return joinWrappedBullets(body)
    .map(line => line.match(BULLET_LINE)?.[3])
    .filter(Boolean);
}

function firstList(primary, fallback) {
  if (Array.isArray(primary) && primary.length > 0) return primary;
  if (Array.isArray(fallback) && fallback.length > 0) return fallback;
  return [];
}

function exportSectionKey(title) {
  // A trailing colon ("## Kenntnisse:", "## 技能：", "## **Profil:**") is
  // punctuation, not part of the name the alias table matches whole.
  const plain = (headingTextWithoutLinks(`## ${unwrapPandocLine(title)}`, 2) ?? title)
    .trim()
    .replace(/[:\uFF1A](?=[*_`~]*$)/, '')
    .trim();
  const alias = aliasSectionKey(plain);
  if (alias) return alias === 'competencies' ? 'skills' : alias;
  if (isExperienceHeading(plain)) return 'experience';

  // Keep the exporter's existing English headings not listed in the shared table,
  // including the shipped example's Recent engineering and Skills & Competencies.
  const lower = plain.toLowerCase();
  if (lower.includes('summary')) return 'summary';
  if (lower.includes('experience') || lower.includes('work history') || lower.includes('recent engineering')) return 'experience';
  if (lower.includes('education')) return 'education';
  if (lower.includes('skills')) return 'skills';
  if (lower.includes('certification')) return 'certifications';
  if (lower.includes('project')) return 'projects';
  return null;
}

/**
 * Parses markdown CV (e.g. cv.md) into structured sections (experience, education, skills, contact).
 */
export function parseCvMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) {
    return {};
  }

  const result = {
    name: '',
    email: '',
    phone: '',
    location: '',
    linkedin: '',
    summary: '',
    experience: [],
    education: [],
    skills: [],
    certifications: [],
    projects: [],
  };

  // 1. Parse top-level Header for Name
  const h1Match = markdown.match(/^#\s+(?:(?:CV|Resume)\s*(?:--|—|–|-|:)\s*)?(.+)$/im);
  if (h1Match) {
    result.name = h1Match[1].trim();
  }

  // 2. Parse contact info lines
  for (const [, label, value] of markdown.matchAll(/^\*\*([A-Za-z]+):\*\*(.+)$/gm)) {
    const key = label.toLowerCase();
    const val = value.trim();
    if (key === 'email') result.email = val;
    else if (key === 'location') result.location = val;
    else if (key === 'linkedin') result.linkedin = val;
    else if (key === 'phone') result.phone = val;
  }

  // 3. Split by H2 sections
  const sectionRegex = /^##\s+(.+)$/gm;
  let match;
  const sections = [];
  while ((match = sectionRegex.exec(markdown)) !== null) {
    sections.push({
      title: match[1].trim(),
      start: match.index,
      index: match.index + match[0].length,
    });
  }

  for (let i = 0; i < sections.length; i++) {
    const current = sections[i];
    const endIndex = (i + 1 < sections.length) ? sections[i + 1].start : markdown.length;
    const rawBody = markdown.slice(current.index, endIndex);
    const body = rawBody.trim();
    const sectionKey = exportSectionKey(current.title);

    if (sectionKey === 'summary') {
      result.summary = body;
    } else if (sectionKey === 'experience') {
      const h3Regex = /^###\s+(.+)$/gm;
      let h3Match;
      const h3Sections = [];
      while ((h3Match = h3Regex.exec(body)) !== null) {
        h3Sections.push({
          title: h3Match[1].trim(),
          start: h3Match.index,
          index: h3Match.index + h3Match[0].length,
        });
      }

      if (h3Sections.length > 0) {
        for (let j = 0; j < h3Sections.length; j++) {
          const h3Curr = h3Sections[j];
          const h3End = (j + 1 < h3Sections.length) ? h3Sections[j + 1].start : body.length;
          const h3Body = body.slice(h3Curr.index, h3End);

          const companyTitle = unwrapPandocLine(h3Curr.title);
          const heading = parseCompanyHeading(`### ${companyTitle}`);
          const employer = {
            company: heading?.company ?? unescapeMarkdownPunctuation(boldValue(companyTitle) ?? companyTitle),
            location: heading ? heading.location : '',
          };
          let entry = { ...employer, role: '', duration: '', bullets: [] };

          const lines = joinWrappedBullets(h3Body).filter(Boolean);
          for (const [index, l] of lines.entries()) {
            const line = unwrapPandocLine(l).trimEnd();
            const bold = boldValue(line);
            if (bold ? CV_DATE_ONLY.test(bold) : CV_DATE_LINE.test(line)) {
              entry.duration ||= bold ?? line;
            } else if (bold) {
              if (entry.role && ROLE_SUBHEADING.test(bold)) continue;
              // A later bold heading starts another role only when its dates follow.
              if (entry.role && entry.duration && isEmploymentPeriod(lines[index + 1])) {
                result.experience.push(entry);
                entry = { ...employer, role: '', duration: '', bullets: [] };
              }
              entry.role ||= unescapeMarkdownPunctuation(bold);
            } else {
              const bullet = l.match(BULLET_LINE);
              if (bullet) entry.bullets.push(bullet[3]);
            }
          }
          result.experience.push(entry);
        }
      }
    } else if (sectionKey === 'education') {
      const lines = body.split('\n').map(l => l.trim()).filter(Boolean);
      for (const l of lines) {
        const clean = l.replace(/^[-*•]\s+/, '').trim();
        if (!clean) continue;
        const eduMatch = clean.match(/^(.*?)[,\-–—]\s*(.*?)\s*\((.*?)\)$/);
        if (eduMatch) {
          result.education.push({
            degree: eduMatch[1].trim(),
            institution: eduMatch[2].trim(),
            year: eduMatch[3].trim(),
          });
        } else {
          result.education.push({ degree: clean });
        }
      }
    } else if (sectionKey === 'skills') {
      const lines = body.split('\n').map(l => l.trim()).filter(Boolean);
      for (const l of lines) {
        let content = l.replace(/^[-*•]\s+/, '').trim();
        content = content.replace(/^\*\*[^*]+:\*\*\s*/, '').replace(/^[A-Za-z/ ]+:\s*/, '');
        const items = content.split(/,\s*/).map(s => s.trim()).filter(Boolean);
        for (const item of items) {
          if (item && !result.skills.includes(item)) {
            result.skills.push(item);
          }
        }
      }
    } else if (sectionKey === 'certifications') {
      result.certifications = bulletItems(rawBody);
    } else if (sectionKey === 'projects') {
      const h3Regex = /^###\s+(.+)$/gm;
      let h3Match;
      const h3Sections = [];
      while ((h3Match = h3Regex.exec(body)) !== null) {
        h3Sections.push({
          title: h3Match[1].trim(),
          start: h3Match.index,
          index: h3Match.index + h3Match[0].length,
        });
      }
      if (h3Sections.length > 0) {
        for (let j = 0; j < h3Sections.length; j++) {
          const h3Curr = h3Sections[j];
          const h3End = (j + 1 < h3Sections.length) ? h3Sections[j + 1].start : body.length;
          const h3Body = body.slice(h3Curr.index, h3End);
          result.projects.push({ name: h3Curr.title, bullets: bulletItems(h3Body) });
        }
      } else {
        result.projects = bulletItems(rawBody).map(name => ({ name, bullets: [] }));
      }
    }
  }

  return result;
}

/**
 * Normalizes raw profile YAML and optional CV markdown data into standard section fields.
 */
export function normalizeProfile(raw = {}, cvData = {}) {
  if (!raw || typeof raw !== 'object') raw = {};
  if (!cvData || typeof cvData !== 'object') cvData = {};

  const candidate = raw.candidate || {};
  const narrative = raw.narrative || {};

  const name = candidate.full_name || raw.name || cvData.name || '';
  const email = candidate.email || raw.email || cvData.email || '';
  const phone = candidate.phone || raw.phone || cvData.phone || '';
  const location = candidate.location || raw.location || cvData.location || '';
  const linkedin = candidate.linkedin || raw.linkedin || cvData.linkedin || '';

  let summary = raw.summary || '';
  if (!summary && narrative.headline) {
    summary = narrative.headline + (narrative.exit_story ? `. ${narrative.exit_story}` : '');
  }
  if (!summary && cvData.summary) {
    summary = cvData.summary;
  }

  let skills = [];
  if (Array.isArray(raw.skills) && raw.skills.length > 0) {
    skills = raw.skills;
  } else if (Array.isArray(narrative.superpowers) && narrative.superpowers.length > 0) {
    skills = narrative.superpowers;
  } else if (Array.isArray(cvData.skills) && cvData.skills.length > 0) {
    skills = cvData.skills;
  }

  let experience = [];
  if (Array.isArray(raw.experience) && raw.experience.length > 0) {
    experience = raw.experience;
  } else if (Array.isArray(cvData.experience) && cvData.experience.length > 0) {
    experience = cvData.experience;
  }

  let education = [];
  if (Array.isArray(raw.education) && raw.education.length > 0) {
    education = raw.education;
  } else if (Array.isArray(cvData.education) && cvData.education.length > 0) {
    education = cvData.education;
  }

  const certifications = firstList(raw.certifications, cvData.certifications);
  const projects = firstList(raw.projects, cvData.projects);

  return { name, email, phone, location, linkedin, summary, experience, education, skills, certifications, projects };
}

/**
 * Loads profile and CV data from file paths or default paths.
 * Fails closed if real profile configuration is missing.
 */
export function loadProfile(customProfilePath = null, customCvPath = null) {
  let profileRaw = null;
  const profileSource = customProfilePath || getProfilePath();

  if (customProfilePath) {
    if (!existsSync(customProfilePath)) {
      throw new Error(`Profile configuration file not found at: ${customProfilePath}`);
    }
    try {
      const content = readFileSync(customProfilePath, 'utf8');
      profileRaw = loadYaml(content);
      if (!profileRaw || typeof profileRaw !== 'object') {
        throw new Error(`Invalid YAML in profile file: ${customProfilePath}`);
      }
    } catch (err) {
      throw new Error(`Failed to read profile file at ${customProfilePath}: ${err.message}`);
    }
  } else {
    if (!existsSync(profileSource)) {
      const via = hasProfileOverride() ? ' (named by CAREER_OPS_PROFILE)' : '';
      throw new Error(`Profile not found at ${profileSource}${via}: fill it in first`);
    }
    try {
      const content = readFileSync(profileSource, 'utf8');
      profileRaw = loadYaml(content);
      if (!profileRaw || typeof profileRaw !== 'object') {
        throw new Error('config/profile.yml is empty or invalid YAML: fill it in first');
      }
    } catch (err) {
      throw new Error(`Failed to read profile file at ${profileSource}: ${err.message}`);
    }
  }

  let cvData = {};
  const cvSource = customCvPath || process.env.CAREER_OPS_CV || join(getCareerOpsRoot(), 'cv.md');
  if (customCvPath) {
    if (!existsSync(customCvPath)) {
      throw new Error(`CV file not found at: ${customCvPath}`);
    }
    try {
      const cvText = readFileSync(customCvPath, 'utf8');
      cvData = parseCvMarkdown(cvText);
    } catch (err) {
      throw new Error(`Failed to read CV file at ${customCvPath}: ${err.message}`);
    }
  } else if (existsSync(cvSource)) {
    try {
      const cvText = readFileSync(cvSource, 'utf8');
      cvData = parseCvMarkdown(cvText);
    } catch {
      // cv.md is optional if profile supplies necessary fields
    }
  }

  return normalizeProfile(profileRaw, cvData);
}

/**
 * Formats profile object into structured plain-text section blocks.
 */
export function formatAtsText(profile = {}, options = {}) {
  const normalized = normalizeProfile(profile);
  const sectionFilter = options.section ? options.section.toLowerCase() : null;
  const sections = {};

  if (normalized.name || normalized.email || normalized.phone || normalized.location || normalized.linkedin) {
    const lines = ['--- PERSONAL INFORMATION ---'];
    if (normalized.name) lines.push(`Name: ${sanitizeAtsText(normalized.name)}`);
    if (normalized.email) lines.push(`Email: ${sanitizeAtsText(normalized.email)}`);
    if (normalized.phone) lines.push(`Phone: ${sanitizeAtsText(normalized.phone)}`);
    if (normalized.location) lines.push(`Location: ${sanitizeAtsText(normalized.location)}`);
    if (normalized.linkedin) lines.push(`LinkedIn: ${sanitizeAtsText(normalized.linkedin)}`);
    sections.personal = lines.join('\n');
  }

  if (normalized.summary) {
    sections.summary = `--- SUMMARY ---\n${sanitizeAtsText(normalized.summary)}`;
  }

  if (Array.isArray(normalized.skills) && normalized.skills.length > 0) {
    const skillsText = normalized.skills
      .map(s => (typeof s === 'string' ? sanitizeAtsText(s) : (s && s.name ? sanitizeAtsText(s.name) : '')))
      .filter(Boolean)
      .join(', ');
    if (skillsText) {
      sections.skills = `--- KEY SKILLS ---\n${skillsText}`;
    }
  }

  if (Array.isArray(normalized.experience) && normalized.experience.length > 0) {
    const validExp = normalized.experience.filter(e => e && typeof e === 'object');
    const expText = validExp
      .map(e => {
        const role = sanitizeAtsText(e.role || '');
        const company = sanitizeAtsText(e.company || '');
        const place = sanitizeAtsText(e.location || '');
        const where = [company, place].filter(Boolean).join(', ');
        const headerParts = [];
        if (role && where) {
          headerParts.push(`${role} at ${where}`);
        } else if (role || where) {
          headerParts.push(role || where);
        }
        if (e.duration) {
          headerParts.push(`(${sanitizeAtsText(e.duration)})`);
        }
        const header = headerParts.join(' ');
        const bullets = Array.isArray(e.bullets)
          ? e.bullets.filter(b => typeof b === 'string' && b.trim()).map(b => `- ${atsBullet(b)}`).join('\n')
          : '';
        return bullets ? (header ? `${header}\n${bullets}` : bullets) : header;
      })
      .filter(Boolean)
      .join('\n\n');
    if (expText) {
      sections.experience = `--- EXPERIENCE ---\n${expText}`;
    }
  }

  if (Array.isArray(normalized.education) && normalized.education.length > 0) {
    const validEdu = normalized.education.filter(e => e && typeof e === 'object');
    const eduText = validEdu
      .map(e => {
        const degree = sanitizeAtsText(e.degree || e.degree_name || '');
        const inst = sanitizeAtsText(e.institution || e.school || '');
        const rawYear = Number.isSafeInteger(e.year) && e.year > 0 ? String(e.year) : e.year;
        const year = rawYear ? `(${sanitizeAtsText(rawYear)})` : '';
        if (degree && inst) {
          return `${degree} - ${inst}${year ? ` ${year}` : ''}`;
        }
        if (degree || inst) {
          return `${degree || inst}${year ? ` ${year}` : ''}`;
        }
        if (e.text) {
          return sanitizeAtsText(e.text);
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
    if (eduText) {
      sections.education = `--- EDUCATION ---\n${eduText}`;
    }
  }

  if (Array.isArray(normalized.certifications) && normalized.certifications.length > 0) {
    const lines = normalized.certifications.map(item => {
      if (typeof item === 'string') return sanitizeAtsText(item);
      if (item && typeof item === 'object') {
        const bits = [item.name, item.title, item.org, item.year].filter(bit => typeof bit === 'string' && bit.trim());
        return sanitizeAtsText(bits.join(', '));
      }
      return '';
    }).filter(Boolean);
    if (lines.length) sections.certifications = `--- CERTIFICATIONS ---\n${lines.join('\n')}`;
  }

  if (Array.isArray(normalized.projects) && normalized.projects.length > 0) {
    const blocks = normalized.projects.map(item => {
      if (typeof item === 'string') return sanitizeAtsText(item);
      if (!item || typeof item !== 'object') return '';
      const name = sanitizeAtsText(item.name || item.title || '');
      const bullets = Array.isArray(item.bullets)
        ? item.bullets.filter(b => typeof b === 'string' && b.trim()).map(b => `- ${atsBullet(b)}`).join('\n')
        : '';
      if (name && bullets) return `${name}\n${bullets}`;
      return name || bullets;
    }).filter(Boolean);
    if (blocks.length) sections.projects = `--- PROJECTS ---\n${blocks.join('\n\n')}`;
  }

  if (sectionFilter) {
    if (sections[sectionFilter]) {
      return sections[sectionFilter];
    }
    const matchedKey = Object.keys(sections).find(k => k.includes(sectionFilter) || sectionFilter.includes(k));
    if (matchedKey) {
      return sections[matchedKey];
    }
    return '';
  }

  return Object.values(sections).join('\n\n');
}

// Main CLI execution guard (repo convention: lib/is-main-module.mjs, #3170)
if (isMainModule(import.meta.url)) {
  validateFlags(process.argv.slice(2), ['--section', '--out', '--profile', '--cv', '--help', '-h'], `Usage: node scripts/export-ats-text.mjs [options]

Export profile and CV sections as plain text for ATS forms.

Options:
  --section <name>  Export personal, summary, skills, experience, education, certifications, or projects only
  --out <path>      Write to a file instead of stdout
  --profile <path>  Profile YAML (default: CAREER_OPS_PROFILE, else config/profile.yml in the data root)
  --cv <path>       CV Markdown (default: CAREER_OPS_CV, else cv.md in the data root, when present)
  --help, -h        Show help without reading the profile/CV or writing output
`, { valueFlags: ['--section', '--out', '--profile', '--cv'], requireOperand: true });

  const { values } = parseArgs({
    options: {
      section: { type: 'string' },
      out: { type: 'string' },
      profile: { type: 'string' },
      cv: { type: 'string' },
    },
    allowPositionals: true,
  });

  try {
    const profileData = loadProfile(values.profile, values.cv);
    const text = formatAtsText(profileData, { section: values.section });

    if (values.out) {
      const outDir = dirname(resolve(values.out));
      if (!existsSync(outDir)) {
        mkdirSync(outDir, { recursive: true });
      }
      writeFileSync(values.out, text, 'utf8');
      console.log(`Wrote ATS plain text export to ${values.out}`);
    } else {
      console.log(text);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
