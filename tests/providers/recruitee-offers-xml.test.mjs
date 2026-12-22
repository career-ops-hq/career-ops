// tests/providers/recruitee-offers-xml.test.mjs — the XML offer feed.
//
// Recruitee's Careers Site API needs a per-company X-Careers-Sites-Token from
// 10 February 2027 and answers 401 without it, and career-ops cannot obtain a
// token for the boards it scans. The XML feed at /api/offers.xml is not covered
// by the token and lists the same offers, so an auth refusal falls back to it.
//
// These cases pin the two halves of that: the XML document turns into the shape
// the existing offer mapper already reads, and fetch() takes the fallback only
// on an auth refusal.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — recruitee (offers.xml fallback)');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/recruitee.mjs')).href);
  const recruitee = mod.default;
  const { parseRecruiteeXmlResponse, parseRecruiteeResponse } = mod;

  // One offer with the pieces the mapper reads, written the way the feed writes
  // them: hyphenated names, `type` attributes, a doubled-escaped description.
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<hash>
  <offers>
    <offer>
      <id type="integer">2867588</id>
      <slug>branch-manager-france</slug>
      <status>published</status>
      <remote type="boolean">false</remote>
      <on-site type="boolean">true</on-site>
      <country-code>FR</country-code>
      <title>Branch Manager, France</title>
      <description>&amp;lt;p&amp;gt;At bunq, we&#39;re on a mission.&amp;lt;/p&amp;gt;</description>
      <requirements>&amp;lt;ul&amp;gt;&amp;lt;li&amp;gt;Banking&amp;lt;/li&amp;gt;&amp;lt;/ul&amp;gt;</requirements>
      <location>Paris, Île-de-France, France</location>
      <country>France</country>
      <city>Paris</city>
      <careers-url>https://careers.bunq.com/o/branch-manager-france</careers-url>
      <company-name>bunq</company-name>
      <department>Support &amp; Operations</department>
      <employment-type-code>fulltime_permanent</employment-type-code>
      <locations>
        <location>
          <id type="integer">39996</id>
          <country-code>FR</country-code>
          <country>France</country>
          <state>Île-de-France</state>
          <name>Paris</name>
          <city>Paris</city>
        </location>
      </locations>
      <tags type="array">
      </tags>
    </offer>
  </offers>
</hash>`;

  const parsed = parseRecruiteeXmlResponse(xml);
  const offer = parsed.offers[0];

  if (parsed.offers.length === 1 && offer.id === 2867588 && offer.title === 'Branch Manager, France') {
    pass('parseRecruiteeXmlResponse reads the offer id, slug and title');
  } else {
    fail(`XML offer = ${JSON.stringify({ n: parsed.offers.length, id: offer?.id, title: offer?.title })}`);
  }

  if (offer.careers_url === 'https://careers.bunq.com/o/branch-manager-france' && offer.remote === false && offer.on_site === true) {
    pass('hyphenated element names become the JSON payload names, and typed values keep their type');
  } else {
    fail(`XML naming/typing = ${JSON.stringify({ url: offer?.careers_url, remote: offer?.remote, onSite: offer?.on_site })}`);
  }

  if (offer.description === "<p>At bunq, we're on a mission.</p>" && offer.requirements === '<ul><li>Banking</li></ul>') {
    pass('a doubly escaped description is decoded to the HTML the JSON endpoint returns');
  } else {
    fail(`XML description = ${JSON.stringify(offer?.description)}`);
  }

  if (Array.isArray(offer.locations) && offer.locations[0]?.name === 'Paris' && Array.isArray(offer.tags)) {
    pass('a single <location> still arrives as an array, as the JSON payload writes it');
  } else {
    fail(`XML locations = ${JSON.stringify(offer?.locations)}`);
  }

  if (offer.company_name === 'bunq' && offer.department === 'Support & Operations') {
    pass('text entities are decoded once, so "&amp;" arrives as "&"');
  } else {
    fail(`XML entities = ${JSON.stringify({ company: offer?.company_name, department: offer?.department })}`);
  }

  // The same mapper serves both feeds.
  const rows = parseRecruiteeResponse(parsed, 'bunq', { boardSlug: 'bunq' });
  if (rows.length === 1 && rows[0].title === 'Branch Manager, France' && rows[0].location === 'Paris, Île-de-France, France') {
    pass('parseRecruiteeResponse maps the XML-derived payload to a row');
  } else {
    fail(`XML rows = ${JSON.stringify(rows[0])}`);
  }

  // fetch(): JSON first, XML only on an auth refusal.
  const entry = { name: 'bunq', careers_url: 'https://bunq.recruitee.com' };
  const xmlCalls = [];
  const authErr = Object.assign(new Error('recruitee: 401 Unauthorized'), { status: 401 });
  const rowsOnFallback = await recruitee.fetch(entry, {
    fetchJson: async () => { throw authErr; },
    fetchText: async (url) => { xmlCalls.push(url); return xml; },
  });
  if (xmlCalls.length === 1 && xmlCalls[0] === 'https://bunq.recruitee.com/api/offers.xml' && rowsOnFallback.length === 1) {
    pass('fetch() falls back to /api/offers.xml on a 401 and returns its rows');
  } else {
    fail(`fallback fetch = ${JSON.stringify({ calls: xmlCalls, rows: rowsOnFallback.length })}`);
  }

  let otherCalls = 0;
  let otherErr;
  try {
    await recruitee.fetch(entry, {
      fetchJson: async () => { throw new Error('recruitee: socket hang up'); },
      fetchText: async () => { otherCalls++; return xml; },
    });
  } catch (e) {
    otherErr = e;
  }
  if (otherErr && otherCalls === 0) {
    pass('fetch() does not fall back on a non-auth failure, and rethrows it');
  } else {
    fail(`non-auth failure = ${JSON.stringify({ threw: Boolean(otherErr), xmlCalls: otherCalls })}`);
  }

  let noJsonCalls = 0;
  const rowsFromJson = await recruitee.fetch(entry, {
    fetchJson: async (url) => { noJsonCalls++; return { offers: [{ title: 'Senior PM', careers_url: 'https://bunq.recruitee.com/o/senior-pm' }] }; },
    fetchText: async () => { throw new Error('XML must not be fetched when the JSON endpoint answers'); },
  });
  if (noJsonCalls === 1 && rowsFromJson.length === 1) {
    pass('fetch() keeps the JSON endpoint as the first call');
  } else {
    fail(`JSON-first fetch = ${JSON.stringify({ calls: noJsonCalls, rows: rowsFromJson.length })}`);
  }
} catch (e) {
  fail(`recruitee offers.xml tests crashed: ${e.message}`);
}
