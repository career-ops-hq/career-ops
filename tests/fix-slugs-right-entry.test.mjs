// fix-slugs --fix edits portals.yml by line. It took the last `- name:` line with
// a company's name, so with two entries of one name it replaced a working link and
// left the dead one. It also wrote the edited text without reading it back: an entry
// laid out in another valid way left a file no scan could open, reported as fixed.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE } from './helpers.mjs';
import { computeFixes } from '../fix-slugs.mjs';
import { loadYaml } from '../lib/yaml-document.mjs';
import { verifyPortalsFile } from '../verify-portals.mjs';

const NAME = 'Fictional Systems';
const DEAD = 'https://jobs.ashbyhq.com/fictional-systems';
const LIVE = 'https://jobs.lever.co/fictional-live';
const FOUND = 'https://job-boards.greenhouse.io/fictionalsystems';
const FOUND_API = 'https://boards-api.greenhouse.io/v1/boards/fictionalsystems/jobs';

const entry = (url, name = NAME) => `  - name: ${name}\n    careers_url: ${url}\n`;
const list = (key, ...entries) => `${key}:\n${entries.join('')}`;

function scratch(t, text) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-fix-slugs-entry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const portals = join(dir, 'portals.yml');
  writeFileSync(portals, text);
  return { dir, portals };
}

const GREENHOUSE = { ats: 'greenhouse', slug: 'fictionalsystems' };
const ASHBY = { ats: 'ashby', slug: 'fictionalsystems' };

/** The sweep's own rows and entries for a file; a dead board's suggestion is added, the rest is real. */
async function check(t, text, suggested) {
  const { portals } = scratch(t, text);
  const notFound = Object.assign(new Error('HTTP 404'), { status: 404 });
  const fetchJson = async (url) => {
    if (String(url).includes('fictional-live')) return [{ id: '1', text: 'Engineer' }];
    throw notFound;
  };
  const { results, entries } = await verifyPortalsFile(portals, { fetchJson });
  return {
    checkedEntries: entries,
    results: results.map((r) => (
      r.status === 'missing' ? { ...r, suggested } : r
    )),
  };
}

/** `now` is the file by the time the fix is made. */
async function fix(t, text, { suggested = GREENHOUSE, now = text } = {}) {
  const { results, checkedEntries } = await check(t, text, suggested);
  const out = computeFixes(now, results, { checkedEntries, dateStr: '2026-10-12' });
  return { ...out, doc: loadYaml(out.text) };
}

const urls = (entries) => entries.map((e) => e.careers_url);

for (const [label, links, expected] of [
  ['the dead one first', [DEAD, LIVE], [FOUND, LIVE]],
  ['the dead one last', [LIVE, DEAD], [LIVE, FOUND]],
  ['both dead', [DEAD, DEAD], [FOUND, FOUND]],
]) {
  test(`two companies of one name, ${label}: every dead link is replaced and no other`, async (t) => {
    const { doc, fixes, changed, failed } = await fix(t, list('tracked_companies', ...links.map((l) => entry(l))));
    assert.deepEqual(urls(doc.tracked_companies), expected);
    assert.deepEqual(fixes.map((f) => f.careersUrlOld), links.filter((l) => l === DEAD));
    assert.deepEqual([changed, failed], [[], []]);
  });

  test(`a company and a job board of one name, ${label}: every dead link is replaced and no other`, async (t) => {
    const text = list('tracked_companies', entry(links[0])) + list('job_boards', entry(links[1]));
    const { doc } = await fix(t, text);
    assert.deepEqual(urls([...doc.tracked_companies, ...doc.job_boards]), expected);
  });
}

test('a search query with the company\'s name is never edited, before or after the company', async (t) => {
  const queries = `search_queries:\n  - name: ${NAME}\n    query: engineer\n`;
  const companies = list('tracked_companies', entry(DEAD));
  for (const text of [companies + queries, queries + companies]) {
    const { doc } = await fix(t, text);
    assert.deepEqual(doc.search_queries, [{ name: NAME, query: 'engineer' }]);
    assert.deepEqual(urls(doc.tracked_companies), [FOUND]);
  }
});

test('a switched-off entry is not checked, so its twin gets the fix, and neither does when that was edited meanwhile', async (t) => {
  const off = `${entry(DEAD)}    enabled: false\n`;
  const text = list('tracked_companies', off, entry(DEAD));
  const { doc } = await fix(t, text);
  assert.deepEqual(urls(doc.tracked_companies), [DEAD, FOUND]);

  for (const edited of [entry(LIVE), `${entry(DEAD)}    notes: Mine\n`]) {
    const now = list('tracked_companies', off, edited);
    const { text: saved, changed } = await fix(t, text, { now });
    assert.equal(saved, now);
    assert.deepEqual(changed, [NAME]);
  }
});

test('of two entries with one name and link, the one whose check failed gets the fix', async (t) => {
  // The sweep does not ask Ashby's API about a board that is read from its embed page.
  const embed = `${entry(DEAD)}    ashby:\n      embed: true\n`;
  for (const [entries, expected] of [[[embed, entry(DEAD)], [DEAD, FOUND]], [[entry(DEAD), embed], [FOUND, DEAD]]]) {
    const { doc, fixes } = await fix(t, list('tracked_companies', ...entries));
    assert.deepEqual(urls(doc.tracked_companies), expected);
    assert.equal(fixes.length, 1);
  }

  // Nor does the other one get it when the one that failed is removed meanwhile.
  const now = list('tracked_companies', embed);
  const { text, changed } = await fix(t, list('tracked_companies', embed, entry(DEAD)), { now });
  assert.equal(text, now);
  assert.deepEqual(changed, [NAME]);
});

test('a switched-off entry higher up does not shift which link a result belongs to', async (t) => {
  const text = list('tracked_companies', `${entry(LIVE, 'Off Labs')}    enabled: false\n`, entry(DEAD));
  const { doc, changed } = await fix(t, text);
  assert.deepEqual(urls(doc.tracked_companies), [LIVE, FOUND]);
  assert.deepEqual(changed, []);
});

test('an entry only in job_boards is still repaired', async (t) => {
  const { doc } = await fix(t, list('job_boards', entry(DEAD)));
  assert.equal(doc.job_boards[0].careers_url, FOUND);
  assert.equal(doc.job_boards[0].api, FOUND_API);
});

test('fields are found wherever they line up with the name, also with CRLF line endings', async (t) => {
  for (const text of [
    `tracked_companies:\n  -   name: ${NAME}\n      careers_url: ${DEAD}\n      notes: Mine\n`,
    `tracked_companies:\n-  name: ${NAME}\n   careers_url: ${DEAD}\n   notes: Mine\n`,
  ]) {
    for (const [source, eol] of [[text, '\n'], [text.replace(/\n/g, '\r\n'), '\r\n']]) {
      const out = await fix(t, source);
      assert.deepEqual(out.doc.tracked_companies, [{
        name: NAME,
        careers_url: FOUND,
        api: FOUND_API,
        notes: 'Mine (slug migrated ashby->greenhouse 2026-10-12, verify-portals)',
      }]);
      assert.equal(out.text.split(eol).length, 6);
    }
  }
});

test('a note is kept whatever YAML makes of it', async (t) => {
  for (const [notes, start] of [['2026-10-01', '2026-10-01 ('], ['1.50', '1.50 ('], ['', '(']]) {
    const { doc } = await fix(t, list('tracked_companies', `${entry(DEAD)}    notes: ${notes}\n`));
    assert.ok(doc.tracked_companies[0].notes.trim().startsWith(start), doc.tracked_companies[0].notes);
  }
});

test('the note stays in its own entry when the api line above the link goes', async (t) => {
  const old = 'https://job-boards.greenhouse.io/gone';
  const text = list('tracked_companies',
    `  - name: ${NAME}\n    api: https://boards-api.greenhouse.io/v1/boards/gone/jobs\n    careers_url: ${old}\n`,
    entry(LIVE, 'Example Labs'));
  const { doc } = await fix(t, text, { suggested: ASHBY });
  assert.deepEqual(doc.tracked_companies, [
    {
      name: NAME,
      careers_url: 'https://jobs.ashbyhq.com/fictionalsystems',
      notes: '(slug migrated greenhouse->ashby 2026-10-12, verify-portals)',
    },
    { name: 'Example Labs', careers_url: LIVE },
  ]);
});

test('an edit that parses but is not the one that was meant is dropped', async (t) => {
  const link = `  - name: ${NAME}\n    careers_url: https://job-boards.greenhouse.io/gone\n`;
  for (const rest of [
    // A list of names inside the entry hides the api line below it.
    '    regions:\n      - name: Berlin\n    api: https://boards-api.greenhouse.io/v1/boards/gone/jobs\n',
    // The anchor would become part of the note.
    '    notes: &mine Mine\n',
  ]) {
    const text = list('tracked_companies', link + rest);
    const { text: saved, fixes, failed } = await fix(t, text, { suggested: ASHBY });
    assert.equal(saved, text);
    assert.deepEqual([fixes.length, failed.length], [0, 1]);
  }
});

test('a file saved with a byte-order mark is fixed, and keeps it', async (t) => {
  const { text, fixes } = await fix(t, `\uFEFF# Mine\n${list('tracked_companies', entry(DEAD))}`);
  assert.ok(text.startsWith('\uFEFF# Mine\n'));
  assert.deepEqual(fixes.map((f) => f.careersUrlNew), [FOUND]);
});

test('a file emptied while the boards are being checked stays empty', async (t) => {
  for (const now of ['', '# only a comment\n']) {
    const { text, fixes, changed } = await fix(t, list('tracked_companies', entry(DEAD)), { now });
    assert.equal(text, now);
    assert.deepEqual([fixes, changed], [[], [NAME]]);
  }
});

const UNSAFE = {
  'a quoted key': `  - name: ${NAME}\n    "careers_url": ${DEAD}\n`,
  'a link on the next line': `  - name: ${NAME}\n    careers_url: >-\n      ${DEAD}\n`,
  'a link another entry repeats': `  - name: ${NAME}\n    careers_url: &board ${DEAD}\n  - name: Off Labs\n    careers_url: *board\n    enabled: false\n`,
  'a note that wraps': `${entry(DEAD)}    notes: first line\n      second line\n`,
  'an entry on one line': `  - {name: ${NAME}, careers_url: "${DEAD}"}\n`,
  'another field before the name': `  - careers_url: ${DEAD}\n    name: ${NAME}\n`,
};

for (const [label, shape] of Object.entries(UNSAFE)) {
  test(`${label}: the entry stays as it is and is named, and the next one is still fixed`, async (t) => {
    const other = entry('https://jobs.ashbyhq.com/example-labs', 'Example Labs');
    const text = list('tracked_companies', shape, other);
    const { text: saved, fixes, failed } = await fix(t, text);
    assert.deepEqual(failed, [{ name: NAME, linkOld: DEAD, careersUrl: FOUND, api: FOUND_API }]);
    assert.deepEqual(fixes.map((f) => f.name), ['Example Labs']);
    assert.ok(saved.startsWith(list('tracked_companies', shape)), saved);
  });
}

test('of two dead twins, one that cannot be edited does not keep the other from its fix', async (t) => {
  const { doc, fixes, failed } = await fix(t, list('tracked_companies', UNSAFE['a quoted key'], entry(DEAD)));
  assert.deepEqual(urls(doc.tracked_companies), [DEAD, FOUND]);
  assert.deepEqual([fixes.length, failed.length], [1, 1]);
});

/** The real command. Only the boards' answers are stubbed. */
function run(t, text, ...args) {
  const { dir, portals } = scratch(t, text);
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `
    globalThis.fetch = async (input) => {
      const url = new URL(input);
      if (url.pathname.includes('fictional-live')) return Response.json([{ id: '1', text: 'Engineer' }]);
      if (url.hostname !== 'boards-api.greenhouse.io') return new Response('', { status: 404 });
      return Response.json(url.pathname.endsWith('/jobs')
        ? { jobs: [{ id: 1, title: 'Engineer' }] }
        : { name: ${JSON.stringify(NAME)} });
    };
  `);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CAREER_OPS_')));
  const result = spawnSync(NODE, [
    '--import', pathToFileURL(preload).href, join(ROOT, 'fix-slugs.mjs'), '--file', portals, ...args,
  ], { cwd: ROOT, env: { ...env, CAREER_OPS_ROOT: dir }, encoding: 'utf8' });
  return { ...result, saved: readFileSync(portals, 'utf8') };
}

test('the command keeps a working link of the same name and counts one fix', (t) => {
  const result = run(t, list('tracked_companies', entry(DEAD), entry(LIVE)), '--fix');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /portals\.yml updated \(1 fixed\)/);
  assert.deepEqual(urls(loadYaml(result.saved).tracked_companies), [FOUND, LIVE]);
});

test('the command leaves a file it cannot edit safely alone, says what to set, and fails', (t) => {
  const text = list('tracked_companies', UNSAFE['a quoted key']);
  const written = run(t, text, '--fix');
  assert.equal(written.status, 1, written.stderr);
  assert.match(written.stdout, /Not fixed: Fictional Systems \(https:\/\/jobs\.ashbyhq\.com\/fictional-systems\)\./);
  assert.ok(written.stdout.includes(`careers_url: ${FOUND}\n`) && written.stdout.includes(`api: ${FOUND_API}\n`), written.stdout);
  assert.doesNotMatch(written.stdout, /Fixed \d|updated|nothing to do/);
  assert.equal(written.saved, text);

  const preview = run(t, text);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Not fixed: Fictional Systems \(https:\/\/jobs\.ashbyhq\.com\/fictional-systems\)\./);
  assert.equal(preview.saved, text);
});
