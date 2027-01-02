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

test('the example profile documents a recognized, disabled disclosure', () => {
  assert.equal(load(profile).ai_disclosure, undefined);
  const commentedExample = profile.match(/^# ai_disclosure:\r?\n(?:^#   [^\r\n]*\r?\n)+/m)?.[0];
  assert.ok(commentedExample);
  const example = commentedExample.replace(/^# /gm, '');
  assert.deepEqual(load(example).ai_disclosure, { enabled: false, include_repo_link: false, wording: '' });
  assert.deepEqual(validateProfile(example.replace('enabled: false', 'enabled: true'), profile).findings, []);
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
