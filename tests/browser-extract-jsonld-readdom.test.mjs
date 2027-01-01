// browser-extract.mjs readDom() — the in-page JSON-LD scan accepted only the
// bare/absolute-IRI JobPosting @type, one wrapper level deep, and an exact
// script type attribute. A CURIE @type, a nested @graph or a type with MIME
// parameters left jsonLdDescription empty, so normalizeJd fell back to the DOM
// chrome on a Phenom-style page whose JD exists only in JSON-LD.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDom, normalizeJd } from '../browser-extract.mjs';

function scriptEl(type, body) {
  return {
    textContent: JSON.stringify(body),
    getAttribute: (name) => (name.toLowerCase() === 'type' ? (type ?? null) : null),
  };
}

async function readWith(scripts, domText = 'Staff Engineer\nApply now') {
  const saved = {};
  for (const key of ['document', 'window', 'getComputedStyle']) {
    saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  }
  const style = () => ({ display: 'block', visibility: 'visible' });
  globalThis.window = { getComputedStyle: style };
  globalThis.getComputedStyle = style;
  const body = { innerText: domText, getClientRects: () => [], querySelectorAll: () => [] };
  globalThis.document = {
    title: 'Careers',
    querySelector: () => null,
    querySelectorAll: (sel) => {
      // Mirror CSS attribute-selector behaviour: exact attribute match unless
      // the selector is the bare tag.
      if (sel === 'script[type="application/ld+json"]') {
        return scripts.filter((s) => s.getAttribute('type') === 'application/ld+json');
      }
      if (sel === 'script') return scripts;
      return [];
    },
    body,
  };
  try {
    const page = { evaluate: async (fn) => fn() };
    return await readDom(page);
  } finally {
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
}

const DESC = '<p>Lead the Rust platform team. Own the roadmap for the core services and mentor five engineers.</p>';
const posting = (over = {}) => ({
  '@context': 'https://schema.org',
  '@type': 'JobPosting',
  title: 'Staff Engineer',
  description: DESC,
  hiringOrganization: { name: 'Acme' },
  ...over,
});

test('readDom reads a JobPosting whose @type is the schema:JobPosting CURIE', async () => {
  const raw = await readWith([scriptEl('application/ld+json', posting({ '@type': 'schema:JobPosting' }))]);
  assert.equal(raw.jsonLdDescription, DESC);
  assert.equal(raw.jsonLdTitle, 'Staff Engineer');
  const jd = normalizeJd(raw, 'https://careers.example.com/job/1');
  assert.match(jd.text, /Lead the Rust platform team/);
});

test('readDom reads a JobPosting nested in an @graph inside an array document', async () => {
  const doc = [{ '@graph': [{ '@graph': [posting({ '@type': 'https://schema.org/JobPosting' })] }] }];
  const raw = await readWith([scriptEl('application/ld+json', doc)]);
  assert.equal(raw.jsonLdDescription, DESC);
});

test('readDom accepts a script type with MIME parameters', async () => {
  const raw = await readWith([scriptEl('application/ld+json; charset=utf-8', posting())]);
  assert.equal(raw.jsonLdDescription, DESC);
});

test('readDom trims whitespace in @type and handles @graph as a single object', async () => {
  const raw = await readWith([scriptEl('application/ld+json', { '@graph': posting({ '@type': ' JobPosting ' }) })]);
  assert.equal(raw.jsonLdDescription, DESC);
});

test('readDom ignores non-JSON-LD scripts and keeps the literal control', async () => {
  const raw = await readWith([
    scriptEl(undefined, { '@type': 'JobPosting', description: 'not json-ld' }),
    scriptEl('application/json', { '@type': 'JobPosting', description: 'not json-ld either' }),
    scriptEl('application/ld+json', posting()),
  ]);
  assert.equal(raw.jsonLdDescription, DESC);
});
