import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load } from 'js-yaml';
import { buildHtml } from '../generate-cover-letter.mjs';
import { validateProfile } from '../validate-profile.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const profile = read('config/profile.example.yml');
const template = read('modes/_custom.template.md');
const coverTemplate = new URL('../templates/cover-letter-template.html', import.meta.url);
const writing = read('modes/_writing.md');
const modes = Object.fromEntries(['cover', 'email', 'apply'].map((mode) => [mode, read(`modes/${mode}.md`)]));

test('the example profile documents a recognized, disabled disclosure', () => {
  assert.equal(load(profile).ai_disclosure, undefined);
  const commentedExample = profile.match(/^# ai_disclosure:\r?\n(?:^#   [^\r\n]*\r?\n)+/m)?.[0];
  assert.ok(commentedExample);
  const example = commentedExample.replace(/^# /gm, '');
  assert.deepEqual(load(example).ai_disclosure, { enabled: false, include_repo_link: false, wording: '' });
  assert.deepEqual(validateProfile(example.replace('enabled: false', 'enabled: true'), profile).findings, []);
  assert.match(writing, /Only the YAML boolean `include_repo_link: true`/);
  assert.match(writing, /missing or false, omit both the\s+tool name and repository link, including in custom wording/);
  assert.match(writing, /Only the YAML\s+boolean `enabled: true` opts in/);
});

test('the canonical modes invoke the shared policy before drafting and place the note in their closing', () => {
  for (const content of Object.values(modes)) {
    assert.match(content, /employer-policy\s+check/);
    assert.match(content, /`modes\/_writing\.md` → \*\*AI-use disclosure\*\*/);
  }
  assert.match(writing, /tell the candidate what the\s+employer prohibits and stop preparing application material/);
  assert.match(modes.cover, /\[Closing[^\n]*\][\s\S]*\[AI-use disclosure[^\n]*\][\s\S]*\[Language closing/);
  assert.match(modes.cover, /"closing": "\{approved closing, including the AI-use note if approved\}"/);
  assert.match(modes.email, /`hr_application` and `cold_application`, include the optional note[\s\S]*the contact block and signature/);
  assert.match(modes.apply, /only to the close of an appropriate free-text\s+field[\s\S]*no field naturally fits or when the note cannot fit the confirmed limit/);
});

test('the shipped note survives the cover renderer in the closing before the signature', () => {
  const wording = template.match(/I use AI to search[\s\S]*?experience and interests\./)?.[0].replace(/\s+/g, ' ');
  assert.ok(wording);
  const payload = {
    candidate: { name: 'Casey Example' },
    letter: {
      role_title: 'Engineer',
      opening: 'I am applying for the engineering role.',
      profile_intro: 'I build application software.',
      closing: 'Thank you for considering my application.',
      signature: { valediction: 'Sincerely,' },
    },
  };
  assert.ok(!buildHtml(payload, coverTemplate).includes(wording));
  payload.letter.closing += ` ${wording}`;
  const html = buildHtml(payload, coverTemplate);
  assert.ok(html.includes(`${payload.letter.closing}</p>`));
  assert.ok(html.indexOf(wording) < html.indexOf('<p class="signature">'));
});
