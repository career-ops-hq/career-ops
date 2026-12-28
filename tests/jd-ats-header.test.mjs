// tests/jd-ats-header.test.mjs — the header lines an ATS reader writes above a
// description must not count toward a word floor.
import { pass, fail, ROOT } from './helpers.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripAtsHeader } from '../lib/jd-parse.mjs';
import { fromKnownApi, runRescueChain } from '../batch/jd-rescue.mjs';

const check = (name, got, want) => (got === want ? pass(name) : fail(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const header = 'Location: Berlin\nAdditional locations: Madrid | New York City\nWork model: Remote';

check('a header alone is removed', stripAtsHeader(`${header}\n\nBody.`), 'Body.');
check('a header after the title is removed', stripAtsHeader(`Engineer\n\n${header}\n\nBody.`), 'Engineer\n\nBody.');
check('a header with no description leaves the title', stripAtsHeader(`Engineer\n\n${header}`), 'Engineer');
check('CRLF line ends are read', stripAtsHeader('Location: A\r\nTeam: B\r\n\r\nBody.'), 'Body.');
check('a delisting note is a header line', stripAtsHeader('Not currently listed (isListed: false)\n\nBody.'), 'Body.');
for (const [name, text] of [
  ['a block with one other line is description', 'Location: Berlin\nWe are hiring.\n\nBody.'],
  ['a header-like line later in the description stays', 'Intro.\n\nMore.\n\nLocation: Berlin'],
  ['a long labelled paragraph is description', `Location: ${words(20)}\n\nBody.`],
  ['empty text stays empty', ''],
]) check(name, stripAtsHeader(text), text);
check('a long location list is still a header', stripAtsHeader(`Location: ${words(20).replace(/ /g, ' | ')}\n\nBody.`), 'Body.');
for (const [name, line] of [
  ['middle dots', `Location: ${words(20).replace(/ /g, ' · ')}`],
  ['semicolons', `Location: ${words(20).replace(/ /g, '; ')}`],
  ['slashes', `Location: ${words(20).replace(/ /g, ' / ')}`],
  ['a travel note', `Travel required: Yes (${words(20)})`],
]) check(`a long header line with ${name} is still a header`, stripAtsHeader(`${line}\n\nBody.`), 'Body.');
const prose = `Team: you will work with design / product on ${words(20)}\n\nBody.`;
check('a long labelled paragraph with a slash is description', stripAtsHeader(prose), prose);
check('only one header block is removed', stripAtsHeader(`${header}\n\nTeam: X\n\nBody.`), 'Team: X\n\nBody.');
check('a description line after the header stays', stripAtsHeader(`${header}\n\nSalary: 100k`), 'Salary: 100k');

// Every label browser-extract.mjs can write is known here.
const source = readFileSync(join(ROOT, 'browser-extract.mjs'), 'utf-8');
const labels = new Set([...source.matchAll(/meta\.push\((?:'|`)([A-Z][A-Za-z ]+)(?::|')/g)].map((m) => m[1]));
for (const label of ['Salary', 'Pay']) labels.add(label); // written as `${salaried ? 'Salary' : 'Pay'}: …`
const unknown = [...labels].filter((label) => !label.startsWith('Not currently') && stripAtsHeader(`${label}: x\n\nBody.`) !== 'Body.');
check('every ATS header label is recognised', [labels.size > 12, unknown.join()].join(), 'true,');

const api = (text) => async () => ({ text, title: 'Engineer', ats: 'ashby' });
const URL_ = 'https://jobs.ashbyhq.com/acme/1';
for (const [name, n, rescued] of [['a 76-word description stays thin', 76, false], ['an 80-word one is rescued', 80, true]]) {
  const chain = await runRescueChain([() => fromKnownApi(URL_, api(`${header}\n\n${words(n)}`))], { minWords: 80, strippedWords: 0, thin: true });
  check(name, Boolean(chain.found), rescued);
}

// A page of chrome must not beat an API description that only the header makes longer.
const better = await runRescueChain([() => fromKnownApi(URL_, api(`${header}\n\n${words(122)}`))], { minWords: 80, strippedWords: 126, thin: false });
check('the API text is compared with the page in full', Boolean(better.found), true);

const dir = mkdtempSync(join(tmpdir(), 'co-ats-header-'));
try {
  const file = join(dir, 'jd.txt');
  writeFileSync(file, `Engineer\n\n${header}\n\nBody.`);
  const run = (path) => execFileSync(process.execPath, [join(ROOT, 'batch', 'jd-rescue.mjs'), '--strip-header', path], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
  check('CLI prints the text without the header', run(file), 'Engineer\n\nBody.');
  let code = 0;
  try { run(join(dir, 'missing')); } catch (err) { code = err.status; }
  check('CLI fails on a missing file, so the runner counts the file itself', code, 1);
} finally { rmSync(dir, { recursive: true, force: true }); }
