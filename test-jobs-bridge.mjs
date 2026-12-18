import assert from 'assert';
import { collapseDuplicates, buildTitleFilter, htmlToText, findPayInText, detectApi } from './jobs-bridge.mjs';
const f = buildTitleFilter({ positive: ['AI Enablement', 'Chief of Staff', 'Data & AI Governance'], negative: ['Intern', 'Software Engineer', 'Associate'] });
assert(f('Director, AI Enablement & Delivery'));
assert(f('AI-Enablement Lead'), 'hyphen');
assert(f('ai enablement manager'), 'case');
assert(f('Director, Data & AI Governance'), 'ampersand');
assert(!f('Software Engineer, AI Enablement'), 'negative wins');
assert(!f('AI Enablement Intern'), 'intern');
assert(f('AI Enablement Lead, Internal Tools'), 'Intern must not hit Internal');
assert(!f('Product Manager'), 'no positive');
assert.equal(htmlToText('&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;&lt;ul&gt;&lt;li&gt;One&lt;/li&gt;&lt;li&gt;Two&lt;/li&gt;&lt;/ul&gt;'), 'Hello & welcome\n\n- One\n- Two');
assert.equal(htmlToText('<p>A</p><p>B<br>C</p>'), 'A\n\nB\nC');
assert.equal(findPayInText('Range is $150,000 - $180,000 per year'), '$150,000 - $180,000');
assert.equal(findPayInText('pay $140K to $170K plus bonus'), '$140K to $170K');
assert.equal(findPayInText('no pay here, 401k'), '');
assert.deepEqual(detectApi({ careers_url: 'https://jobs.lever.co/aledade' }), { type: 'lever', slug: 'aledade' });
assert.deepEqual(detectApi({ careers_url: 'https://x', api: 'https://boards-api.greenhouse.io/v1/boards/reddit/jobs' }), { type: 'greenhouse', slug: 'reddit' });
assert.equal(findPayInText('$187,200-$300,300 Kapitus'), '$187,200-$300,300');
const c = collapseDuplicates([
  { company: 'A', title: 'CoS', text: 'same', location: 'Austin', url: 'u1' },
  { company: 'A', title: 'CoS', text: 'same', location: 'Dallas', url: 'u2' },
  { company: 'A', title: 'CoS', text: 'different', location: 'Miami', url: 'u3' },
]);
assert.equal(c.length, 2);
assert.equal(c[0].location, 'Austin; Dallas');
assert.deepEqual(c[0].otherUrls, ['u2']);
assert.equal(c[1].otherUrls, undefined);
console.log('jobs-bridge tests passed');
