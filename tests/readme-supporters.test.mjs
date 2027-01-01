import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = 'docs/supporters/';
const files = readdirSync(ROOT).filter((f) => /^README(\..+)?\.md$/.test(f)).sort();
const read = (f) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

// The centered row of logos of the companies that give the project what they
// make. Located by its folder, so it survives a translated heading.
function logoRow(text) {
  const logo = text.indexOf(DIR);
  if (logo === -1) return null;
  const from = text.lastIndexOf('<p align="center">', logo);
  return { from, text: text.slice(from, text.indexOf('</p>', logo) + '</p>'.length) };
}

const row = logoRow(read('README.md'));

test('README.md has the row, in alphabetical order, with a light and a dark file per logo', () => {
  assert.ok(row, `README.md links no logo from ${DIR}`);
  const names = [...row.text.matchAll(/alt="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(names.length > 0);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')));
  const paths = [...row.text.matchAll(/(?:src|srcset)="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(paths.length, names.length * 2);
  for (const p of paths) {
    assert.ok(p.startsWith(DIR), `${p} must live in ${DIR} (no hotlinking)`);
    assert.ok(existsSync(join(ROOT, p)), `${p} does not exist`);
  }
});

test('its logos are smaller than the sponsor logos', () => {
  const sponsor = Number(read('README.md').match(/docs\/sponsors\/[^>]*height="(\d+)"/)[1]);
  for (const [, h] of row.text.matchAll(/height="(\d+)"/g)) assert.ok(Number(h) < sponsor, `${h} px is not under ${sponsor} px`);
});

for (const file of files) {
  test(`${file} carries the same row, in a section of its own below Sponsors`, () => {
    const text = read(file);
    const here = logoRow(text);
    assert.ok(here, `${file} has no supporter logos`);
    assert.equal(here.text, row.text);
    const heading = text.lastIndexOf('\n## ', here.from);
    assert.ok(heading > text.lastIndexOf('docs/sponsors/'), `${file}: the row must not sit in the Sponsors section`);
  });
}
