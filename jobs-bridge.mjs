#!/usr/bin/env node

/**
 * jobs-bridge.mjs - career-ops to Job Fit Engine bridge
 *
 * 1. Reads config/jfe-portals.yml (companies + title filter; set JFE_PORTALS to use another file)
 * 2. Pulls every job list from the Greenhouse, Ashby and Lever APIs
 * 3. Keeps jobs whose title passes the filter
 * 4. Skips jobs already exported on an earlier run (data/bridge-seen.json)
 * 5. Fetches the full posting text for each remaining job
 * 6. Writes ONE import file for Job Fit Engine (Batch mode > Import jobs)
 *
 * No AI calls, no cost: plain HTTP + JSON.
 *
 * Usage:
 *   node jobs-bridge.mjs                    # scan, write import/jfe-import-DATE.json
 *   node jobs-bridge.mjs --dry-run          # show matches, write nothing, remember nothing
 *   node jobs-bridge.mjs --include-seen     # ignore the seen list (re-export everything)
 *   node jobs-bridge.mjs --company Reddit   # one company only
 *   node jobs-bridge.mjs --out file.json    # custom output path
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import yaml from 'js-yaml';

const PORTALS_PATH = process.env.JFE_PORTALS || 'config/jfe-portals.yml';
const SEEN_PATH = 'data/bridge-seen.json';
const CONCURRENCY = 8;
const FETCH_TIMEOUT_MS = 20_000;

// ── API detection ───────────────────────────────────────────────────

export function detectApi(company) {
  const url = company.careers_url || '';
  const gh = (company.api || '').match(/greenhouse\.io\/v1\/boards\/([^/?#]+)/) ||
    url.match(/greenhouse\.io\/([^/?#]+)/);
  if (gh) return { type: 'greenhouse', slug: gh[1] };
  const ashby = url.match(/jobs\.ashbyhq\.com\/([^/?#]+)/);
  if (ashby) return { type: 'ashby', slug: ashby[1] };
  const lever = url.match(/jobs\.lever\.co\/([^/?#]+)/);
  if (lever) return { type: 'lever', slug: lever[1] };
  return null;
}

// ── Title filter ────────────────────────────────────────────────────
// Whole-word matching, ignoring case and punctuation, so "Intern" does not
// hit "Internal" and "AI-Enablement" still matches "AI Enablement".

export function normalize(s) {
  return ' ' + String(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
}

export function buildTitleFilter(tf) {
  const pos = (tf?.positive || []).map(normalize);
  const neg = (tf?.negative || []).map(normalize);
  return (title) => {
    const t = normalize(title);
    return (pos.length === 0 || pos.some((k) => t.includes(k))) && !neg.some((k) => t.includes(k));
  };
}

// ── Text helpers ────────────────────────────────────────────────────

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: '...', bull: '-' };

export function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

export function htmlToText(html) {
  if (!html) return '';
  // Greenhouse returns HTML that is itself entity-escaped. Decode once, then strip.
  let s = /&lt;\w/.test(html) ? decodeEntities(html) : html;
  s = s
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|ul|ol|tr)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  return s
    .replace(/[ \t\u00a0]+/g, ' ')
    .split('\n').map((l) => l.trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const PAY_RE = /\$\s?\d{2,3}(?:,\d{3}|\.\d+)?(?:[kK](?![A-Za-z]))?\s*(?:-|\u2013|\u2014|to)\s*\$?\s?\d{2,3}(?:,\d{3}|\.\d+)?(?:[kK](?![A-Za-z]))?/;

// A dollar range only counts as pay when the words around it fit. Budgets, deal sizes and
// bonuses are skipped; ranges near pay words win. Several pay ranges are all returned.
const PAY_WORDS = /\b(salary|salaries|base|compensation|pay|wage|ote|on-target earnings|hiring range|per year|per hour|annual(ly| base)?)\b/i;
const NOT_PAY_WORDS = /\b(accounts?|budgets?|deals?|spend(ing)?|quotas?|revenue|arr|acv|funding|grants?|contracts? (worth|valued)|bonus(es)?|equity|savings|portfolio|customers?|clients?)\b/i;

export function findPayInText(text) {
  const near = [];
  const plain = [];
  for (const m of String(text || '').matchAll(new RegExp(PAY_RE.source, 'g'))) {
    const after = text.slice(m.index + m[0].length).split(/[.!?\n](?:\s|$)/)[0].slice(0, 40);
    if (/^\s?(m|mm|b|bn|million|billion)\b/i.test(after)) continue;
    const before = text.slice(Math.max(0, m.index - 120), m.index);
    const sentence = before.split(/[.!?\n](?:\s|$)/).pop();
    const value = m[0].replace(/\s+/g, ' ').trim();
    const payInSentence = PAY_WORDS.test(sentence);
    if (NOT_PAY_WORDS.test(payInSentence ? sentence.slice(-25) : sentence)) continue;
    const list = payInSentence || PAY_WORDS.test(before) || PAY_WORDS.test(after) ? near : plain;
    const same = (v) => v.replace(/[\s\u2013\u2014-]+/g, '-');
    if (!list.some((v) => same(v) === same(value))) list.push(value);
  }
  return near.length ? near.slice(0, 6).join('; ') : plain[0] || '';
}

// Tag every listed place, since each one is judged on its own later.
export function withRemote(loc, isRemote) {
  if (!isRemote) return loc;
  if (!loc) return 'Remote';
  return loc.split('; ').map((l) => (/remote/i.test(l) ? l : `${l} (Remote)`)).join('; ');
}

// Greenhouse can post one range per location or level. Show them all.
export function greenhousePay(ranges) {
  const all = (ranges || []).map((r) => `${money(r.min_cents / 100, r.currency_type)} - ${money(r.max_cents / 100, r.currency_type)}`);
  return [...new Set(all)].join('; ');
}

// A second run on the same day adds to that day's file instead of replacing it.
export function mergeJobs(existing, fresh) {
  const urls = new Set(fresh.map((j) => j.url));
  return [...existing.filter((j) => !urls.has(j.url)), ...fresh];
}

function cleanPay(p) {
  return String(p || '').split(' \u2022 ')[0].replace(/\s+/g, ' ').trim();
}

function money(n, cur) {
  const sym = !cur || cur === 'USD' ? '$' : cur + ' ';
  return sym + Math.round(n).toLocaleString('en-US');
}


// ── Location and pay filter ─────────────────────────────────────────
// Keep: remote and open to the US, or any place in a listed hybrid city (Chicago).
// Hide: clearly outside the US, or an on-site US job in another city.
// When a location is unclear (bare "Remote", "United States", an office code), keep it.

const NON_US = /\b(canada|toronto|montreal|vancouver|ontario|quebec|united kingdom|uk|london|ireland|dublin|germany|berlin|munich|france|paris|spain|madrid|barcelona|netherlands|amsterdam|sweden|stockholm|poland|warsaw|portugal|lisbon|italy|milan|switzerland|zurich|israel|tel aviv|india|bangalore|bengaluru|mumbai|hyderabad|pune|singapore|hong kong|japan|tokyo|korea|seoul|china|beijing|shanghai|australia|sydney|melbourne|new zealand|brazil|sao paulo|mexico|argentina|colombia|dubai|uae|emea|apac|latam|europe)\b/i;
const US_WORD = /\b(united states|usa|u\.s\.a?|us)\b/i;
// Real state codes only, so ", UK" and ", ON" do not pass as US.
const US_STATE = /,\s?(A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\b/;
// Codes that are both a state and a country: the city decides ("Berlin, DE", "Bengaluru, IN").
const COUNTRY_CODE = /\b(berlin|munich|germany)\b.*,\s?DE\b|\b(bangalore|bengaluru|mumbai|hyderabad|pune|india)\b.*,\s?IN\b|\b(toronto|montreal|vancouver|canada)\b.*,\s?CA\b|\btel aviv\b.*,\s?IL\b|\bcolombia\b.*,\s?CO\b/i;
const US_PLACE = /\b(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming|san francisco|los angeles|seattle|austin|boston|denver|atlanta|miami|dallas|houston|philadelphia|san diego|san jose|palo alto|portland|minneapolis|detroit|nyc)\b/i;

export function locationVerdict(location, cfg = {}) {
  const loc = String(location || '').trim();
  if (!loc) return { keep: true };
  const hybrid = (cfg.hybrid_cities || ['Chicago']).map((c) => c.toLowerCase());
  const places = loc.split(/\s*(?:;|\|)\s*/).filter(Boolean);
  let reason = '';
  for (const place of places) {
    const lower = place.toLowerCase();
    if (hybrid.some((c) => lower.includes(c))) return { keep: true };
    const remote = lower.includes('remote');
    const usWord = US_WORD.test(place);
    const usPlace = !COUNTRY_CODE.test(place) && (US_STATE.test(place) || US_PLACE.test(place));
    if (NON_US.test(place) && !usWord && !usPlace) { reason = reason || `outside the US (${place})`; continue; }
    if (remote) return { keep: true };
    if (usPlace) { reason = reason || `on-site elsewhere (${place})`; continue; }
    return { keep: true }; // unclear (bare "United States", office code): keep
  }
  return { keep: false, reason: reason || 'not remote US or Chicago' };
}

function moneyValues(pay) {
  const text = String(pay || '');
  const out = [];
  const re = /\$\s?(\d[\d,]*(?:\.\d+)?)\s?([kK])?/g;
  let m;
  while ((m = re.exec(text))) {
    let n = parseFloat(m[1].replace(/,/g, ''));
    if (m[2]) n *= 1000;
    out.push(n);
  }
  return out;
}

// Hide only when the posted top of the range is below the floor. Hourly figures and missing pay are kept.
export function payVerdict(pay, floor) {
  if (!floor) return { keep: true };
  const vals = moneyValues(pay).filter((n) => n >= 20000);
  if (!vals.length) return { keep: true };
  const max = Math.max(...vals);
  if (max >= floor) return { keep: true };
  return { keep: false, reason: `pay tops out at $${Math.round(max).toLocaleString('en-US')}, below the $${floor.toLocaleString('en-US')} floor` };
}

// ── Per-board adapters ──────────────────────────────────────────────
// list(): cheap list call. Returns { title, url, location, postedAt, ...hints }.
// detail(job): full posting text + pay. Only called for jobs that pass the filter.

// Retries twice on network errors and 5xx/429, since job board APIs hiccup now and then.
async function fetchJson(url) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1000 * attempt));
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (res.ok) return await res.json();
      lastErr = new Error(`HTTP ${res.status}`);
      if (res.status < 500 && res.status !== 429) throw lastErr;
    } catch (e) {
      lastErr = e;
      if (/^HTTP 4/.test(e.message) && !/^HTTP 429/.test(e.message)) throw e;
    }
  }
  throw lastErr;
}

const ADAPTERS = {
  greenhouse: {
    async list(slug) {
      const j = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`);
      return (j.jobs || []).map((x) => ({
        id: x.id, slug,
        title: x.title || '', url: x.absolute_url || '',
        location: x.location?.name || '', postedAt: (x.updated_at || '').slice(0, 10),
      }));
    },
    async detail(job) {
      const j = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${job.slug}/jobs/${job.id}?pay_transparency=true`);
      const text = htmlToText(j.content);
      return { text, pay: greenhousePay(j.pay_input_ranges) };
    },
  },
  ashby: {
    async list(slug) {
      const j = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`);
      return (j.jobs || []).filter((x) => x.isListed !== false).map((x) => ({
        title: x.title || '', url: x.jobUrl || '',
        location: withRemote([x.location, ...(x.secondaryLocations || []).map((l) => l.location)].filter(Boolean).join('; '), x.isRemote),
        postedAt: (x.publishedAt || '').slice(0, 10),
        _text: x.descriptionPlain || htmlToText(x.descriptionHtml),
        _pay: cleanPay(x.compensation?.compensationTierSummary || x.compensation?.scrapeableCompensationSalarySummary),
      }));
    },
    async detail(job) { return { text: job._text, pay: job._pay }; },
  },
  lever: {
    async list(slug) {
      const j = await fetchJson(`https://api.lever.co/v0/postings/${slug}?mode=json`);
      if (!Array.isArray(j)) return [];
      return j.map((x) => {
        const lists = (x.lists || []).map((l) => `${l.text}\n${htmlToText(l.content)}`).join('\n\n');
        const text = [x.descriptionPlain || htmlToText(x.description), lists, x.additionalPlain || htmlToText(x.additional)].filter(Boolean).join('\n\n');
        const s = x.salaryRange;
        return {
          title: x.text || '', url: x.hostedUrl || '',
          location: withRemote((x.categories?.allLocations || [x.categories?.location]).filter(Boolean).join('; '), x.workplaceType === 'remote'),
          postedAt: x.createdAt ? new Date(x.createdAt).toISOString().slice(0, 10) : '',
          _text: text,
          _pay: s?.min ? `${money(s.min, s.currency)} - ${money(s.max, s.currency)}${s.interval ? ' ' + s.interval.replace(/^per-/, 'per ').replace(/-salary$/, '') : ''}` : '',
        };
      });
    },
    async detail(job) { return { text: job._text, pay: job._pay }; },
  },
};

// Same company, same title, same posting text, posted once per city: keep one row,
// list every location, keep the other links in otherUrls.
export function collapseDuplicates(list) {
  const byKey = new Map();
  for (const j of list) {
    const key = `${j.company}|${j.title.trim().toLowerCase()}|${j.text}`;
    const first = byKey.get(key);
    if (!first) { byKey.set(key, { ...j, otherUrls: [] }); continue; }
    if (j.location && !first.location.split('; ').includes(j.location)) first.location = [first.location, j.location].filter(Boolean).join('; ');
    first.otherUrls.push(j.url);
  }
  return [...byKey.values()].map((j) => (j.otherUrls.length ? j : (delete j.otherUrls, j)));
}

// ── Concurrency helper ──────────────────────────────────────────────

async function pool(items, limit, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const item = items[i++]; await fn(item); }
  }));
}

// ── Main ────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const includeSeen = args.includes('--include-seen');
  const flag = (n) => { const k = args.indexOf(n); return k === -1 ? null : args[k + 1]; };
  const onlyCompany = flag('--company')?.toLowerCase();
  const date = new Date().toISOString().slice(0, 10);
  const outPath = flag('--out') || `import/jfe-import-${date}.json`;

  if (!existsSync(PORTALS_PATH)) { console.error(`${PORTALS_PATH} not found.`); process.exit(1); }
  const config = yaml.load(readFileSync(PORTALS_PATH, 'utf-8'));
  const passes = buildTitleFilter(config.title_filter);
  const seen = existsSync(SEEN_PATH) ? JSON.parse(readFileSync(SEEN_PATH, 'utf-8')) : {};

  const targets = (config.tracked_companies || [])
    .filter((c) => c.enabled !== false)
    .filter((c) => !onlyCompany || c.name.toLowerCase().includes(onlyCompany))
    .map((c) => ({ ...c, _api: detectApi(c) }));
  const usable = targets.filter((c) => c._api);
  const noApi = targets.filter((c) => !c._api).map((c) => c.name);

  const filters = config.filters || {};
  const payFloor = filters.pay_floor ?? 150000;
  const hidden = [];
  let totalJobs = 0, filteredOut = 0, alreadySeen = 0;
  const matches = [];
  const errors = [];

  await pool(usable, CONCURRENCY, async (c) => {
    try {
      const jobs = await ADAPTERS[c._api.type].list(c._api.slug);
      totalJobs += jobs.length;
      for (const j of jobs) {
        if (!j.url || !passes(j.title)) { filteredOut++; continue; }
        if (!includeSeen && seen[j.url]) { alreadySeen++; continue; }
        const lv = locationVerdict(j.location, filters);
        if (!lv.keep) { hidden.push(`${c.name} | ${j.title} | ${lv.reason}`); continue; }
        matches.push({ ...j, company: c.name, source: c._api.type });
      }
    } catch (e) { errors.push(`${c.name}: ${e.message}`); }
  });

  // Full posting text for the survivors.
  const out = [];
  await pool(matches, CONCURRENCY, async (j) => {
    try {
      const d = await ADAPTERS[j.source].detail(j);
      const text = d.text || '';
      const pay = d.pay || findPayInText(text);
      const pv = payVerdict(pay, payFloor);
      if (!pv.keep) { hidden.push(`${j.company} | ${j.title} | ${pv.reason}`); return; }
      out.push({
        title: j.title, company: j.company, location: j.location,
        pay,
        url: j.url, postedAt: j.postedAt || '', source: j.source, text,
      });
    } catch (e) { errors.push(`${j.company} / ${j.title}: ${e.message}`); }
  });
  const jobs = collapseDuplicates(out);
  jobs.sort((a, b) => a.company.localeCompare(b.company) || a.title.localeCompare(b.title));

  console.log(`Companies scanned:   ${usable.length}${noApi.length ? ` (${noApi.length} skipped, no job board API: ${noApi.join(', ')})` : ''}`);
  console.log(`Jobs on those boards: ${totalJobs}`);
  console.log(`Dropped by title:    ${filteredOut}`);
  console.log(`Hidden (location/pay): ${hidden.length}`);
  console.log(`Already seen:        ${alreadySeen}`);
  console.log(`New matches:         ${jobs.length}${jobs.length !== out.length ? ` (${out.length} postings, same job in several cities merged)` : ''}`);
  for (const o of jobs) console.log(`  + ${o.company} | ${o.title} | ${o.location || 'location not listed'} | ${o.pay || 'pay not posted'}`);
  if (hidden.length) { console.log('\nHidden:'); hidden.forEach((h) => console.log('  - ' + h)); }
  if (errors.length) { console.log(`\nProblems (${errors.length}):`); errors.forEach((e) => console.log('  x ' + e)); }

  if (dryRun) { console.log('\n(dry run: nothing written, nothing remembered)'); return; }
  if (jobs.length === 0) { console.log('\nNothing new, no file written.'); return; }

  mkdirSync(dirname(outPath), { recursive: true });
  let fileJobs = jobs;
  if (existsSync(outPath)) {
    let existing;
    try { existing = JSON.parse(readFileSync(outPath, 'utf-8')).jobs; } catch { /* handled below */ }
    if (!Array.isArray(existing)) throw new Error(`${outPath} exists but is not an import file. Move it or use --out. Nothing was written.`);
    fileJobs = mergeJobs(existing, jobs);
  }
  writeFileSync(outPath, JSON.stringify({ format: 'jfe-import', version: 1, generatedAt: new Date().toISOString(), jobs: fileJobs }, null, 2));
  mkdirSync('data', { recursive: true });
  for (const o of out) seen[o.url] = { firstSeen: date, company: o.company, title: o.title };
  writeFileSync(SEEN_PATH, JSON.stringify(seen, null, 1));
  console.log(`\nWrote ${outPath} (${jobs.length} new, ${fileJobs.length} in the file). Seen list updated: ${SEEN_PATH}`);
}

import { fileURLToPath } from 'url';
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('Fatal:', e.message); process.exit(1); });
}
