/**
 * tests/pay-bands.test.mjs: per-location pay bands in advertised_comp.
 *
 * A posting that lists one range per city, state or zone was unparseable, so
 * salary-gap.mjs left it out of the gap. The range used is now the band for
 * the candidate's own location; with no band for that location the amount
 * stays unparseable and the bands are listed. Fictional postings only.
 *
 * Run: node test-all.mjs --only pay-bands
 */
import { pass, fail } from './helpers.mjs';
import { homePlace, locationBanded, parsePayBands, pickPayBand } from '../lib/pay-bands.mjs';
import { reportToObservation, fold } from '../salary-gap.mjs';

console.log('\npay-bands: per-location pay ranges');

const check = (cond, msg) => (cond ? pass(msg) : fail(msg));
const show = (v) => JSON.stringify(v);

const SPRINGFIELD = homePlace('Springfield, IL');
const PEORIA = homePlace('Peoria, IL');
const AUSTIN = homePlace('Austin, TX');
check(show(homePlace('Austin, tx')) === show(AUSTIN), 'homePlace reads a lower-case state code');
// In a label, lower-case "me" and "ok" are words.
check(parsePayBands('Head office, 12 Main St, me: $150,000 - $170,000; ok: $180,000 - $205,000').every((b) => b.places.length === 0),
  'a lower-case word in a label is not a state');

check(show(SPRINGFIELD) === show({ city: 'Springfield', state: 'IL' }), 'homePlace reads "City, ST"');
check(show(homePlace('Illinois')) === show({ state: 'IL' }), 'homePlace reads a state name');
check(homePlace('Remote') === null && homePlace('') === null && homePlace(null) === null, 'homePlace: no US place is null');

// City labels before each range.
const CITY = 'Springfield, IL: $150,000 - $170,000; Albany, NY: $160,000 - $180,000; New York, NY: $180,000 - $205,000';
{
  const bands = parsePayBands(CITY);
  check(bands.length === 3, `three city bands (got ${bands.length})`);
  check(bands.map((b) => b.label).join(' | ') === 'Springfield, IL | Albany, NY | New York, NY', `labels kept (got ${bands.map((b) => b.label).join(' | ')})`);
  const pick = pickPayBand(bands, SPRINGFIELD);
  check(pick && pick.min === 150000 && pick.max === 170000 && pick.matchedBy === 'city', `same city wins (got ${show(pick)})`);
  check(pickPayBand(bands, PEORIA) === null, 'a different city in a listed state is no match: no guess');
  check(pickPayBand(bands, null) === null, 'no home location: no pick');
}

// State tiers and an all-other tier.
const STATES = 'CA, WA, NY: $185,000 - $245,000; all other U.S. states: $164,000 - $224,000';
{
  const bands = parsePayBands(STATES);
  check(bands.length === 2, 'state tiers: 2 bands');
  const wa = pickPayBand(bands, homePlace('Tacoma, WA'));
  check(wa && wa.min === 185000 && wa.matchedBy === 'state', `a WA home gets the CA/WA/NY band (got ${show(wa)})`);
  const il = pickPayBand(bands, SPRINGFIELD);
  check(il && il.min === 164000 && il.max === 224000 && il.matchedBy === 'other', `an unlisted state falls to the all-other tier (got ${show(il)})`);
}

// State names, a closed parenthesis before the range, and a bare tier after it.
{
  const bands = parsePayBands('Illinois residents: $120,000 - $140,000; Colorado residents: $110,000 - $130,000');
  const pick = pickPayBand(bands, PEORIA);
  check(pick && pick.min === 120000 && pick.matchedBy === 'state', `"Illinois residents" matches an IL home (got ${show(pick)})`);
  const paren = parsePayBands('Pay range (New York, NY) per year: $140,000 - $160,000; Pay range (all other U.S. states) per year: $115,000 - $135,000');
  const other = pickPayBand(paren, AUSTIN);
  check(other && other.min === 115000 && other.label === 'all other U.S. states', `closed parenthesis in a label (got ${show(other)})`);
  const bare = parsePayBands('$72,000 to $118,000 national; $85,000 to $135,000 California');
  check(bare.map((b) => b.label).join(' | ') === 'national | California', `bare labels after the range (got ${bare.map((b) => b.label).join(' | ')})`);
  check(pickPayBand(bare, AUSTIN)?.min === 72000, 'a bare national tier serves an unlisted state');
}

// Codes that are also words, and cities named like a state.
{
  const codes = parsePayBands('WA, OR, CA: $150,000 - $170,000; IN, OH: $120,000 - $140,000');
  check(pickPayBand(codes, homePlace('Salem, OR'))?.min === 150000, 'OR is Oregon in a list of codes');
  check(pickPayBand(codes, homePlace('Gary, IN'))?.min === 120000, 'IN is Indiana in a list of codes');
  check(show(homePlace('Gary, IN')) === show({ city: 'Gary', state: 'IN' }), 'homePlace keeps an Indiana city');
  check(show(homePlace('New York, NY')) === show({ city: 'New York', state: 'NY' }), 'New York, NY is a city');
  check(show(homePlace('Washington, DC')) === show({ city: 'Washington', state: 'DC' }), 'Washington, DC is not Washington state');
  check(pickPayBand(parsePayBands(CITY), homePlace('Buffalo, NY')) === null, 'a New York, NY band is not the state band');
  check(pickPayBand(parsePayBands('NY and IL: $120,000 - $140,000; TX or CO: $110,000 - $130,000'), AUSTIN)?.min === 110000, 'lower-case "or" still separates places');
}

// A place the label excludes, and a tier limited to a place.
{
  const except = parsePayBands('All locations except CA: $120,000 - $140,000; CA: $150,000 - $170,000');
  check(pickPayBand(except, homePlace('Fresno, CA'))?.min === 150000, 'an excluded state does not match its own exclusion');
  const outside = parsePayBands('Remote outside of California: $120,000 - $140,000; CA: $150,000 - $170,000');
  check(pickPayBand(outside, homePlace('Fresno, CA'))?.min === 150000 && pickPayBand(outside, AUSTIN)?.min === 120000, '"outside of" serves every other state');
  const only = parsePayBands('Remote (California): $150,000 - $170,000; New York: $160,000 - $180,000');
  check(pickPayBand(only, AUSTIN) === null, 'a remote tier limited to a state is no match elsewhere');
  const others = parsePayBands('$150,000 - $170,000 (Springfield, IL and others); $160,000 - $180,000 (New York, NY)');
  check(pickPayBand(others, AUSTIN)?.min === 150000, '"and others" still serves an unlisted place');
}

// Zone labels with no place the parser can match: no guess.
{
  const bands = parsePayBands('Zone 1: $104,000 - $130,000; Zone 2: $93,000 - $113,000');
  check(bands.length === 2 && locationBanded(bands), 'zone labels count as location bands');
  check(pickPayBand(bands, SPRINGFIELD) === null, 'zones with no matching place: no pick');
}

// Unchanged: one range, per-level bands, hourly pay.
{
  check(!locationBanded(parsePayBands('$150,000 - $200,000')), 'single range: not location-banded');
  check(!locationBanded(parsePayBands('$63,000 - $83,000 (Analyst I); $75,000 - $95,000 (Analyst II)')), 'per-level bands: not location-banded');
  check(parsePayBands('Springfield, IL: $50 - $60 per hour; New York, NY: $65 - $75 per hour').length === 0, 'hourly bands are not annual pay: none');
  check(parsePayBands('').length === 0 && parsePayBands(null).length === 0, 'empty text: no bands');
}

// A home or a label too vague to tell which band applies: no guess.
{
  const CA = homePlace('California');
  const city = parsePayBands('San Francisco, CA: $180,000 - $200,000; All other locations: $150,000 - $160,000');
  check(pickPayBand(city, CA) === null, `a state-only home may be in the listed city (got ${show(pickPayBand(city, CA))})`);
  check(pickPayBand(city, homePlace('Fresno, CA'))?.min === 150000 && pickPayBand(city, homePlace('Illinois'))?.min === 150000,
    'another city, or a state with no listed city, keeps the all-other tier');
  const except = parsePayBands('CA except San Francisco, CA: $120,000 - $140,000; All other locations: $150,000 - $170,000');
  check(pickPayBand(except, CA) === null, 'a state-only home may be in the excluded city');
  const bare = parsePayBands('San Francisco: $180,000 - $200,000; All other locations: $150,000 - $160,000');
  check(pickPayBand(bare, homePlace('San Francisco, CA')) === null, `a label with no readable place may be the home city (got ${show(pickPayBand(bare, homePlace('San Francisco, CA')))})`);
  const scaled = parsePayBands('Springfield, IL: $150 - $170; All other locations: $130 - $140 (in thousands)');
  check(pickPayBand(scaled, SPRINGFIELD) === null, `amounts stated in thousands are not read unscaled (got ${show(pickPayBand(scaled, SPRINGFIELD))})`);
}

// salary-gap.mjs reads the home band from a report's advertised_comp.
const report = (comp) => [
  '# Eval: Example Co - Data Engineer',
  '',
  '## Machine Summary',
  '',
  '```yaml',
  'company: "Example Co"',
  'role: "Data Engineer"',
  `advertised_comp: "${comp}"`,
  '```',
  '',
].join('\n');
// Review findings: currency codes and M suffixes, restrictions, home parsing, exclusions.
{
  const codes = parsePayBands('Springfield, IL: USD 150,000 - USD 170,000; All other locations: USD 130,000 - USD 140,000');
  check(codes.length === 2 && codes[0].min === 150000 && codes[0].max === 170000, `ISO codes on both bounds (got ${show(codes)})`);
  const millions = parsePayBands('$1.2M - $1.5M (Springfield, IL); $180,000 - $205,000 (All other locations)');
  check(millions.length === 2 && millions[0].min === 1200000, `M suffix bands are kept (got ${show(millions)})`);
  const only = parsePayBands('Remote (California only): $150k-$170k; New York: $160k-$180k');
  check(pickPayBand(only, AUSTIN) === null, `"California only" is not open to other states (got ${show(pickPayBand(only, AUSTIN))})`);
  const wash = homePlace('Washington, PA');
  check(wash?.state === 'PA' && wash.city === 'Washington', `homePlace: a City, ST pair is one place (got ${show(wash)})`);
  const open = parsePayBands('All locations except CA: $120k-$140k; CA: $150k-$170k');
  check(pickPayBand(open, null) === null, 'unknown home: no band');
  const ex = parsePayBands('CA except San Francisco, CA: $120k-$140k; All other locations: $150k-$170k');
  const sf = pickPayBand(ex, homePlace('San Francisco, CA'));
  check(sf?.min === 150000, `an excluded city does not take the state band (got ${show(sf)})`);
  check(pickPayBand(ex, homePlace('Fresno, CA'))?.min === 120000, 'other cities in the state keep the state band');
  const hourly = reportToObservation(report('$50 - $60 (Springfield, IL) per hour; $65 - $75 (New York, NY) per hour USD'), '005', '2026-11-01', SPRINGFIELD).observation;
  check(hourly.parsed === null, `hourly pay is never read as a band (got ${show(hourly.parsed)})`);
}

{
  const hit = reportToObservation(report(CITY), '001', '2026-11-01', SPRINGFIELD).observation;
  check(hit.parsed && hit.parsed.min === 150000 && hit.parsed.max === 170000 && hit.parsed.mid === 160000, `report: home band parsed (got ${show(hit.parsed)})`);
  check(hit.note.endsWith('band: Springfield, IL'), `report: note names the band (got ${hit.note})`);
  check(hit.amount === CITY && !hit.bands, 'report: raw text kept, no band list when a band was used');

  const miss = reportToObservation(report(CITY), '002', '2026-11-01', AUSTIN).observation;
  check(miss.parsed === null && miss.bands?.length === 3 && miss.bands[2].label === 'New York, NY' && miss.bands[2].max === 205000,
    `report: no band for home stays unparseable and lists the bands (got ${show(miss.bands)})`);

  const mixed = reportToObservation(report('Springfield, IL: £80,000 - £90,000; New York, NY: USD 150,000 - 170,000'), '007', '2026-11-01', SPRINGFIELD).observation;
  check(mixed.parsed === null, `report: bands in two currencies give no amount (got ${show(mixed.parsed)} ${mixed.currency})`);
  const oneCurrency = reportToObservation(report('Springfield, IL: £80,000 - £90,000; New York, NY: £150,000 - £170,000 GBP'), '008', '2026-11-01', SPRINGFIELD).observation;
  check(oneCurrency.parsed?.mid === 85000 && oneCurrency.currency === 'GBP', `report: a sign that matches the code is one currency (got ${show(oneCurrency.parsed)} ${oneCurrency.currency})`);

  const noHome = reportToObservation(report(CITY), '006', '2026-11-01', homePlace('San Francisco')).observation;
  check(noHome.bands?.length === 3 && noHome.homeUnread === true && miss.homeUnread === undefined,
    'report: a home with no US state is told apart from a posting with no band for it');

  const single = reportToObservation(report('$150,000 - $170,000'), '003', '2026-11-01', SPRINGFIELD).observation;
  check(single.parsed.min === 150000 && single.note === 'from report Machine Summary' && !single.bands, 'report: one range is unchanged');

  const levels = reportToObservation(report('$63,000 - $83,000 (Analyst I); $75,000 - $95,000 (Analyst II)'), '004', '2026-11-01', SPRINGFIELD).observation;
  check(levels.parsed === null && !levels.bands, 'report: per-level bands stay unparseable with no band list');

  const result = fold([miss], { 2: { company: 'Example Co', role: 'Data Engineer' } }, null);
  const u = result.quality.unparseable.find((x) => x.type === 'advertised');
  check(u && u.bands?.length === 3, `fold: the unparseable entry carries the bands (got ${show(u)})`);
}

{
  const bands = parsePayBands('Remote: $150,000-$170,000 (California); New York: $160,000-$180,000');
  if (!(pickPayBand(bands, homePlace('Austin, TX')) === null)) throw new Error('Remote plus California does not apply outside California');
  if (!(pickPayBand(bands, homePlace('Fresno, CA'))?.min === 150000)) throw new Error('Remote plus California still applies in California');
}

{
  const two = 'Springfield, IL (Analyst I): $63,000-$83,000; Springfield, IL (Analyst II): $75,000-$95,000 USD';
  if (!(pickPayBand(parsePayBands(two), SPRINGFIELD) === null)) throw new Error('conflicting ranges for one city are not guessed');
}

for (const note of ['(thousands)', '(thousand)', '(k)', '(in thousands)', '(in millions)', '(thousands USD)', '(USD thousands)', 'in USD thousands']) {
  const text = `Springfield, IL: $150 - $170 ${note}; All other locations: $130 - $140 ${note} USD`;
  check(parsePayBands(text).length === 0, `amounts stated in ${note} give no band`);
}

{
  const unread = parsePayBands('San Francisco: $180,000 - $200,000; CA: $150,000 - $160,000 USD');
  check(pickPayBand(unread, homePlace('San Francisco, CA')) === null, 'a band that could be the home city stops the state band too');
  const read = parsePayBands('New York, NY: $180,000 - $200,000; CA: $150,000 - $160,000 USD');
  check(pickPayBand(read, homePlace('San Francisco, CA'))?.min === 150000, 'the state band is used when every label is readable');
}

{
  const any = parsePayBands('Anywhere $150,000 - $170,000 California; New York, NY $180,000 - $200,000');
  check(pickPayBand(any, AUSTIN) === null, 'Anywhere beside California does not apply in Texas');
  check(pickPayBand(any, homePlace('Fresno, CA'))?.min === 150000, 'Anywhere beside California applies in California');
}

for (const text of [
  'Springfield, IL: USD 150,000 - 170,000; New York, NY: CAD 180,000 - 200,000',
  'Springfield, IL: 80,000 - 90,000 ₩; New York, NY: 150,000 - 170,000 USD',
  'Springfield, IL: C$80,000 - C$90,000; New York, NY: 150,000 - 170,000 USD',
]) {
  const got = reportToObservation(report(text), '009', '2026-11-01', SPRINGFIELD).observation;
  check(got.parsed === null && !got.note.includes('band:'), `two currencies give no band: ${text} (got ${show(got.parsed)})`);
}

check(parsePayBands('In Thousand Oaks, CA: $150,000 - $170,000; New York, NY: $160,000 - $180,000 USD').length === 2,
  'a "Thousand Oaks" location label is not a scale note');
{
  const rest = parsePayBands('In Thousand Oaks, CA: $150,000 - $170,000; Rest of California: $130,000 - $140,000 USD');
  check(pickPayBand(rest, homePlace('Fresno, CA'))?.min === 130000, '"Rest of California" applies in California');
  check(pickPayBand(rest, homePlace('New York, NY')) === null, '"Rest of California" does not apply in New York');
}

check(parsePayBands('New York, NY: $150 - $170; Ohio: $140 - $160 (in thousands)').length === 0, 'an "in thousands" note still leaves the bands unread');

// Cases where a band was picked although the posting does not say it applies.
for (const [text, home, why] of [
  ['Springfield, IL: $150 - $170; New York, NY: $180 - $205 USD (in k)', SPRINGFIELD, 'an "(in k)" note leaves the bands unread'],
  ['Vancouver, WA: $150,000 - $170,000; Remote Canada: $100,000 - $120,000 USD', homePlace('Seattle, WA'), 'a remote band for another country is not the open tier'],
  ['Northern California: $180,000 - $200,000; All other locations: $150,000 - $170,000 USD', homePlace('Los Angeles, CA'), 'a part-of-a-state band settles nothing for that state'],
  ['Springfield, IL: $150,000 - $170 000; New York, NY: $180,000 - $205,000 USD', SPRINGFIELD, 'a figure grouped with a space is not cut short'],
]) {
  const got = pickPayBand(parsePayBands(text), home);
  check(got === null, `${why} (got ${show(got)})`);
}
check(pickPayBand(parsePayBands('Springfield, IL: $150,000 - $170,000; Remote (US): $130,000 - $140,000 USD'), AUSTIN)?.min === 130000,
  'a remote US band is still the open tier');
check(pickPayBand(parsePayBands('Northern California: $180,000 - $200,000; All other locations: $150,000 - $170,000 USD'), AUSTIN)?.min === 150000,
  'a part-of-a-state band does not block another state');

check(pickPayBand(parsePayBands('Springfield, IL: $150,000 - $170,000; Remote (UK): $130,000 - $140,000 USD'), AUSTIN) === null,
  'a remote UK band is not the open tier for a US home');
check(pickPayBand(parsePayBands('Remote: $150,000 - $170,000 USD (Canada); New York, NY: $100,000 - $120,000 USD'), AUSTIN) === null,
  'a country named after the amount limits the remote band');
check(pickPayBand(parsePayBands('Texas and Northern California: $150,000 - $170,000; All other locations: $130,000 - $140,000 USD'), AUSTIN)?.min === 150000,
  'a part-of-a-state word applies to its own place only');
check(pickPayBand(parsePayBands('$150 000 - $170,000 (Springfield, IL); $180,000 - $205,000 (New York, NY) USD'), SPRINGFIELD) === null,
  'a lower figure grouped with a space is not cut short');

for (const places of ['Northern California and Texas', 'Texas and Northern California']) {
  const bands = parsePayBands(`${places}: $150,000 - $170,000; All other locations: $130,000 - $140,000 USD`);
  check(pickPayBand(bands, AUSTIN)?.min === 150000, `"${places}" lists Texas in either order`);
  check(pickPayBand(bands, homePlace('Los Angeles, CA')) === null, `"${places}" settles nothing for California`);
}

{
  const bands = parsePayBands('Southern San Diego, CA: $150,000 - $170,000; All other locations: $130,000 - $140,000 USD');
  check(pickPayBand(bands, homePlace('San Diego, CA')) === null, 'a part-of-a-city band settles nothing for that city');
  check(pickPayBand(bands, homePlace('Sacramento, CA'))?.min === 130000, 'a part-of-a-city band does not block another city');
}

{
  const got = pickPayBand(parsePayBands('$150\u2009000 - $170,000 (Springfield, IL); $180,000 - $205,000 (New York, NY) USD'), SPRINGFIELD);
  check(got === null, `a lower figure grouped with a thin space is not cut short (got ${show(got)})`);
}

{
  const bands = parsePayBands('Southern Washington, DC: $150,000 - $170,000; All other locations: $130,000 - $140,000 USD');
  check(pickPayBand(bands, homePlace('Seattle, WA'))?.min === 130000, 'a part of Washington, DC is not Washington state');
}

{
  const got = parsePayBands('Springfield, IL: $150,000 - $170 000(annually); New York, NY: $180,000 - $205,000 USD');
  check(got.length === 0, `a grouped figure followed by "(" is not cut short (got ${show(got.map((b) => b.max))})`);
}

{
  const bands = parsePayBands('Western Washington and DC: $150,000 - $170,000; All other locations: $130,000 - $140,000 USD');
  const got = pickPayBand(bands, homePlace('Seattle, WA'));
  check(got === null, `"Western Washington and DC" is two places, not the city (got ${show(got)})`);
}

for (const plan of ['401(k)', '401 (k)', '403(b)']) {
  const bands = parsePayBands(`Springfield, IL: $150,000 - $170,000; New York, NY: $180,000 - $205,000 USD, plus ${plan} match`);
  check(bands.length === 2, `"${plan}" is not read as an "in thousands" label (got ${bands.length} bands)`);
  const hourly = parsePayBands(`Springfield, IL: $70 - $80 ${plan} match; New York, NY: $90 - $95 USD`);
  check(hourly.length === 2 && hourly[0].max === 80, `"${plan}" after a short figure is not read as grouped digits (got ${show(hourly.map((b) => b.max))})`);
}

for (const label of ['(k)', 'in thousands (k)', '(USD k)']) {
  const got = parsePayBands(`Springfield, IL: $150 - $170; New York, NY: $180 - $205 ${label}, plus 401(k)`);
  check(got.length === 0, `"${label}" still marks the figures as thousands (got ${got.length} bands)`);
}

// Only the "(k)" of "401(k)" and the "(b)" of "403(b)" name a retirement plan.
check(parsePayBands('New York, NY: $350 - $450; Springfield, IL: $300 - $401 (thousands)').length === 0,
  'a figure of 401 before "(thousands)" is still scaled pay');
check(pickPayBand(parsePayBands('Springfield, IL: $150,000 - $170 000(b); New York, NY: $180,000 - $205,000 USD'), SPRINGFIELD) === null,
  'a footnote mark after a space-grouped figure does not cut it short');
check(show(homePlace('Washington (DC)')) === show(homePlace('Washington, DC')), 'Washington (DC) is Washington, DC');
check(pickPayBand(parsePayBands('Washington (DC): $150,000 - $170,000; All other locations: $130,000 - $140,000 USD'), homePlace('Seattle, WA'))?.min === 130000,
  'a Washington (DC) band is not a Washington state band');
