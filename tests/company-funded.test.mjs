import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { localToday } from '../lib/local-today.mjs';

console.log('\nUtility - company-funded');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'company-funded.mjs')).href);

  const cases = [
    ['Prime Intellect raises $130M Series A', 'Prime Intellect'],
    ['Norm raises $120M', 'Norm'],
    ['Resolve AI raises $125M Series A', 'Resolve AI'],
    ['Cascade raises $3.5M', 'Cascade'],
    ['SambaNova raises $1B', 'SambaNova'],
    ['Anysphere raises $900M in funding', 'Anysphere'],
    ['AI coding startup Cursor maker Anysphere raises Series C funding', 'Anysphere'],
    ['AI logistics startup Augment, from Deliverr founder, raises $85M Series A', 'Augment'],
    ['Mira Murati’s AI startup Thinking Machines valued at $12B in early-stage funding', 'Thinking Machines'],
    ['OpenAI in talks to raise funding that would value AI startup at up to $340B', 'OpenAI'],
    ['AI-powered travel agency Fora hits unicorn status, raises $60M', 'Fora'],
    ['Airbnb-backed WeRoad raises $58M to take its group travel platform to the US', 'WeRoad'],
    ['Insurance startup Corgi reportedly raised more money at $4B — its third round in 8 weeks', 'Corgi'],
    ['AI chip startup Etched defies skeptics, hits $10.3B valuation from big-name investors', 'Etched'],
    ['Ex-DeepMind David Silver Raises $1.1B for AI Startup Ineffable', 'Ineffable'],
    ['Travis Kalanick&#8217;s robotics company raises $1.7B, led by a16z', ''],
    ['AI startup valuations raise bubble fears as funding surges', ''],
    ["Yann LeCun's AI startup raises $1B seed round", ''],
    ['Edtech platform raises $4.5M to help teach students how to vibe code', ''],
    ['Acme closes $25M Series A round - TechCrunch', 'Acme'],
    ['Ask HN: Who is hiring?', ''],
    // The words between the name and the verb are not part of the name.
    ['Lovable just raised $200M at a $1.8B valuation led by Accel', 'Lovable'],
    ['Shield AI Just Raised $2B and Doubled Its Valuation in a Year', 'Shield AI'],
    ['Acme has raised $40M', 'Acme'],
    ['Acme just reportedly raised $40M', 'Acme'],
    ['Acme in advanced talks to raise money', 'Acme'],
    ['AI startup Acme has just closed a $10M Series A', 'Acme'],
    ['Acme is now valued at $5B', 'Acme'],
    ['Anthropic nears deal to raise funding at $170B valuation', 'Anthropic'],
    ['Perplexity wrapping talks to raise $500M at $14B valuation', 'Perplexity'],
    ['OpenAI is reportedly trying to raise $100B at an $830B valuation', 'OpenAI'],
    ['Figure AI is in talks to raise $1.5B at 15x its last valuation', 'Figure AI'],
    ['Nvidia backs AI data center startup Nscale as it hits $14.6B valuation', 'Nscale'],
    ['Kalshi (YC W19) in talks to raise money at $65B valuation', 'Kalshi'],
    // The same words inside a name stay.
    ['Eat Just raises $200M', 'Eat Just'],
    ['Eat Just raised $200M', 'Eat Just'],
    ['Rent Now raised $5M', 'Rent Now'],
    ['Eat Just in talks to raise money', 'Eat Just'],
    ['Eat Just is in talks to raise money', 'Eat Just'],
    ['Eat Just plans to raise $200M', 'Eat Just'],
    ['Eat Just plans to raise prices, closes $50M round', 'Eat Just'],
    ['Acme just in talks to raise money', 'Acme'],
    ['Acme Just In Talks To Raise Money', 'Acme'],
    // A plan to raise something else is not a funding round.
    ['Netflix plans to raise prices', ''],
    ['Acme in union talks to raise wages', ''],
    ['Acme in advanced talks to raise wages', ''],
    ['Acme in talks to raise wages after $50M round', ''],
    ['Acme in advanced talks to raise wages as funding dries up', ''],
    ['Acme plans to raise prices as it closes $50M round', 'Acme'],
    ['Acme plans to raise prices to fund new round of hiring', ''],
    ['Acme plans to raise prices, says funding is tight', ''],
    ['Acme plans to raise $15 minimum wage', ''],
    ['Acme plans to raise $50 round-trip fares', ''],
    ['Acme plans to raise round-trip fares', ''],
    ['Acme plans to raise seed-stage funding', 'Acme'],
    ['Acme plans to raise $15 minimum wage after $50M funding round', ''],
    ['Acme in talks to raise $50,000 in pre-seed funding', 'Acme'],
    ['Acme in talks to raise $50,000', 'Acme'],
    ['Acme in talks to raise $50,000.', 'Acme'],
    ['Acme plans to raise $50,000. It sells anvils', 'Acme'],
    ['Acme plans to raise funding', 'Acme'],
    ['Acme plans to raise $25M Series A', 'Acme'],
    ['Acme in talks to raise Series A-1', 'Acme'],
    ['Acme in talks to raise Series C1', 'Acme'],
    ['Acme plans to raise $50,000 in Series A-1', 'Acme'],
    ['Acme in talks to raise as much as $2 billion', 'Acme'],
    ['Acme in talks to raise from Sequoia', 'Acme'],
    ['Acme hopes to raise $750,000', 'Acme'],
    ['Acme in talks to raise $750000', 'Acme'],
    ['Acme in talks to raise new, non-dilutive funding', 'Acme'],
    ['Acme in talks to raise on-chain funding', 'Acme'],
    ['Acme in talks to raise new, on-chain funding', 'Acme'],
    ['Acme in talks to raise up to about $50M', 'Acme'],
    ['Acme in talks to raise up to an estimated $50M', 'Acme'],
    ['Acme in advanced talks to raise wages, but funding remains tight', ''],
    ['Acme in advanced talks to raise wages. Funding remains tight', ''],
    ['Acme plans to raise $15. Funding remains tight', ''],
    // The end of a sentence can be inside a quote or a bracket.
    ...['."', ".'", '.\u201d', '.\u2019', '.)', '!"', '?")'].map((end) => [`Acme in talks to raise wages${end} Funding remains tight`, '']),
    ['Acme in talks to raise $50,000." It sells anvils', 'Acme'],
    ['Acme in talks to raise "growth" funding', 'Acme'],
    ['Acme in talks to raise Web3.0 funding', 'Acme'],
    ['Acme in talks to raise approx. $50M', 'Acme'],
    ['Acme in talks to raise U.S. funding', 'Acme'],
    ['Acme in talks to raise $50,000 from angel investors', 'Acme'],
    ['Acme plans to raise $50,000 salaries from Monday', ''],
  ];
  for (const [title, expected] of cases) {
    const got = mod.extractCompanyFromFundingTitle(title);
    if (got === expected) pass(`extractCompanyFromFundingTitle: ${title}`);
    else fail(`extractCompanyFromFundingTitle(${JSON.stringify(title)}) = ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
  }

  // One company, two headlines: one candidate with both sources.
  const lovable = mod.buildCandidates([
    { source: 'hn', title: 'Lovable raises a $200M Series A led by Accel', url: 'https://news.ycombinator.com/item?id=1', published_at: '2026-11-01T00:00:00Z' },
    { source: 'hn', title: 'Lovable just raised $200M led by Accel', url: 'https://news.ycombinator.com/item?id=2', published_at: '2026-11-02T00:00:00Z' },
  ], { now: new Date('2026-12-01T00:00:00Z') });
  if (lovable.length === 1 && lovable[0].company === 'Lovable' && lovable[0].funding.sources.length === 2) {
    pass('buildCandidates joins "Lovable just raised" with "Lovable raises"');
  } else {
    fail(`buildCandidates split one company: ${JSON.stringify(lovable.map((c) => [c.company, c.funding.sources.length]))}`);
  }

  const details = mod.extractFundingDetails('Acme closes $25M Series A round - TechCrunch');
  if (details.amount === '$25M' && details.round === 'Series A') {
    pass('extractFundingDetails reads amount and round');
  } else {
    fail(`extractFundingDetails returned ${JSON.stringify(details)}`);
  }

  // A valuation in the headline is not the amount raised, whichever comes first.
  const amounts = [
    ['Lovable reaches $1.8B valuation with $200M Series A raise', '$200M'],
    ['Fintech startup Ramp hits $60B valuation after $1.85B funding round', '$1.85B'],
    ['Acme, valued at $2 billion, raises $150 million Series C', '$150 million'],
    ['$2B-valued Acme raises $150M', '$150M'],
    ['Acme valuation leaps to $5B after $300M round', '$300M'],
    // No amount is stated, so none is reported.
    ['Vercel raises Series F at $9.3B valuation', ''],
    ['Temporal valued at $5B in Series D round led by A16Z', ''],
    ['Anthropic raises Series E at $61.5B post-money valuation', ''],
    ["CodeRabbit's new funding round values it at $550M", ''],
    ['Acme hits $1.25T valuation', ''],
    ['Anthropic eyes $1.4T IPO valuation', ''],
    ['Acme valued by Series A investors at $2B', ''],
    // The raised amount stays when the valuation follows it.
    ['OpenAI raises $110B on $730B pre-money valuation', '$110B'],
    ['Anthropic Raises $3.5B - Valued at 61.5 Billion', '$3.5B'],
    ['Acme raises $20M valued at $200M', '$20M'],
    // "value" with no price after it is an ordinary word.
    ['Value-based care startup Acme raises $40M', '$40M'],
    ['Acme gains in value, raises $50M', '$50M'],
    ['Value-based care startup Acme closes Series A at $20M', '$20M'],
    ['Value investing app Acme closes Series A at $20M', '$20M'],
    ['Acme valuation doubles thanks to $20M Series B', '$20M'],
    ['Acme valuation doubles as it raises up to $50M', '$50M'],
    ['Valuation doubles as Acme gets up to $50M Series B', '$50M'],
    ['Acme closes Series A, valuation raised to $2B after $200M funding', '$200M'],
    ['Acme valuation has been raised to $5B with $200M round', '$200M'],
    ['Acme closes Series A, valuation was recently raised to $2B after $200M funding', '$200M'],
    ['Acme raises Series A as valuation gets to $2B after $50M funding', '$50M'],
    ['Acme raises Series A as valuation doubles and funding is raised to $50M', '$50M'],
    // Revenue is not raised money.
    ['Acme valued at $2B, hits $100M ARR', ''],
    ['Acme at $1B valuation with $50M revenue', ''],
    ['Acme hits $100M in annual recurring revenue, raises $50M', '$50M'],
    ['Acme raises $20M revenue-based financing', '$20M'],
    ["Acme's ARR reaches $50M as it raises $20M Series A", '$20M'],
    ["Acme's ARR grows to $50M as it raises $20M Series A", '$20M'],
    ['Acme revenue has grown 3x to $50M, raises $20M Series A', '$20M'],
    ['Acme ARR passed $50M before $20M Series A', '$20M'],
    ["Acme's ARR grows 20% year-over-year to $50M as it raises $20M Series A", '$20M'],
    ["Acme's ARR nearly doubled to $50M as it raises Series A", ''],
    ['Acme revenue doubles as it closes up to $20M', '$20M'],
    ['Acme doubles revenue to $50M, raises $20M', '$20M'],
    ['Acme triples revenue and raises up to $20M', '$20M'],
    ['Acme raises Series A as revenue grows thanks to $20M investment', '$20M'],
    ['Acme raises Series A as revenue grows then announces funding of up to $20M', '$20M'],
    ['Acme raises Series A as revenue then grows to $50M', ''],
    ['Acme closes Series A as revenue has since grown to $50M', ''],
    ['Acme closes Series A after revenue stalled then went up to $50M', ''],
    ['Acme closes Series A as revenue grows since investors put in $20M', '$20M'],
    ['Acme raises Series A as revenue grows then nearly doubles to $50M', ''],
    ['Acme closes Series A as revenue grows then investors double the round to $20M', '$20M'],
    ['Acme closes Series A as revenue grows so investors double the round to $20M', '$20M'],
    ['Acme closes Series A as revenue grows since doubling the round to $20M', '$20M'],
    ['Acme closes Series A as revenue from financing grows to $50M', ''],
    ['Acme closes Series A as its ARR has then jumped past $50M', ''],
    // A period or comma after the figure ends its clause, and is not part of it.
    ['Acme raises $10,000,000. Valuation hits $100M', '$10,000,000'],
    ['Acme raises $10,000,000, valuation hits $100M', '$10,000,000'],
    // The unit is a whole word: "$10,500,000 before" is not "$10,500,000 b".
    ['Acme raises $10,500,000 before launch', '$10,500,000'],
  ];
  for (const [title, expected] of amounts) {
    const got = mod.extractFundingDetails(title).amount;
    if (got === expected) pass(`extractFundingDetails amount: ${title}`);
    else fail(`extractFundingDetails(${JSON.stringify(title)}).amount = ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
  }

  // The title and the body are separate fields: a body about revenue does not label the title's figure.
  const amountOf = (title, text) => mod.buildCandidates([
    { source: 'hacker_news', title, text, url: 'https://news.ycombinator.com/item?id=1', published_at: '2026-11-01T00:00:00Z' },
  ], { now: new Date('2026-12-01T00:00:00Z') })[0]?.amount;
  for (const [title, text, expected] of [
    ['Acme raises $20M', 'Revenue doubled last year.', '$20M'],
    ['Acme raises Series A', 'The $20M round follows $5M in revenue.', '$20M'],
    ['Acme raises Series A', 'It has $20M revenue.', ''],
  ]) {
    const got = amountOf(title, text);
    if (got === expected) pass(`buildCandidates amount: ${title} / ${text}`);
    else fail(`buildCandidates amount for ${JSON.stringify([title, text])} = ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
  }

  if (
    mod.matchesDomain('techcrunch.com', 'techcrunch.com') &&
    mod.matchesDomain('www.techcrunch.com', 'techcrunch.com') &&
    !mod.matchesDomain('techcrunch.com.attacker.net', 'techcrunch.com') &&
    !mod.matchesDomain('eviltechcrunch.com', 'techcrunch.com')
  ) {
    pass('matchesDomain accepts exact/subdomain hosts and rejects suffix spoofs');
  } else {
    fail('matchesDomain hostname policy regressed');
  }

  if (
    mod.sourceFromUrl('https://techcrunch.com/2026/acme') === 'techcrunch' &&
    mod.sourceFromUrl('https://techcrunch.com.attacker.net/2026/acme') === 'web' &&
    mod.sourceFromUrl('https://evil.example/path/techcrunch.com/story') === 'web'
  ) {
    pass('sourceFromUrl uses parsed hostnames, not URL substrings');
  } else {
    fail('sourceFromUrl accepted a spoofed hostname/path');
  }

  const techCrunchXml = `<?xml version="1.0"?><rss><channel>
    <item>
      <title><![CDATA[Prime Intellect raises $130M Series A]]></title>
      <link>https://techcrunch.com/2026/07/15/prime-intellect</link>
      <pubDate>Wed, 15 Jul 2026 12:00:00 +0000</pubDate>
      <category>Startups</category>
      <description><![CDATA[Prime Intellect raises new funding for distributed AI research.]]></description>
    </item>
  </channel></rss>`;
  const prNewswireXml = `<?xml version="1.0"?><rss><channel>
    <item>
      <title>New $120M Funding Round Announced for AI Compliance Platform</title>
      <link>https://www.prnewswire.com/news-releases/norm-funding</link>
      <pubDate>Tue, 14 Jul 2026 09:00:00 +0000</pubDate>
      <dc:contributor>Norm</dc:contributor>
      <description>Norm announced Series B financing.</description>
    </item>
  </channel></rss>`;
  const guardianXml = `<?xml version="1.0"?><rss><channel>
    <item>
      <title>Resolve AI raises $125M Series A as agentic tools boom</title>
      <link>https://www.theguardian.com/technology/2026/jul/13/resolve-ai</link>
      <pubDate>Mon, 13 Jul 2026 08:00:00 +0000</pubDate>
      <description>Resolve AI has secured funding for its enterprise product.</description>
    </item>
  </channel></rss>`;

  const rssItems = [
    ...mod.parseRssItems(techCrunchXml, { source: 'techcrunch' }),
    ...mod.parseRssItems(prNewswireXml, { source: 'prnewswire' }),
    ...mod.parseRssItems(guardianXml, { source: 'guardian' }),
  ];
  if (rssItems.length === 3 && rssItems.every((item) => item.observedDate?.value?.startsWith('2026-07'))) {
    pass('parseRssItems reads TechCrunch, PRNewswire, and Guardian-style XML');
  } else {
    fail(`parseRssItems returned ${JSON.stringify(rssItems)}`);
  }

  const spoofedXml = `<?xml version="1.0"?><rss><channel>
    <item>
      <title>SpoofCo raises $50M Series A</title>
      <link>https://techcrunch.com.attacker.net/spoof</link>
      <pubDate>Wed, 15 Jul 2026 12:00:00 +0000</pubDate>
      <description>SpoofCo raises funding.</description>
    </item>
  </channel></rss>`;
  const spoofedItem = mod.parseRssItems(spoofedXml, { source: 'techcrunch' })[0];
  if (spoofedItem?.source === 'techcrunch' && spoofedItem.url === '') {
    pass('parseRssItems strips spoofed evidence URLs while preserving source context');
  } else {
    fail(`spoofed RSS URL was not stripped: ${JSON.stringify(spoofedItem)}`);
  }

  const rssCandidates = mod.buildCandidates(rssItems, { now: new Date('2026-07-20T00:00:00Z'), months: 3, limit: 10 });
  const rssNames = rssCandidates.map((c) => c.company);
  if (rssNames.includes('Prime Intellect') && rssNames.includes('Norm') && rssNames.includes('Resolve AI')) {
    pass('buildCandidates turns RSS funding items into candidates, including PRNewswire contributor company');
  } else {
    fail(`buildCandidates missed RSS candidates: ${JSON.stringify(rssNames)}`);
  }

  const authorFallbackItems = [
    {
      source: 'techcrunch',
      title: 'ServiceNow bets $40 million on Indian banking software specialist to expand its financial services push',
      url: 'https://techcrunch.com/servicenow-businessnext',
      observedDate: { value: '2026-07-22', precision: 'day', date: new Date('2026-07-22T00:00:00Z') },
      text: 'Businessnext funding story.',
      categories: [],
      source_company: 'Jagmeet Singh',
    },
  ];
  const authorFallbackCandidates = mod.buildCandidates(authorFallbackItems, { now: new Date('2026-07-23T00:00:00Z'), months: 3, limit: 10 });
  if (authorFallbackCandidates.length === 0) {
    pass('buildCandidates does not treat publisher authors as company fallback outside PRNewswire');
  } else {
    fail(`author fallback accepted as company: ${JSON.stringify(authorFallbackCandidates)}`);
  }

  const negativeItems = [
    ['techcrunch', 'Alpha Ventures raises $500M fund for AI startups'],
    ['guardian', 'Acme acquires Beta after earlier funding talks'],
    ['prnewswire', 'MegaCorp announces quarterly earnings and financial results'],
    ['prnewswire', 'Foundation awards $5M scholarships and grants'],
    ['techcrunch', 'How to raise seed funding in a difficult market'],
    // The `cuts N%` exclusion sits in a group that used to close with \b, which
    // can never match after "%" — so layoff headlines that also mention a raise
    // were surfaced as funding leads.
    ['techcrunch', 'Acme raises $40M Series A, then cuts 30% of staff'],
    ['techcrunch', 'Beta Corp raises $25M seed and cuts 15% of its workforce'],
    // #2404 fixed one spelling of that headline. These reach the reader with
    // the same harm — apply to a company that just announced job losses —
    // and were still surfaced: a space before the percent, a count with no
    // percent at all, and a different verb entirely.
    ['techcrunch', 'Gamma raises $40M Series A, then cuts 30 % of staff'],
    ['techcrunch', 'Delta raises $40M Series A, then cuts 1,200 jobs'],
    ['techcrunch', 'Epsilon raises $40M Series A and lays off 300 employees'],
    ['techcrunch', 'Zeta raises $18M Series A after job cuts'],
    ['prnewswire', 'Eta Corp raises $30M and sheds 90 roles'],
    ['guardian', 'Theta raises $12M seed amid a workforce reduction'],
    // Plural: the singular-only form let this straight through (CodeRabbit).
    ['guardian', 'Iota raises $12M seed amid workforce reductions'],
    ['techcrunch', 'Mu Corp raises $20M then cuts 25% of the workforce'],
  ].map(([source, title], idx) => ({
    source,
    title,
    url: `https://example.test/${idx}`,
    observedDate: { value: '2026-07-10', precision: 'day', date: new Date('2026-07-10T00:00:00Z') },
    text: title,
    categories: [],
  }));
  const negativeCandidates = mod.buildCandidates(negativeItems, { now: new Date('2026-07-20T00:00:00Z'), months: 3, limit: 10 });
  if (negativeCandidates.length === 0) {
    pass('buildCandidates rejects funds, acquisitions, earnings, scholarships, grants, generic advice, and every layoff spelling');
  } else {
    fail(`buildCandidates accepted negative items: ${JSON.stringify(negativeCandidates)}`);
  }

  // The grant/award exclusion ran over the whole body, and \b matches at the
  // hyphen of "award-winning", so a priced round was dropped over one
  // adjective or a passing mention of an earlier grant.
  const grantMentionItems = [
    ['prnewswire', 'Lumen Health raises $25M Series A', 'Lumen Health, the award-winning clinical documentation platform, today announced a $25 million Series A.'],
    ['techcrunch', 'Northwind raises $40M Series B', 'Northwind, which received a SBIR grant last year, raised a $40M Series B led by Accel.'],
    ['techcrunch', 'Orbital raises $30M Series A', 'Orbital raised a $30M Series A led by Sequoia.'],
  ].map(([source, title, body], idx) => ({
    source,
    title,
    url: `https://example.test/grant-mention-${idx}`,
    observedDate: { value: '2026-12-14', precision: 'day', date: new Date('2026-12-14T00:00:00Z') },
    text: `${title} ${body}`,
    categories: [],
  }));
  const grantMentionCandidates = mod.buildCandidates(grantMentionItems, { now: new Date('2026-12-28T00:00:00Z'), months: 3, limit: 10 });
  const grantMentionCompanies = grantMentionCandidates.map((c) => c.company).sort();
  if (JSON.stringify(grantMentionCompanies) === JSON.stringify(['Lumen Health', 'Northwind', 'Orbital'])) {
    pass('buildCandidates keeps priced rounds whose body says award-winning or mentions an earlier grant');
  } else {
    fail(`buildCandidates dropped priced rounds over a grant/award mention: ${JSON.stringify(grantMentionCompanies)}`);
  }

  // Without a priced round in the title, the body still decides: this is a grant.
  const grantBodyItems = [{
    source: 'prnewswire',
    title: 'Acme Robotics secures $2M from the National Science Foundation',
    url: 'https://example.test/grant-body',
    observedDate: { value: '2026-12-14', precision: 'day', date: new Date('2026-12-14T00:00:00Z') },
    text: 'Acme Robotics secures $2M from the National Science Foundation The SBIR grant funds a pilot.',
    categories: [],
  }];
  const grantBodyCandidates = mod.buildCandidates(grantBodyItems, { now: new Date('2026-12-28T00:00:00Z'), months: 3, limit: 10 });
  if (grantBodyCandidates.length === 0) {
    pass('buildCandidates still drops a grant described in the body when the title names no round');
  } else {
    fail(`buildCandidates accepted a grant item: ${JSON.stringify(grantBodyCandidates)}`);
  }

  // The count form requires a workforce noun on purpose. A company cutting
  // cloud spend while raising is a normal funding lead, and excluding it would
  // trade one false positive for a lost opportunity.
  const costCutting = [
    ['techcrunch', 'Nu raises $40M Series A and cuts 1,200 tonnes of CO2'],
    ['techcrunch', 'Kappa raises $25M Seed to hire 50 engineers'],
    // The percent form is scoped to workforce nouns too, so a percentage
    // reduction of something else is still a lead. Before this PR the
    // percent alternative had no such requirement and dropped both.
    ['techcrunch', 'Xi raises $40M Series A, cuts 30% of cloud costs'],
    ['techcrunch', 'Omicron raises $40M Series A and cuts 30 % of CO2 emissions'],
  ].map(([source, title], idx) => ({
    source,
    title,
    url: `https://example.test/cost-${idx}`,
    observedDate: { value: '2026-07-10', precision: 'day', date: new Date('2026-07-10T00:00:00Z') },
    text: title,
    categories: [],
  }));
  const costCuttingCandidates = mod.buildCandidates(costCutting, { now: new Date('2026-07-20T00:00:00Z'), months: 3, limit: 10 });
  if (costCuttingCandidates.length === 4) {
    pass('a reduction of something other than staff is still a funding lead, count or percent — the exclusion is not a blanket "cuts" ban');
  } else {
    fail(`cost-cutting/hiring headlines were dropped: kept ${JSON.stringify(costCuttingCandidates.map((c) => c.company))}`);
  }

  const mixedDates = [
    ['techcrunch', 'OldCo raises $20M Series A', '2025-12-15'],
    ['techcrunch', 'Cascade raises $3.5M', '2026-05-01'],
    ['guardian', 'SambaNova raises $1B', '2026-07-18'],
    ['prnewswire', 'Prime Intellect raises $130M Series A', '2026-07-20'],
  ].map(([source, title, date]) => ({
    source,
    title,
    url: `https://example.test/${title.split(' ')[0].toLowerCase()}`,
    observedDate: { value: date, precision: 'day', date: new Date(`${date}T00:00:00Z`) },
    text: title,
    categories: [],
  }));
  const recentSorted = mod.buildCandidates(mixedDates, { now: new Date('2026-07-20T00:00:00Z'), months: 3, limit: 10 });
  const recentNames = recentSorted.map((c) => c.company);
  if (recentNames.join(',') === 'Prime Intellect,SambaNova,Cascade') {
    pass('buildCandidates defaults to newest funding date first and excludes stale items');
  } else {
    fail(`date sort/window returned ${JSON.stringify(recentNames)}`);
  }
  const extendedWindow = mod.buildCandidates(mixedDates, { now: new Date('2026-07-20T00:00:00Z'), months: 8, limit: 10 });
  if (extendedWindow.map((c) => c.company).includes('OldCo')) {
    pass('buildCandidates includes older funding only when --months allows it');
  } else {
    fail(`extended window excluded OldCo: ${JSON.stringify(extendedWindow.map((c) => c.company))}`);
  }

  const monthEnd = mod.buildCandidates([{
    source: 'techcrunch',
    title: 'Acme raises $25M Series A',
    url: 'https://techcrunch.com/acme',
    observedDate: { value: '2026-03-01', precision: 'day', date: new Date('2026-03-01T00:00:00Z') },
    text: 'Acme raises funding.',
    categories: [],
  }], { now: new Date('2026-05-31T00:00:00Z'), months: 3, limit: 10 });
  if (monthEnd[0]?.company === 'Acme') {
    pass('buildCandidates counts a 3-month window from May 31 back to Feb 28, not past March 1');
  } else {
    fail(`month-end window dropped a 2026-03-01 item: ${JSON.stringify(monthEnd)}`);
  }

  const currentYearInferred = mod.buildCandidates([{
    source: 'hacker_news',
    title: 'Acme raises $25M Series A in 2026',
    url: 'https://news.ycombinator.com/item?id=77',
    observedDate: null,
    text: 'Acme raises funding.',
    categories: [],
  }], { now: new Date('2026-07-20T00:00:00Z'), months: 3, limit: 10 });
  if (currentYearInferred[0]?.company === 'Acme' && currentYearInferred[0]?.funding.sources[0]?.observed_date === '2026') {
    pass('buildCandidates keeps current-year inferred dates inside the recent window');
  } else {
    fail(`current-year inferred date was treated as stale: ${JSON.stringify(currentYearInferred)}`);
  }

  const duplicateEvidence = mod.buildCandidates([
    {
      source: 'techcrunch',
      title: 'Acme raises $25M Series A',
      url: 'https://techcrunch.com/acme',
      observedDate: { value: '2026-07-19', precision: 'day', date: new Date('2026-07-19T00:00:00Z') },
      text: 'Acme raises funding.',
      categories: [],
    },
    {
      source: 'techcrunch',
      title: 'Acme raises $25M Series A',
      url: 'https://techcrunch.com/acme',
      observedDate: { value: '2026-07-19', precision: 'day', date: new Date('2026-07-19T00:00:00Z') },
      text: 'Acme raises funding.',
      categories: [],
    },
  ], { now: new Date('2026-07-20T00:00:00Z'), months: 3, limit: 10 });
  if (duplicateEvidence[0]?.funding.sources.length === 1 && duplicateEvidence[0]?.discovery_score === 103) {
    pass('buildCandidates deduplicates repeated feed evidence without inflating score');
  } else {
    fail(`duplicate evidence handling regressed: ${JSON.stringify(duplicateEvidence)}`);
  }

  const encodedXml = `<?xml version="1.0"?><rss><channel>
    <item>
      <title>Acme raises $25M Series A &amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;</title>
      <link>https://techcrunch.com/acme</link>
      <pubDate>Wed, 15 Jul 2026 12:00:00 +0000</pubDate>
      <description>Acme raises funding with &lt;/script &gt; text in the feed.</description>
    </item>
  </channel></rss>`;
  const encodedCandidate = mod.buildCandidates(mod.parseRssItems(encodedXml, { source: 'techcrunch' }), {
    now: new Date('2026-07-20T00:00:00Z'),
    months: 3,
    limit: 10,
  })[0];
  const encodedReport = mod.renderReport({
    generated_at: '2026-07-20',
    window_months: 3,
    sort: 'date',
    sources: ['techcrunch'],
    diagnostics: [{ source: 'techcrunch', status: 'ok', fetched_items: 1, funding_like_items: 1, candidate_count: 1, errors: [] }],
    companies: [encodedCandidate],
  });
  if (encodedReport.includes('&amp;lt;script&amp;gt;') && !encodedReport.includes('<script>') && !encodedReport.includes('</script >')) {
    pass('renderReport does not double-decode or emit executable-looking feed markup');
  } else {
    fail(`unsafe report escaping: ${encodedReport}`);
  }

  const markdownReport = mod.renderReport({
    generated_at: '2026-07-20',
    window_months: 3,
    sort: 'date',
    sources: ['techcrunch'],
    diagnostics: [{ source: 'techcrunch', status: 'ok', fetched_items: 1, funding_like_items: 1, candidate_count: 1, errors: ['bad | value \\ test [x]'] }],
    companies: [{
      company: 'Pipe | Co \\ [x]',
      amount: '$25M',
      round: 'Series A',
      funding: {
        status: 'recent_funding',
        confidence: 'high',
        sources: [{ source: 'techcrunch', title: 'Pipe | Co \\ [x] raises $25M', url: 'https://techcrunch.com/path', observed_date: '2026-07-20' }],
      },
      discovery_score: 1,
      suggested_action: 'review_company_manually',
    }],
  });
  if (markdownReport.includes('Pipe \\| Co \\\\ \\[x\\]') && markdownReport.includes('bad \\| value \\\\ test \\[x\\]')) {
    pass('renderReport escapes Markdown table/control characters');
  } else {
    fail(`Markdown escaping regressed: ${markdownReport}`);
  }

  const originalFetch = globalThis.fetch;
  const seenFetchOptions = [];
  globalThis.fetch = async (url, options) => {
    seenFetchOptions.push({ url, options });
    if (seenFetchOptions.length === 1) {
      const redirect = new Response('', {
        status: 302,
        headers: { location: 'https://techcrunch.com/final-feed/' },
      });
      Object.defineProperty(redirect, 'url', { value: String(url) });
      return redirect;
    }
    const res = new Response(`<?xml version="1.0"?><rss><channel>
        <item>
          <title>Acme raises $25M Series A</title>
          <link>https://techcrunch.com/acme</link>
          <pubDate>Wed, 15 Jul 2026 12:00:00 +0000</pubDate>
          <description>Acme raises funding.</description>
        </item>
      </channel></rss>`, {
      status: 200,
      headers: { 'content-type': 'application/rss+xml' },
    });
    Object.defineProperty(res, 'url', { value: String(url).replace('/feed/', '/final-feed/') });
    return res;
  };
  try {
    const now = new Date('2026-07-20T00:00:00Z');
    const result = await mod.discoverFundedCompanies({
      dryRun: true,
      sources: ['techcrunch'],
      months: 3,
      limit: 5,
      now,
    });
    if (
      result.companies[0]?.company === 'Acme' &&
      // Dated with the day where the user is; local-time-stamps.test.mjs pins it.
      result.generated_at === localToday(now) &&
      seenFetchOptions.every((call) => call.options?.redirect === 'manual') &&
      String(seenFetchOptions[0]?.url) === 'https://techcrunch.com/feed/' &&
      seenFetchOptions.some((call) => String(call.url) === 'https://techcrunch.com/final-feed/')
    ) {
      pass('discoverFundedCompanies follows structured-source redirects after validating each hop');
    } else {
      fail(`structured fetch behavior wrong: ${JSON.stringify({ result, seenFetchOptions })}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Opt-in source: siliconangle is accepted by --sources, is fetched only when
  // requested, and is not part of the default set.
  {
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      const host = new URL(String(url)).hostname;
      const item = host === 'siliconangle.com' || host.endsWith('.siliconangle.com')
        ? ['Gamma raises $12M Seed', 'https://siliconangle.com/2026/07/14/gamma']
        : null;
      const body = item
        ? `<?xml version="1.0"?><rss><channel><item><title>${item[0]}</title><link>${item[1]}</link><pubDate>Wed, 15 Jul 2026 12:00:00 +0000</pubDate><description>${item[0]}.</description></item></channel></rss>`
        : '<?xml version="1.0"?><rss><channel></channel></rss>';
      const res = new Response(body, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
      Object.defineProperty(res, 'url', { value: String(url) });
      return res;
    };
    try {
      const optIn = await mod.discoverFundedCompanies({ dryRun: true, sources: ['siliconangle'], months: 3, limit: 5, now: new Date('2026-07-20T00:00:00Z') });
      const names = optIn.companies.map((c) => c.company).sort().join(',');
      const fetched = urls.some((u) => { const x = new URL(u); return (x.hostname === 'siliconangle.com' || x.hostname.endsWith('.siliconangle.com')) && x.pathname.startsWith('/feed'); });
      if (names === 'Gamma' && fetched) pass('discoverFundedCompanies reads the opt-in siliconangle feed when asked');
      else fail(`opt-in sources wrong: companies=${names} urls=${JSON.stringify(urls)}`);

      urls.length = 0;
      await mod.discoverFundedCompanies({ dryRun: true, months: 3, limit: 5, now: new Date('2026-07-20T00:00:00Z') });
      if (urls.length > 0 && !urls.some((u) => { const h = new URL(u).hostname; return h === 'siliconangle.com' || h.endsWith('.siliconangle.com'); })) pass('the default sources do not fetch the opt-in feeds');
      else fail(`default run touched opt-in feeds or fetched nothing: ${JSON.stringify(urls)}`);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  globalThis.fetch = async (url, options) => {
    const res = new Response('', {
      status: 302,
      headers: { location: 'https://techcrunch.com.attacker.net/feed/' },
    });
    Object.defineProperty(res, 'url', { value: String(url) });
    return res;
  };
  try {
    const result = await mod.discoverFundedCompanies({
      dryRun: true,
      sources: ['techcrunch'],
      months: 3,
      limit: 5,
    });
    const diag = result.diagnostics.find((d) => d.source === 'techcrunch');
    if (diag?.status === 'error' && diag.errors.some((err) => err.includes('untrusted final source URL')) && result.companies.length === 0) {
      pass('discoverFundedCompanies rejects redirects to untrusted final source hosts');
    } else {
      fail(`untrusted final redirect was accepted: ${JSON.stringify(result)}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }

  const internalRedirectUrls = [];
  globalThis.fetch = async (url, options) => {
    internalRedirectUrls.push(String(url));
    const res = new Response('', {
      status: 302,
      headers: { location: 'https://127.0.0.1/feed/' },
    });
    Object.defineProperty(res, 'url', { value: String(url) });
    return res;
  };
  try {
    const result = await mod.discoverFundedCompanies({
      dryRun: true,
      sources: ['techcrunch'],
      months: 3,
      limit: 5,
    });
    const diag = result.diagnostics.find((d) => d.source === 'techcrunch');
    if (
      diag?.status === 'error' &&
      diag.errors.some((err) => err.includes('internal redirect target rejected')) &&
      result.companies.length === 0 &&
      !internalRedirectUrls.includes('https://127.0.0.1/feed/')
    ) {
      pass('discoverFundedCompanies rejects redirects to internal targets before following');
    } else {
      fail(`internal redirect was accepted: ${JSON.stringify({ result, internalRedirectUrls })}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }

  // A fixed `now`: the Hacker News query cutoff and the candidate window are
  // both measured back from it.
  const hnNow = new Date('2026-07-20T00:00:00Z');
  const hnCutoff = Math.floor(hnNow.getTime() / 1000) - 3 * 31 * 24 * 60 * 60;
  const hnRequestUrls = [];
  globalThis.fetch = async (url, options) => {
    hnRequestUrls.push(String(url));
    const res = new Response(JSON.stringify({
      hits: [
        {
          title: 'Acme raises $25M Series A',
          url: '',
          objectID: '123',
          created_at: '2026-07-18T10:00:00.000Z',
          story_text: 'Acme raises funding.',
        },
        {
          title: 'Beta raises $30M Series B',
          url: 'https://techcrunch.com/beta',
          objectID: '124',
          created_at: '2026-07-19T10:00:00.000Z',
          story_text: 'Beta raises funding.',
        },
      ],
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    Object.defineProperty(res, 'url', { value: String(url) });
    return res;
  };
  try {
    const result = await mod.discoverFundedCompanies({
      dryRun: true,
      sources: ['hn'],
      months: 3,
      limit: 5,
      now: hnNow,
    });
    if (hnRequestUrls.length > 0 && hnRequestUrls.every((url) => url.includes(`numericFilters=created_at_i>${hnCutoff}`))) {
      pass('discoverFundedCompanies measures the Hacker News created_at_i cutoff from opts.now');
    } else {
      fail(`Hacker News cutoff not taken from opts.now (expected ${hnCutoff}): ${JSON.stringify(hnRequestUrls)}`);
    }
    const acme = result.companies.find((c) => c.company === 'Acme');
    const beta = result.companies.find((c) => c.company === 'Beta');
    const acmeEvidence = acme?.funding.sources[0];
    const betaEvidence = beta?.funding.sources[0];
    const diag = result.diagnostics.find((d) => d.source === 'hn');
    if (
      acmeEvidence?.source === 'hacker_news' &&
      acmeEvidence?.url === 'https://news.ycombinator.com/item?id=123' &&
      betaEvidence?.source === 'hacker_news' &&
      betaEvidence?.url === 'https://techcrunch.com/beta' &&
      diag?.candidate_count === 2
    ) {
      pass('discoverFundedCompanies handles Hacker News JSON with fallback and direct article URLs');
    } else {
      fail(`Hacker News discovery path regressed: ${JSON.stringify(result)}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = async () => new Response('<html><title>Access denied</title><body>Verify you are human</body></html>', {
    status: 403,
    headers: { 'content-type': 'text/html' },
  });
  try {
    const result = await mod.discoverFundedCompanies({
      dryRun: true,
      sources: ['techcrunch'],
      months: 3,
      limit: 5,
    });
    const diag = result.diagnostics.find((d) => d.source === 'techcrunch');
    if (diag?.status === 'blocked' && diag.blocked && diag.errors.length > 0 && result.companies.length === 0) {
      pass('discoverFundedCompanies reports blocked/challenge pages in diagnostics');
    } else {
      fail(`blocked diagnostics missing: ${JSON.stringify(result)}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
} catch (err) {
  fail(`company-funded test crashed: ${err.stack || err.message}`);
}
