// The archive-posting.mjs command: what a dry run prints, which arguments it
// refuses, and one real capture.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../lib/browser-launch.mjs';
import { localToday } from '../lib/local-today.mjs';
import { refused } from './helpers/refusal.mjs';
import { toolRequired } from './required-tools.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OFFLINE = pathToFileURL(join(ROOT, 'tests', 'fixtures', 'archive-posting-offline.mjs')).href;
const URL_1 = 'https://boards.greenhouse.io/openai/jobs/123';

const root = mkdtempSync(join(tmpdir(), 'archive-posting-cli-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'));
const jds = join(root, 'jds');

const archive = (args, { node = [], env = {} } = {}) => new Promise((resolve) => {
  execFile(process.execPath, [...node, join(ROOT, 'archive-posting.mjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PIPELINE: '', ...env },
    timeout: 60_000,
  }, (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr }));
});

test('a dry run names the company from each ATS address', async () => {
  const boards = [
    [URL_1, 'openai'],
    ['https://jobs.ashbyhq.com/ElevenLabs/abc', 'elevenlabs'],
    ['https://jobs.lever.co/retool/xyz', 'retool'],
    ['https://jobs.eu.lever.co/retool-eu/xyz', 'retool-eu'],
  ];
  writeFileSync(join(root, 'data', 'pipeline.md'), `## Pending\n\n${boards.map(([url]) => `- [ ] ${url}\n`).join('')}`);
  const { status, stdout } = await archive(['--pipeline', '--dry-run']);
  assert.equal(status, 0);
  for (const [url, company] of boards) {
    const block = stdout.split('🔗').find((part) => part.includes(url)) ?? '';
    const file = /Output: +jds\/(\S+)/.exec(block)?.[1] ?? '';
    assert.equal(file.split('_')[1], company, `${url}\n${stdout}`);
  }
});

test('--company and --role win over the address', async () => {
  const { status, stdout } = await archive(['--dry-run', 'https://jobs.lever.co/retool/xyz', '--company=Acme', '--role=Staff Engineer']);
  assert.equal(status, 0);
  assert.match(stdout, /jds\/\d{4}-\d{2}-\d{2}_acme_staff-engineer_/);
});

test("the file name starts with today's local date, and the reference repeats it", async () => {
  // Two days when the run crosses midnight (#3816).
  const days = [localToday()];
  const { status, stdout } = await archive(['--dry-run', URL_1]);
  days.push(localToday());
  assert.equal(status, 0);
  assert.ok(days.some((day) => stdout.includes(`local:jds/${day}_openai_`)), stdout);
});

test('--report puts the padded report number first, in both spellings', async () => {
  for (const [args, prefix] of [[['--report', '4'], '004'], [['--report=42'], '042']]) {
    const { status, stdout } = await archive(['--dry-run', ...args, URL_1]);
    assert.equal(status, 0);
    assert.equal(/local:jds\/(\d+)-\d{4}-\d{2}-\d{2}_openai_/.exec(stdout)?.[1], prefix, args.join(' '));
  }
});

test('no arguments prints the help', async () => {
  const { status, stdout } = await archive([]);
  assert.equal(status, 0);
  assert.match(stdout, /--dry-run/);
});

test('arguments that cannot be honored are refused', async () => {
  const cases = [
    [['--dry-run', URL_1, '--report'], '--report requires a value'],
    [['--dry-run'], 'No URL provided.'],
    [['--company=Acme'], 'No URL provided.'],
    [['--dry-run', '--report=abc', URL_1], 'Invalid --report value: "abc"'],
    [['--pipeline', '--report=42'], 'cannot be combined with --pipeline'],
  ];
  for (const [args, message] of cases) {
    const result = await archive(args);
    assert.ok(refused(result, { stderr: message }), `${args.join(' ')}: ${JSON.stringify(result)}`);
  }
});

const canLaunch = await chromium.launch(browserLaunchOptions()).then(async (browser) => { await browser.close(); return true; }, () => false);

test('a real run saves the rendered posting', { skip: !toolRequired('browser') && !canLaunch && 'Chromium is not installed' }, async () => {
  const saved = await archive(['--report=7', URL_1], { node: ['--import', OFFLINE] });
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /Archived: 1 saved +0 failed/);
  const [file, ...others] = readdirSync(jds);
  assert.deepEqual(others, []);
  assert.match(file, /^007-\d{4}-\d{2}-\d{2}_example_platform-engineer_[0-9a-f]{16}\.pdf$/);
  assert.ok(saved.stdout.includes(`local:jds/${file}`));
  const { postingPdfText } = await import('../archive-posting.mjs');
  await postingPdfText(readFileSync(join(jds, file)), { expectedText: 'Build reliable services, support production operations', title: 'Platform Engineer', company: 'Example' });

  const gone = await archive([URL_1], { node: ['--import', OFFLINE], env: { TEST_POSTING_STATUS: '404' } });
  assert.equal(gone.status, 1);
  assert.match(gone.stderr, /Failed: refusing to archive: HTTP 404/);
  assert.deepEqual(readdirSync(jds), [file]);
});
