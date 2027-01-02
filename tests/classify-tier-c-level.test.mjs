// tests/classify-tier-c-level.test.mjs — "CTO" is the same level as "Chief
// Technology Officer", and "Head, Data Science" the same as "Head of Data
// Science" (#10694).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTier } from '../classify-tier.mjs';

const expectAll = (tier, titles) => {
  for (const title of titles) assert.equal(classifyTier(title), tier, title);
};

test('a chief title written as an acronym is senior', () => {
  expectAll('senior', [
    'CEO', 'CFO', 'CTO', 'CIO', 'COO', 'cto',
    'Interim CFO', 'Founding CTO', 'Field CTO (Japan)', 'Co-CEO', 'CEO/CTO',
    'Co-Founder & CTO', 'Co-Founder, CTO', 'Founder, President and CEO', 'CTO / Founding Engineer',
    'CTO (m/f/d)', 'CTO [Remote]', 'CTO - Berlin', 'CTO in Berlin', 'Part Time CFO', 'Part-time CFO', 'Paris CTO', 'CFO, EMEA', 'CEO & General Manager',
    'CIO at a growing hospital group', 'COO, Intern Programs',
  ]);
});

test('"Head," and "Head -" are senior like "Head of"', () => {
  expectAll('senior', [
    'Head of Data', 'Head, Data Science', 'Global Head, Risk', 'Global Head (Risk)', 'Interim Head, Risk',
    'Head - Marketing', 'Head – Marketing', 'Head: Corporate Communications',
    'Head, Internal Audit', 'Head - Analyst Relations', 'Head, Intern Programs',
    'Head, Technical Assistance for Africa',
  ]);
});

test('a title that only mentions one keeps its own level', () => {
  expectAll('mid', [
    'Executive Assistant to the CEO', 'Executive Assistant to CEO & CFO', 'Executive Assistant - CEO',
    'Assistant CEO', 'EA to CEO', 'EA - CEO', 'EA CEO', 'CEO/CFO Assistant', 'CEO, Executive Assistant',
    'CEO, Assistant to the CEO', 'CEO & COO Executive Assistant Remote',
    'CEO - Executive Assistant m/w/d',
    'Assistenz CEO', 'Referent des CEO', 'Asistente ejecutiva del CEO',
    'Program Manager, Office of the CTO', 'Program Manager, CTO Office', 'Project Manager, CEO', 'Project Manager - CEO',
    'Business Analyst - CFO',
    'CFO Advisory Consultant', 'CFO & Controller Services Consultant', 'CIO/CTO Advisory Analyst',
    'Executive Assistant to the Head, Risk', 'Registered Nurse - Hilton Head, SC',
    'Print Head - Technician', 'Head, Neck & Oral Surgery Nurse', 'Head & Neck Surgery Nurse', 'Head, Face and Neck Surgery',
    'Head Nurse', 'Head Chef', 'Headhunter',
  ]);
  expectAll('intern', [
    'Intern, Office of the CTO', 'Intern - CTO', 'CTO - Intern', 'CTO - Working Student',
    'CTO - Intern 2026', 'CTO - Intern in Berlin', 'CTO - Intern: Berlin', 'CTO - Intern [Remote]',
    'CTO - Werkstudent m/w/d', 'CTO - Internship Berlin', 'CEO & CTO - Internship Berlin',
    'CTO - Co-op', 'CTO - Apprentice', 'CTO - Praktikum',
    'Head - Internship Berlin', 'Head - Intern Berlin', 'CTO - Internship (Graduate Program)',
  ]);
  expectAll('entry', ['Junior Analyst, CFO', 'Associate, CFO Services', 'Associate to the CEO', 'Junior CFO']);
});

test('the associate and programme guards read the acronym too', () => {
  expectAll('senior', ['Associate CIO', 'Associate Interim CIO', 'Intern Program CTO', 'Intern Program Interim CTO']);
  expectAll('entry', ['Associate CFO Advisory']);
});

test('another level word still decides when it comes first', () => {
  expectAll('senior', ['Senior Consultant, CFO Advisory', 'VP Engineering', 'Chief Technology Officer']);
  expectAll('mid', ['Engineer II, CTO']);
});

test('a very long title is read in linear time', () => {
  const started = performance.now();
  for (const part of ['cto ', 'to cto, ', 'head, ', 'co-founder & ']) classifyTier(part.repeat(25_000));
  assert.ok(performance.now() - started < 2_000);
});
