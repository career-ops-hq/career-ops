// tests/verify-portals.test.mjs — how verify-portals guesses a company's board
// slug, decides whose board it found, and classifies what it probed.
//
// Every fetch is injected: nothing here reaches the network. parseAtsSlug() has
// its own suite (verify-portals-parse-ats-slug.test.mjs), as does
// boardTitleOwner() (board-title-entities.test.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardIdentityMatches, classifyFetchError, deriveSlugCandidates, verifyCompanies } from '../verify-portals.mjs';

/** A fetcher that answers the listed URLs and 404s everything else. */
const serve = (pages) => async (url) => {
  if (Object.hasOwn(pages, url)) return pages[url];
  throw Object.assign(new Error('HTTP 404'), { status: 404 });
};

// ── Slug candidates ─────────────────────────────────────────────

test('slug candidates cover the joined, separated, first-word and suffixed forms', () => {
  const slugs = deriveSlugCandidates('Acme Corp!');
  for (const want of ['acmecorp', 'acme-corp', 'acme_corp', 'acme', 'acmeai', 'acme.tech']) {
    assert.ok(slugs.includes(want), `${want} missing from ${JSON.stringify(slugs)}`);
  }
  assert.ok(deriveSlugCandidates('Deepset').includes('deepsetai'));
});

// `[^a-z0-9\s]` turned an accented letter into a separator, so "Telefónica"
// became "telef nica" and --add reported a live board as missing (#2930).
// Letters NFD does not decompose (ø, æ, ı, ħ, ŧ, ŋ) were deleted outright.
for (const [name, want] of [
  ['Telefónica', 'telefonica'],
  ['Société Générale', 'societegenerale'],
  ['Société Générale', 'societe'], // the first-word candidate survives the fold
  ['Nestlé', 'nestle'],
  ['Ørsted', 'orsted'],
  ['Æon', 'aeon'],
  ['Işık', 'isik'],
  ['Ħamrun', 'hamrun'],
  ['Ŧorne', 'torne'],
  ['Ŋaro', 'ngaro'], // ŋ romanises as "ng", not "n"
]) {
  test(`${name} derives the slug ${want}`, () => {
    assert.ok(deriveSlugCandidates(name).includes(want), JSON.stringify(deriveSlugCandidates(name)));
  });
}

test('the ASCII fold keeps distinct names distinct', () => {
  assert.ok(!deriveSlugCandidates('Telefónica').includes('vodafone'));
});

test('a name with no Latin content derives no slug', () => {
  assert.deepEqual(deriveSlugCandidates('楽天'), []);
  assert.deepEqual(deriveSlugCandidates('Сбербанк'), []);
});

// "Nimbus Data" + a first-word suffix is a different company's name. A person
// reads the slug --add prints; fix-slugs --fix writes a repair unreviewed, so
// the repair set leaves those out (#2937). The bare first word stays in both:
// boards often are just the brand.
test('first-word suffixes are probed by --add and left out of the repair set', () => {
  const probe = deriveSlugCandidates('Nimbus Data');
  const repair = deriveSlugCandidates('Nimbus Data', { firstWordSuffixes: false });
  for (const own of ['nimbusdata', 'nimbus-data', 'nimbus_data', 'nimbus', 'nimbusdataai', 'nimbusdata.io']) {
    assert.ok(probe.includes(own) && repair.includes(own), `${own} belongs in both sets`);
  }
  for (const coined of ['nimbusai', 'nimbustech', 'nimbusio', 'nimbushq', 'nimbuslabs', 'nimbus.tech', 'nimbus.io']) {
    assert.ok(probe.includes(coined), `--add should probe ${coined}`);
    assert.ok(!repair.includes(coined), `a repair must not probe ${coined}`);
  }
});

// ── Whose board is it ───────────────────────────────────────────

// Canonical equality, not a prefix: Mercury and Mercury Systems are different
// employers. Only tokens with no identity (a leading article, a trailing legal
// designator) are dropped first.
for (const [tracked, board, same] of [
  ['Stripe Inc', 'Stripe', true],
  ['Acme', 'Acme Corp', true],
  ['Acme S.A.', 'Acme', true],
  ['The Trade Desk', 'Trade Desk', true],
  ['The Walt Disney Company', 'Walt Disney', true],
  ['Mercury', 'Mercury Systems', false],
  ['Scale', 'Scale AI', false],
  ['Northrop', 'Northrop Grumman', false],
  ['Nimbus Data', 'Nimbus', false],
  ['Nimbus Data', 'Nimbus AI', false],
  ['Apex', 'Apexon', false],
  ['Nimbus Data', '', false],
  ['', 'Nimbus', false],
  // A spaced ampersand is a word and an unspaced one is punctuation. Only the
  // raw string tells them apart, so the rule runs before the fold (#2938).
  // Each pair pins one direction.
  ['Hims & Hers', 'Hims and Hers', true],
  ['Hims & Hers', 'Hims Hers', false],
  ['AT&T', 'ATT', true],
  ['AT&T', 'AT T', false],
  // The fold is asciiFold, so letters NFD does not decompose come with it.
  ['Café Corp', 'Cafe', true],
  ['Işık Holding', 'Isik Holding', true],
  ['Møller Group', 'Moller Group', true],
  ['Großmann AG', 'Grossmann', true],
  ['Đại Việt Corp', 'Dai Viet', true],
  ['Møller Group', 'Miller Group', false],
]) {
  test(`"${tracked}" and a board named "${board}" are ${same ? 'the same' : 'different'} companies`, () => {
    assert.equal(boardIdentityMatches(tracked, board), same);
  });
}

const GREENHOUSE = 'https://boards-api.greenhouse.io/v1/boards';
const NIMBUS_DATA = { name: 'Nimbus Data', careers_url: 'https://job-boards.greenhouse.io/nimbusdata' };

test('a board found only by truncating the name and adding a suffix is not suggested', async () => {
  const fetchJson = serve({ [`${GREENHOUSE}/nimbusai/jobs`]: { jobs: [{ id: 7788, title: 'VP Marketing' }] } });
  const [row] = await verifyCompanies([NIMBUS_DATA], { fetchJson, fetchText: serve({}) });
  assert.equal(row.status, 'missing');
  assert.equal(row.suggested, undefined);
});

// A refused board is reported under rejectedAlternate (#4230) with no ats or
// slug beside it, so fix-slugs has nothing to write.
for (const [ats, fetchers] of [
  ['Greenhouse', {
    fetchJson: serve({ [`${GREENHOUSE}/nimbus/jobs`]: { jobs: [{ id: 991 }] }, [`${GREENHOUSE}/nimbus`]: { name: 'Nimbus AI', content: '' } }),
    fetchText: serve({}),
  }],
  // Lever names the owner only in the board page title (#3019).
  ['Lever', {
    fetchJson: serve({ 'https://api.lever.co/v0/postings/nimbus': [{ id: 1 }] }),
    fetchText: serve({ 'https://jobs.lever.co/nimbus': '<title>Nimbus AI jobs</title>' }),
  }],
]) {
  test(`a live ${ats} board owned by a different company is refused`, async () => {
    const [row] = await verifyCompanies([NIMBUS_DATA], fetchers);
    assert.equal(row.status, 'missing');
    assert.equal(row.suggested?.ats, undefined);
    assert.equal(row.suggested?.slug, undefined);
    assert.equal(row.suggested?.rejectedAlternate?.ownerReason, 'owner-mismatch');
  });
}

test('a board under the bare brand is suggested when its owner matches', async () => {
  const fetchJson = serve({ [`${GREENHOUSE}/stripe/jobs`]: { jobs: [{ id: 12 }] }, [`${GREENHOUSE}/stripe`]: { name: 'Stripe', content: '' } });
  const [row] = await verifyCompanies(
    [{ name: 'Stripe Inc', careers_url: 'https://job-boards.greenhouse.io/stripe-inc' }],
    { fetchJson, fetchText: serve({}) },
  );
  assert.equal(row.suggested?.ats, 'greenhouse');
  assert.equal(row.suggested?.slug, 'stripe');
});

// ── Classifying a probe ─────────────────────────────────────────

test('an aborted request is a network failure', () => {
  assert.equal(classifyFetchError({ name: 'AbortError' }), 'network');
});

test('each entry is classified as live, empty, missing or skipped, and a disabled one is left out', async () => {
  const fetchJson = serve({
    [`${GREENHOUSE}/live/jobs`]: { jobs: [{}, {}] },
    [`${GREENHOUSE}/empty/jobs`]: { jobs: [] },
    'https://api.ashbyhq.com/posting-api/job-board/deepsetai?includeCompensation=true': { jobs: [{}] },
    'https://api.lever.co/v0/postings/acme-lv': [{}],
    'https://api.eu.lever.co/v0/postings/acme-eu': [{}, {}, {}],
    'https://api.eu.lever.co/v0/postings/diabolocom': [{}, {}],
  });
  // Ashby titles a board "<name> Jobs"; Lever uses the bare name.
  const fetchText = serve({
    'https://jobs.ashbyhq.com/deepsetai': '<title>deepset Jobs</title>',
    'https://jobs.eu.lever.co/diabolocom': '<title>Diabolocom</title>',
  });
  const rows = await verifyCompanies([
    { name: 'Live', careers_url: 'https://job-boards.greenhouse.io/live' },
    { name: 'Empty', careers_url: 'https://job-boards.greenhouse.io/empty' },
    { name: 'Typo', careers_url: 'https://job-boards.greenhouse.io/nope' },
    { name: 'Deepset', careers_url: 'https://job-boards.greenhouse.io/deepset' },
    { name: 'Branded', careers_url: 'https://acme.com/careers' },
    { name: 'Off', enabled: false, careers_url: 'https://job-boards.greenhouse.io/live' },
    { name: 'Lever Live', careers_url: 'https://jobs.lever.co/acme-lv' },
    { name: 'Lever EU Live', careers_url: 'https://jobs.eu.lever.co/acme-eu' },
    { name: 'Diabolocom', careers_url: 'https://job-boards.greenhouse.io/does-not-exist-diabolocom' },
  ], { fetchJson, fetchText });

  assert.deepEqual(rows.map((r) => [r.name, r.status]), [
    ['Live', 'live'],
    ['Empty', 'empty'],
    ['Typo', 'missing'],
    ['Deepset', 'missing'],
    ['Branded', 'skipped'],
    ['Lever Live', 'live'],
    ['Lever EU Live', 'live'],
    ['Diabolocom', 'missing'],
  ]);
  const row = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(row.Typo.errorKind, 'slug_gone');
  assert.equal(row.Deepset.suggested?.ats, 'ashby');
  assert.equal(row.Deepset.suggested?.slug, 'deepsetai');
  assert.equal(row.Diabolocom.suggested?.ats, 'lever');
  assert.equal(row.Diabolocom.suggested?.slug, 'diabolocom');
  assert.equal(row.Diabolocom.suggested?.url, 'https://api.eu.lever.co/v0/postings/diabolocom');
});

/** A provider that claims every careers_url on `host`. */
const provider = (id, host, fetch) => [id, {
  id,
  detect: (entry) => (entry.careers_url?.includes(host) ? { url: entry.careers_url } : null),
  fetch,
}];

test('a board on another ATS is probed through its provider, within a request budget', async () => {
  const providers = new Map([
    provider('fakeats', 'fakeats.io', async (entry, ctx) => {
      assert.equal(ctx.maxPages, 1, 'a health check never asks for a whole board');
      if (entry.careers_url.endsWith('/full')) return [{ title: 'A' }, { title: 'B' }];
      if (entry.careers_url.endsWith('/empty')) return [];
      throw Object.assign(new Error('HTTP 404'), { status: 404 });
    }),
    // Ignores maxPages; the request budget still has to cut it off.
    provider('pager', 'pager.io', async (entry, ctx) => {
      const jobs = [];
      for (let p = 0; p < 50; p++) jobs.push(...(await ctx.fetchText(`u?p=${p}`)));
      return jobs;
    }),
    // Spends the budget on requests that yield no jobs and swallows the cut-off,
    // as SuccessFactors' per-locale try/catch does. The endpoint answered, so it
    // is live and partial, never empty.
    provider('swallower', 'swallower.io', async (entry, ctx) => {
      for (let p = 0; p < 50; p++) {
        try { await ctx.fetchJson(`u?p=${p}`); } catch { break; }
      }
      return [];
    }),
  ]);
  const rows = await verifyCompanies([
    { name: 'Full', careers_url: 'https://fakeats.io/full' },
    { name: 'Empty', careers_url: 'https://fakeats.io/empty' },
    { name: 'Dead', careers_url: 'https://fakeats.io/dead' },
    { name: 'Pager', careers_url: 'https://pager.io/board' },
    { name: 'Swallower', careers_url: 'https://swallower.io/board' },
    { name: 'Unclaimed', careers_url: 'https://unknown.example/careers' },
  ], {
    fetchJson: serve({}),
    providers,
    httpCtx: { transport: 'http', fetchJson: async () => ({}), fetchText: async () => ['x'] },
  });
  assert.deepEqual(rows.map((r) => [r.name, r.status, r.partial ?? false]), [
    ['Full', 'live', false],
    ['Empty', 'empty', false],
    ['Dead', 'missing', false],
    ['Pager', 'live', true],
    ['Swallower', 'live', true],
    ['Unclaimed', 'skipped', false],
  ]);
  assert.equal(rows[0].jobCount, 2);
  assert.equal(rows[2].errorKind, 'slug_gone');
});

test('without providers, a board on another ATS stays skipped', async () => {
  const [row] = await verifyCompanies([{ name: 'X', careers_url: 'https://fakeats.io/full' }], { fetchJson: serve({}) });
  assert.equal(row.status, 'skipped');
});
