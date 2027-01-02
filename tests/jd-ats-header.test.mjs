// tests/jd-ats-header.test.mjs — the header lines an ATS reader writes above a
// description must not count toward a word floor. Each reader reports what it
// wrote; nothing is guessed from the text.
import { pass, fail, ROOT } from './helpers.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeAshbyJob, normalizeEightfoldJob, normalizeLeverJob } from '../browser-extract.mjs';
import { fromKnownApi, runRescueChain } from '../batch/jd-rescue.mjs';
import { reportBodyWords } from '../lib/jd-parse.mjs';

const check = (name, got, want) => (got === want ? pass(name) : fail(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const URL_ = 'https://jobs.ashbyhq.com/acme/1';
const ashby = (fields, body) => normalizeAshbyJob({ jobs: [{ id: '1', title: 'Engineer', descriptionPlain: body, ...fields }] }, '1', URL_);
const fields = { location: words(17), workplaceType: 'Remote' };

check('a reader reports the header it wrote', ashby(fields, 'Body.').header, `Location: ${words(17)}\nWork model: Remote`);
check('no header lines, nothing reported', ashby({}, 'Team: You will build and operate our data platform.').header, undefined);

const eightfold = (fields) => normalizeEightfoldJob({ id: 100001, name: 'Engineer', job_description: '<p>Body.</p>', ...fields }, '100001', 'https://jobs.acme.example/careers/job/100001');
check('Eightfold reports the header it wrote', eightfold({ location: 'Berlin', department: 'Data' }).header, 'Location: Berlin\nDepartment: Data');
check('Eightfold without header lines reports nothing', eightfold({}).header, undefined);

// Lever leaves lines out near the text cap: the report must match what was written.
const lever = (cap) => normalizeLeverJob({ text: 'Engineer', descriptionPlain: words(50), categories: { location: 'Berlin', team: 'Data', allLocations: ['Berlin', 'Madrid'] }, workplaceType: 'remote' }, 'https://jobs.lever.co/acme/1', cap);
for (const cap of [20_000, lever(20_000).text.length - 1]) {
  const got = lever(cap);
  check(`Lever reports the written header (cap ${cap})`, got.text.startsWith(`${got.header}\n\n`), true);
}

// Every reader that writes a header reports it.
const source = readFileSync(join(ROOT, 'browser-extract.mjs'), 'utf-8');
const builders = source.match(/const meta = \[\];/g).length;
const reports = source.match(/header: (?:meta|written)\.join/g).length;
check('every header builder reports its header', reports >= builders && builders > 0, true);

const chain = async (result, strippedWords = 0, thin = true) => runRescueChain(
  [() => fromKnownApi(URL_, async () => ({ ...result, ats: 'ashby' }))], { minWords: 80, strippedWords, thin });
for (const [name, result, rescued] of [
  ['a long location line does not lift a 60-word description', ashby(fields, words(60)), false],
  ['a 79-word description with its title is rescued', ashby(fields, words(79)), true],
  ['labelled prose without a header is counted', ashby({}, `Team: You will build and operate our data platform.\n\n${words(72)}`), true],
]) check(name, Boolean((await chain(result)).found), rescued);
// A page of chrome must not beat an API description that only the header makes longer.
check('the API text is compared with the page in full', Boolean((await chain(ashby(fields, words(122)), 126, false)).found), true);

// The two CLIs write the figure for the batch runner, with the API stubbed.
const dir = mkdtempSync(join(tmpdir(), 'co-ats-header-'));
try {
  // The posting goes in a data file, so no value is ever built into the stub's code.
  const board = join(dir, 'board.json');
  writeFileSync(board, JSON.stringify({ jobs: [{ id: '1', title: 'Engineer', location: 'New\u202fYork', descriptionPlain: words(100) }] }));
  const stub = join(dir, 'stub.mjs');
  writeFileSync(stub, `import { readFileSync } from 'node:fs';
globalThis.fetch = async () => new Response(readFileSync(process.env.STUB_BOARD, 'utf-8'), { headers: { 'content-type': 'application/json' } });
`);
  // fetch-jd prints the title above the text; the browser reader's text has none.
  for (const [script, extra, want] of [['fetch-jd.mjs', [], '101'], ['browser-extract.mjs', ['--mode', 'jd'], '100']]) {
    const file = join(dir, `${script}.count`);
    const run = (env) => execFileSync(process.execPath, ['--import', pathToFileURL(stub).href, join(ROOT, script), URL_, ...extra], { encoding: 'utf-8', env: { ...process.env, STUB_BOARD: board, ...env } });
    const out = run({ CAREER_OPS_JD_WORDS_FILE: file });
    check(`${script} writes the description word count, one splitter for both`, existsSync(file) && readFileSync(file, 'utf-8'), want);
    check(`${script} output is the same without the variable`, run({ CAREER_OPS_JD_WORDS_FILE: '' }), out);
    check(`${script} output has no header field`, out.includes('"header"'), false);
  }
  // The cap can cut inside a header, which is then longer than the printed text.
  const file = join(dir, 'cut.count');
  process.env.CAREER_OPS_JD_WORDS_FILE = file;
  reportBodyWords({ header: words(50), text: words(10) });
  delete process.env.CAREER_OPS_JD_WORDS_FILE;
  check('a cut header counts as no description, never a negative number', readFileSync(file, 'utf-8'), '0');
} finally { rmSync(dir, { recursive: true, force: true }); }
