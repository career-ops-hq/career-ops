// tests/prepare-application-fields.test.mjs — prepare-application.mjs prints the
// values for each ATS form and sends nothing. A run here fails if the script opens
// a connection, even one whose error it ignores. Greenhouse hosts and refused URLs:
// tests/prepare-greenhouse-hosts.test.mjs. Profile parsing:
// tests/prepare-profile-yaml.test.mjs.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ROOT, ownRootEnv } from './helpers.mjs';

const root = mkdtempSync(join(tmpdir(), 'co-prepare-fields-'));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'config'));
mkdirSync(join(root, 'output'));
mkdirSync(join(root, 'output-old'));
writeFileSync(join(root, 'config', 'profile.yml'), [
  'candidate:',
  '  full_name: Avery Jo Quinn',
  '  email: avery@example.invalid',
  '  phone: +1 555 0100',
  '  linkedin: linkedin.example/avery',
  '  portfolio_url: avery.example',
  '',
].join('\n'));
writeFileSync(join(root, 'output', 'cv.pdf'), '%PDF-fixture');
writeFileSync(join(root, 'output-old', 'cv.pdf'), '%PDF-fixture');
writeFileSync(join(root, 'cover.txt'), 'Four words right here\n');
const connected = join(root, 'connected');
writeFileSync(join(root, 'no-network.mjs'), `
import { writeFileSync } from 'node:fs';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const refuse = () => { writeFileSync(${JSON.stringify(connected)}, ''); throw new Error('no network in this test'); };
globalThis.fetch = refuse;
net.Socket.prototype.connect = refuse;
syncBuiltinESMExports();
`);

function prepare(url, ...args) {
  rmSync(connected, { force: true });
  const run = spawnSync(process.execPath, [
    '--import', pathToFileURL(join(root, 'no-network.mjs')).href, join(ROOT, 'prepare-application.mjs'), '--url', url, ...args,
  ], { cwd: root, env: ownRootEnv({ CAREER_OPS_ROOT: root, CAREER_OPS_PROFILE: '' }), encoding: 'utf8', timeout: 30_000 });
  assert.ok(!existsSync(connected), 'prepare-application.mjs opened a connection');
  return run;
}

const RESUME = 'cv.pdf  ← attach this file';
const LEVER = {
  name: 'Avery Jo Quinn',
  email: 'avery@example.invalid',
  phone: '+1 555 0100',
  resume: RESUME,
  comments: '(4 words — paste from cover file)',
  'urls[LinkedIn]': 'linkedin.example/avery',
  'urls[Portfolio]': 'avery.example',
};

for (const [heading, url, fields] of [
  ['Greenhouse · acme · job 42', 'https://boards.greenhouse.io/acme/jobs/42', {
    first_name: 'Avery',
    last_name: 'Jo Quinn',
    email: 'avery@example.invalid',
    phone: '+1 555 0100',
    resume: RESUME,
    cover_letter: '4 words — Four words right here…',
    linkedin_profile: 'linkedin.example/avery',
    website: 'avery.example',
  }],
  ['Ashby · acme · job 1a-2b', 'https://jobs.ashbyhq.com/acme/1a-2b', {
    firstName: 'Avery',
    lastName: 'Jo Quinn',
    email: 'avery@example.invalid',
    phone: '+1 555 0100',
    resume: RESUME,
    coverLetter: '(4 words — paste from cover file)',
    linkedInUrl: 'linkedin.example/avery',
  }],
  ['Lever · acme · job 1a-2b', 'https://jobs.lever.co/acme/1a-2b', LEVER],
  ['Lever · acme · job 1a-2b', 'https://jobs.eu.lever.co/acme/1a-2b', LEVER],
]) {
  test(`${new URL(url).hostname} gets its form's field names, and nothing is sent`, () => {
    const run = prepare(url, '--pdf', 'output/cv.pdf', '--cover', 'cover.txt');
    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stdout.includes(`── ${heading} `), run.stdout);
    const block = run.stdout.split('\n\n')[1];
    assert.deepEqual(Object.fromEntries(block.split('\n').map((line) => line.trim().split(/ {2,}(.*)/s, 2))), fields);
    assert.ok(run.stdout.includes(`Open:   ${url}`));
  });
}

test('--pdf must name a file inside output/', () => {
  // output-old/ starts with the same letters, and all three files exist.
  for (const pdf of ['output-old/cv.pdf', 'cover.txt', 'output/../cover.txt']) {
    const run = prepare('https://jobs.lever.co/acme/1a-2b', '--pdf', pdf);
    assert.equal(run.status, 1, pdf);
    assert.match(run.stderr, /--pdf must point to a file inside output\//, pdf);
    assert.equal(run.stdout, '', pdf);
  }
});

test('npm run prepare:application runs this script', () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(scripts['prepare:application'], 'node prepare-application.mjs');
});
