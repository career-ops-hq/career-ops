// JD text is decoded by the shared entity decoder, so a reference the JD path
// does not know does not silently become a space.
//
// lib/jd-parse.mjs kept its own entity map, and that map had no `euro`, no
// `bull` and no `trade`. An unknown name was replaced with a SPACE there, so a
// JD that wrote its pay as `&euro;60.000` reached the report, the comp fields
// and the archive as a bare "60.000" with no currency at all — the same
// misreading as #8955 for a different notation. lib/jd-page-fetch.mjs had a
// second private decoder with a different floor, which left the reference
// visible instead. Both now read the one shared decoder in
// providers/_html-entities.mjs, whose documented contract is that an unknown
// name passes through as written rather than vanishing.

import test from 'node:test';
import assert from 'node:assert/strict';

import { fromLdJson } from '../lib/jd-parse.mjs';

const posting = (description) => `<html><head><script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'JobPosting',
  title: 'Senior Backend Engineer',
  description,
  hiringOrganization: { '@type': 'Organization', name: 'Acme' },
})}</script></head><body></body></html>`;

const text = (description) => fromLdJson(posting(description)).text;

test('a pay figure written with &euro; keeps its currency', () => {
  const out = text('<p>Compensation: &euro;60.000 &ndash; &euro;70.000 per year.</p>');
  assert.match(out, /€60\.000 – €70\.000/);
  assert.doesNotMatch(out, /&euro;/);
});

test('a bullet list written with &bull; keeps its bullets', () => {
  const out = text('<p>&bull; Node &bull; Postgres &bull; Kafka</p>');
  assert.match(out, /• Node • Postgres • Kafka/);
});

test('a rupee figure written numerically keeps its symbol', () => {
  const out = text('<p>Comp: &#8377;18&#8211;24 LPA</p>');
  assert.match(out, /₹18–24 LPA/);
});

test('an unknown named reference stays visible instead of becoming a space', () => {
  const out = text('<p>Apply at jobs&commat;acme.example</p>');
  assert.match(out, /jobs&commat;acme\.example/, 'an unknown name must not be deleted');
});

test('nbsp is still a plain space and &amp; still an ampersand', () => {
  const out = text('<p>Billing&nbsp;platform &amp; payments</p>');
  assert.match(out, /Billing platform & payments/);
});

test('a Latin-1 letter decodes case-sensitively', () => {
  const out = text('<p>Ce poste est ferm&eacute; &mdash; M&uuml;nchen &Eacute;cole.</p>');
  assert.match(out, /fermé — München École/);
});

test('a trademark and a minus sign survive', () => {
  const out = text('<p>Acme&trade; pays a &minus;5% adjustment.</p>');
  assert.match(out, /Acme™ pays a −5% adjustment/);
});

test('an entity-escaped tag is still stripped rather than decoded into the text', () => {
  const out = text('&lt;div&gt;&lt;p&gt;&lt;b&gt;Who We Are&lt;/b&gt;&lt;/p&gt;&lt;p&gt;We build things.&lt;/p&gt;&lt;/div&gt;');
  assert.doesNotMatch(out, /[<>]/, 'no markup may survive into the JD text');
  assert.match(out, /Who We Are/);
});

test('an out-of-range numeric reference is left as written, not decoded to a control character', () => {
  const out = text('<p>Level &#0; senior</p>');
  assert.doesNotMatch(out, /\u0000/);
  assert.match(out, /&#0;/, 'a non-emittable code point stays visible');
});

// CodeRabbit on #8958: the shared table's floor had the Latin-1 letters but not the
// Latin-1 symbols, so `&pound;60,000` (a UK salary) came out as written where the
// removed private map had decoded it.
test('Latin-1 symbols, including the currency signs, still decode', () => {
  const out = text('<p>Salary: &pound;60,000 &middot; Tokyo: &yen;8,000,000 &middot; &copy; Acme &reg;</p>');
  assert.match(out, /Salary: £60,000 · Tokyo: ¥8,000,000 · © Acme ®/);
  assert.doesNotMatch(out, /&pound;|&yen;|&copy;|&reg;/);
});

test('a Latin-1 symbol with a case-sensitive name decodes in both cases', () => {
  const out = text('<p>&eth; &ETH; &thorn; &THORN; &frac12; &times; &divide;</p>');
  assert.match(out, /ð Ð þ Þ ½ × ÷/);
});
