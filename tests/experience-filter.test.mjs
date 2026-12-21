// tests/experience-filter.test.mjs — tests for lib/experience-filter.mjs and
// end-to-end scan.mjs segregation (match + stretch + unstated kept in pipeline.md;
// explicit mismatch segregated to data/experience-mismatch.md with verbatim quote + source).
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nexperience-filter — JD experience extraction, OR-guard, tolerance & Ollama tie-breaker');

const {
  parseCandidateExperience,
  loadCandidateExperience,
  extractExperienceRequirement,
  evaluateExperienceMatch,
  segregateByExperience,
  extractExperienceSnippets,
  verifyQuoteInSnippets,
  applyOllamaExperienceTieBreaker,
  appendExperienceMismatches,
  founditExperienceLabels,
  shineExperienceLabels,
} = await import(pathToFileURL(join(ROOT, 'lib/experience-filter.mjs')).href);

function assertEq(actual, expected, msg) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) pass(msg);
  else fail(`${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function assertReq(actual, expectedCore, msg) {
  if (!actual && expectedCore === null) {
    pass(msg);
    return;
  }
  if (!actual || expectedCore === null) {
    fail(`${msg} — expected ${JSON.stringify(expectedCore)}, got ${JSON.stringify(actual)}`);
    return;
  }
  const core = { min: actual.min, max: actual.max, label: actual.label, source: actual.source };
  assertEq(core, expectedCore, msg);
  if (typeof actual.quote === 'string' && actual.quote.trim().length > 0) {
    pass(`${msg} (captures verbatim quote)`);
  } else {
    fail(`${msg} — missing verbatim quote: ${JSON.stringify(actual)}`);
  }
}

// 1. parseCandidateExperience
assertEq(parseCandidateExperience(undefined), null, 'absent experience disables filter');
assertEq(parseCandidateExperience({}), null, 'empty experience object disables filter');
assertEq(parseCandidateExperience(2)?.minYears, 2, 'numeric years min');
assertEq(parseCandidateExperience(2)?.maxYears, 2, 'numeric years max');
assertEq(parseCandidateExperience({ years: 1 })?.label, '1 yr', 'object years singular label');
assertEq(parseCandidateExperience({ min_years: 0, max_years: 2 })?.label, '0-2 yrs', 'object min_years/max_years');
assertEq(parseCandidateExperience({ min_years: 0, max_years: 1, tolerance_years: 1 })?.toleranceYears, 1, 'parses tolerance_years');
assertEq(parseCandidateExperience({ min_years: 0, max_years: 1 })?.toleranceYears, 0, 'tolerance_years defaults to 0');
assertEq(parseCandidateExperience({ min_years: 3 })?.maxYears, Infinity, 'min_years without max_years is open-ended');
assertEq(parseCandidateExperience('0-2')?.label, '0-2 yrs', 'string range');
assertEq(parseCandidateExperience('fresher')?.maxYears, 1, 'string level fresher');
assertEq(parseCandidateExperience({ level: 'senior' })?.minYears, 5, 'object level senior');
assertEq(parseCandidateExperience({ min_years: 5, max_years: 2 }), null, 'invalid inverted range returns null');

// 2. extractExperienceRequirement (Stage 0 + Stage 1)
assertReq(extractExperienceRequirement(''), null, 'empty description returns null (unstated)');
assertReq(
  extractExperienceRequirement('We build cloud APIs with Node.js and PostgreSQL. Great benefits.'),
  null,
  'JD with no experience mention returns null (unstated)',
);
assertReq(
  extractExperienceRequirement('Requirements: 2-4 years of experience in backend engineering.'),
  { min: 2, max: 4, label: '2-4 yrs', source: 'regex' },
  'parses range years of experience',
);
assertReq(
  extractExperienceRequirement('Looking for someone with 0 to 1 year of software experience.'),
  { min: 0, max: 1, label: '0-1 yrs', source: 'regex' },
  'parses "0 to 1 year"',
);
assertReq(
  extractExperienceRequirement('Must have 5+ years of experience with distributed systems.'),
  { min: 5, max: null, label: '5+ yrs', source: 'regex' },
  'parses "5+ years of experience"',
);
assertReq(
  extractExperienceRequirement('Minimum 3 years experience in Python required.'),
  { min: 3, max: null, label: '3+ yrs', source: 'regex' },
  'parses "Minimum 3 years experience"',
);
assertReq(
  extractExperienceRequirement('Freshers welcome! No prior experience required.'),
  { min: 0, max: 1, label: '0-1 yrs (fresher)', source: 'regex' },
  'parses fresher / no prior experience',
);
assertReq(
  extractExperienceRequirement('Requires less than 1 year of working experience.'),
  { min: 0, max: 1, label: '0-1 yrs', source: 'regex' },
  'parses "less than 1 year"',
);
assertReq(
  extractExperienceRequirement('Required: 1–2 years of experience in Node.js. Preferred: Kubernetes and Terraform.'),
  { min: 1, max: 2, label: '1-2 yrs', source: 'regex' },
  'does not let a later Preferred sentence suppress a mandatory requirement',
);
assertReq(
  extractExperienceRequirement('Requirements: 1-2 years of software experience. 5+ years with Rust is preferred.'),
  { min: 1, max: 2, label: '1-2 yrs', source: 'regex' },
  'ignores optional preferred-years clause while keeping mandatory range',
);
assertReq(
  extractExperienceRequirement('Founded in 2012. Over 14 years in business serving 50+ countries.'),
  null,
  'ignores company age / business history years',
);
assertReq(
  extractExperienceRequirement('<p>Minimum&nbsp;<b>4&ndash;6 years</b> of experience building APIs.</p>'),
  { min: 4, max: 6, label: '4-6 yrs', source: 'regex' },
  'strips HTML tags and decodes entities',
);
assertReq(
  extractExperienceRequirement('', '2-4 Yrs'),
  { min: 2, max: 4, label: '2-4 yrs', source: 'structured' },
  'uses structured experience field when description is empty',
);
assertReq(
  extractExperienceRequirement('Great role building web apps.', '0-1'),
  { min: 0, max: 1, label: '0-1 yrs', source: 'structured' },
  'prefers structured experience field',
);
assertReq(
  extractExperienceRequirement('Must have 5+ years Python experience and 2+ years SQL experience.'),
  { min: 5, max: null, label: '5+ yrs', source: 'regex' },
  'selects highest mandatory minimum across multiple clauses',
);

// 2b. OR-alternative guard (must fail open to unstated)
assertReq(
  extractExperienceRequirement("3+ years of experience or Master's degree in Computer Science."),
  null,
  'OR-alternative after match ("3+ years ... or Master\'s") fails open',
);
assertReq(
  extractExperienceRequirement("Master's degree or 3+ years of software engineering experience."),
  null,
  'OR-alternative before match ("Master\'s degree or 3+ years") fails open',
);
assertReq(
  extractExperienceRequirement('Minimum 4 years experience or equivalent combination of education and experience.'),
  null,
  'OR-alternative ("or equivalent combination") fails open',
);
assertReq(
  extractExperienceRequirement('Required: 3-5 years of relevant experience (or equivalent).'),
  null,
  'OR-alternative parenthetical ("(or equivalent)") fails open',
);
assertReq(
  extractExperienceRequirement("Required: 5+ years of experience. Bachelor's degree or equivalent."),
  { min: 5, max: null, label: '5+ yrs', source: 'regex' },
  'clause-bounded OR-guard does not let next sentence suppress mandatory 5+ yrs',
);
assertReq(
  extractExperienceRequirement('Must have 5+ years of experience with Python or Java.'),
  { min: 5, max: null, label: '5+ yrs', source: 'regex' },
  'tech-stack OR ("Python or Java") is not treated as an experience alternative',
);
assertReq(
  extractExperienceRequirement('<ul><li>6+ years of experience</li><li>BA/BS in computer science, math, sciences, or a related degree</li></ul>'),
  { min: 6, max: null, label: '6+ yrs', source: 'regex' },
  'HTML list bullets separate years requirement from next degree bullet',
);
assertReq(
  extractExperienceRequirement('&lt;li&gt;6+ years of experience&lt;/li&gt;&lt;li&gt;BA/BS in computer science, or a related degree&lt;/li&gt;'),
  { min: 6, max: null, label: '6+ yrs', source: 'regex' },
  'Greenhouse entity-escaped list bullets separate clauses cleanly',
);
assertReq(
  extractExperienceRequirement('You may be a good fit if: - Have 5+ years building user-facing security features in production systems'),
  { min: 5, max: null, label: '5+ yrs', source: 'regex' },
  'parses "5+ years building ... in production systems"',
);
assertReq(
  extractExperienceRequirement("You've typically spent 8+ years building and running backend systems and APIs."),
  { min: 8, max: null, label: '8+ yrs', source: 'regex' },
  'parses "spent 8+ years building and running"',
);
assertReq(
  extractExperienceRequirement("The playbooks used by B2B sales teams that worked 5 years ago don't cut it anymore."),
  null,
  'ignores "5 years ago" historical phrasing',
);
assertReq(
  extractExperienceRequirement('Experience in Rust, JavaScript, and React.'),
  null,
  'skill-only "experience in Rust/JS/React" without years fails open (unstated)',
);
const boundaryReq = extractExperienceRequirement('In our fast paced team we value clean code and detailed design work. It is important to us that you have 3+ years of experience in an industry role building scalable distributed services for enterprise customers worldwide');
if (boundaryReq && !boundaryReq.quote.startsWith('ailed') && boundaryReq.quote.includes('3+ years of experience')) {
  pass('verbatim quote snaps to clean word boundaries instead of cutting mid-word');
} else {
  fail(`quote boundary trimming unexpected: ${JSON.stringify(boundaryReq)}`);
}
assertReq(
  extractExperienceRequirement('', null, 'Specialist-IT & Information Security-One Identity Developer_3582-7-10yrs'),
  { min: 7, max: 10, label: '7-10 yrs', source: 'title' },
  'falls back to explicit N-Myrs tag in title when description is absent',
);
assertReq(
  extractExperienceRequirement('', null, 'SDE 1 - Backend Platform (2026)'),
  null,
  'does not mistake bare numbers like "SDE 1" or "2026" in title for years of experience',
);

// 3. evaluateExperienceMatch, 0-2 overlap, tolerance_years & segregateByExperience
const fresherCandidate = parseCandidateExperience({ min_years: 0, max_years: 1 });
assertEq(
  evaluateExperienceMatch({ title: 'Identity Developer_3582-7-10yrs', description: '' }, fresherCandidate).status,
  'mismatch',
  'evaluateExperienceMatch segregates explicit title years tag when description is missing',
);
assertEq(
  evaluateExperienceMatch({ description: '0-2 years of experience required.' }, fresherCandidate).status,
  'match',
  '0-2 yrs directly matches 0-1 yr fresher (no tolerance needed)',
);
assertEq(
  evaluateExperienceMatch({ description: '2-4 years of experience required.' }, fresherCandidate).status,
  'mismatch',
  '2-4 yrs is mismatch for 0-1 yr candidate when tolerance_years is 0',
);

const fresherWithTol = parseCandidateExperience({ min_years: 0, max_years: 1, tolerance_years: 1 });
assertEq(
  evaluateExperienceMatch({ description: '0-2 years of experience required.' }, fresherWithTol).status,
  'match',
  '0-2 yrs is still match (not stretch) with tolerance_years: 1',
);
assertEq(
  evaluateExperienceMatch({ description: '2-4 years of experience required.' }, fresherWithTol).status,
  'stretch',
  '2-4 yrs is stretch (kept) for 0-1 yr candidate with tolerance_years: 1',
);
assertEq(
  evaluateExperienceMatch({ description: '2-4 years of experience required.' }, fresherWithTol).pass,
  true,
  'stretch job passes filter',
);
assertEq(
  evaluateExperienceMatch({ description: '3-5 years of experience required.' }, fresherWithTol).status,
  'mismatch',
  '3-5 yrs exceeds 0-1 + tolerance 1 and segregates',
);

const entryCandidate = parseCandidateExperience({ min_years: 0, max_years: 2 });
assertEq(evaluateExperienceMatch({ description: 'Great role' }, null).status, 'disabled', 'disabled when candidate is null');
assertEq(evaluateExperienceMatch({ description: '0-2 yrs experience required' }, entryCandidate).status, 'match', '0-2 overlaps 0-2');
assertEq(evaluateExperienceMatch({ description: '2-4 years of experience' }, entryCandidate).status, 'match', '2-4 overlaps 0-2 at boundary 2');
assertEq(evaluateExperienceMatch({ description: '3-5 years of experience' }, entryCandidate).status, 'mismatch', '3-5 does not overlap 0-2');
assertEq(evaluateExperienceMatch({ description: '5+ years of experience' }, entryCandidate).status, 'mismatch', '5+ does not overlap 0-2');
assertEq(evaluateExperienceMatch({ description: '' }, entryCandidate).pass, true, 'empty description passes (unstated)');
assertEq(evaluateExperienceMatch({ description: 'Build cool software with React.' }, entryCandidate).status, 'unstated', 'unstated JD passes');

const seg = segregateByExperience([
  { url: 'https://x/1', title: 'A', description: '1-2 years experience required.', note: 'seed' },
  { url: 'https://x/2', title: 'B', description: 'Build APIs and ship features.' },
  { url: 'https://x/3', title: 'C', description: '2-3 years of software experience required.' },
  { url: 'https://x/4', title: 'D', description: '5+ years of software experience required.' },
], fresherWithTol);
assertEq(seg.passing.map(o => o.url), ['https://x/1', 'https://x/2', 'https://x/3'], 'passing includes matched + unstated + stretch');
assertEq(seg.matched.map(o => o.url), ['https://x/1'], 'matched contains explicit match');
assertEq(seg.unstated.map(o => o.url), ['https://x/2'], 'unstated contains missing-exp posting');
assertEq(seg.stretch.map(o => o.url), ['https://x/3'], 'stretch contains tolerance-buffered posting');
assertEq(seg.mismatched.map(o => o.url), ['https://x/4'], 'mismatched contains explicit mismatch');
assertEq(seg.passing[0].note, 'seed; exp: 1-2 yrs', 'preserves existing note while tagging exp match');
assertEq(seg.passing[1].note, 'exp: unstated', 'tags unstated postings clearly');
assertEq(seg.passing[2].note, 'exp: 2-3 yrs (stretch)', 'tags stretch postings clearly');
assertEq(seg.mismatched[0].experienceSource, 'regex', 'attaches experienceSource on mismatch');
if (seg.mismatched[0].experienceQuote?.includes('5+ years')) pass('attaches verbatim experienceQuote on mismatch');
else fail(`missing quote on mismatch: ${JSON.stringify(seg.mismatched[0])}`);

// 4. Label helpers
assertEq(founditExperienceLabels(parseCandidateExperience({ min_years: 3, max_years: 5 })).includes('2-5 Years'), true, 'foundit labels adapt to profile');
assertEq(shineExperienceLabels(parseCandidateExperience({ min_years: 6, max_years: 10 })).includes('5+ Years'), true, 'shine labels adapt to profile');

// 5. Stage 2 snippet extraction + verbatim verification + batched Ollama tie-breaker
const longJd = `${'Intro filler text. '.repeat(60)}Seasoned engineer: ideally around 4 years shipping backend APIs. ${'Benefits and perks. '.repeat(60)}`;
const snippets = extractExperienceSnippets(longJd);
if (snippets.length === 1 && snippets[0].length < 400 && snippets[0].includes('4 years')) {
  pass('extractExperienceSnippets returns compact ±120-char snippet instead of full JD');
} else {
  fail(`unexpected snippets: ${JSON.stringify(snippets)}`);
}
assertEq(extractExperienceSnippets('We love clean code and fast releases.'), [], 'extractExperienceSnippets skips JDs with no digit near trigger');
assertEq(verifyQuoteInSnippets('around 4 years shipping backend', snippets), true, 'verifyQuoteInSnippets accepts verbatim substring');
assertEq(verifyQuoteInSnippets('10 years managing Kubernetes', snippets), false, 'verifyQuoteInSnippets rejects hallucinated quote');

const baseStage1 = segregateByExperience([
  { url: 'https://ol/1', title: 'NoTrigger', description: 'Build great software with TypeScript.' },
  { url: 'https://ol/2', title: 'RealMismatch', description: 'We expect track record spanning four (4) years of production backend work.' },
  { url: 'https://ol/3', title: 'Hallucinated', description: 'Track record spanning 4 years in SaaS helpful.' },
  { url: 'https://ol/4', title: 'LowConf', description: 'Ideally 5 years in cloud infrastructure.' },
  { url: 'https://ol/5', title: 'OrAlt', description: 'Seasoned profile (6 years) or PhD equivalent.' },
  { url: 'https://ol/6', title: 'Optional', description: 'Bonus: 5 years in Go.' },
], fresherCandidate);

const seenBodies = [];
const mockFetchOk = async (url, init) => {
  if (url.endsWith('/api/tags')) {
    return { ok: true, json: async () => ({ models: [{ name: 'qwen2.5:3b' }] }) };
  }
  const reqBody = JSON.parse(init.body);
  seenBodies.push(reqBody);
  const content = reqBody.messages[0].content;
  const parsedItems = JSON.parse(content.slice(content.indexOf('ITEMS:') + 6).trim());
  const results = parsedItems.map(it => {
    const joined = it.snippets.join(' ');
    if (joined.includes('four (4) years')) {
      return { id: it.id, min_years: 4, is_mandatory: true, is_or_alternative: false, confidence: 'high', quote: 'four (4) years of production backend work' };
    }
    if (joined.includes('in SaaS helpful')) {
      return { id: it.id, min_years: 8, is_mandatory: true, is_or_alternative: false, confidence: 'high', quote: '8 years of fabricated text' };
    }
    if (joined.includes('cloud infrastructure')) {
      return { id: it.id, min_years: 5, is_mandatory: true, is_or_alternative: false, confidence: 'low', quote: 'Ideally 5 years in cloud infrastructure' };
    }
    if (joined.includes('PhD equivalent')) {
      return { id: it.id, min_years: 6, is_mandatory: true, is_or_alternative: true, confidence: 'high', quote: 'Seasoned profile (6 years) or PhD equivalent' };
    }
    if (joined.includes('Bonus: 5 years')) {
      return { id: it.id, min_years: 5, is_mandatory: false, is_or_alternative: false, confidence: 'high', quote: 'Bonus: 5 years in Go' };
    }
    return { id: it.id, min_years: null, is_mandatory: false, is_or_alternative: false, confidence: 'low', quote: '' };
  });
  return { ok: true, json: async () => ({ message: { content: JSON.stringify({ results }) } }) };
};

const afterOllama = await applyOllamaExperienceTieBreaker(baseStage1, fresherCandidate, {
  enabled: true,
  fetchFn: mockFetchOk,
});
assertEq(afterOllama.ollama.checked, 4, 'only snippet-bearing unstated JDs sent to Ollama (Stage 1 handled ol/3; ol/1 has no trigger)');
assertEq(afterOllama.ollama.batched, 1, 'batched into 1 Ollama request');
assertEq(afterOllama.mismatched.filter(o => o.experienceSource === 'ollama').map(o => o.url), ['https://ol/2'], 'verified high-conf mandatory Ollama mismatch segregated');
assertEq(afterOllama.passing.some(o => o.url === 'https://ol/2'), false, 'segregated Ollama offer removed from passing');
assertEq(afterOllama.passing.some(o => o.url === 'https://ol/1'), true, 'no-trigger offer remains in passing');

// Test all fail-open guards directly on unstated items (bypassing Stage 1 regex)
const syntheticItems = [
  { url: 'https://g/ok', description: 'four (4) years of production backend work', note: 'exp: unstated' },
  { url: 'https://g/hallucinated', description: 'in SaaS helpful 4 years', note: 'exp: unstated' },
  { url: 'https://g/low', description: 'Ideally 5 years in cloud infrastructure', note: 'exp: unstated' },
  { url: 'https://g/oralt', description: 'Seasoned profile (6 years) or PhD equivalent', note: 'exp: unstated' },
  { url: 'https://g/opt', description: 'Bonus: 5 years in Go', note: 'exp: unstated' },
];
const syntheticUnstated = {
  passing: syntheticItems.slice(),
  matched: [],
  stretch: [],
  unstated: syntheticItems.slice(),
  mismatched: [],
};
const guarded = await applyOllamaExperienceTieBreaker(syntheticUnstated, fresherCandidate, {
  enabled: true,
  fetchFn: mockFetchOk,
});
assertEq(guarded.mismatched.map(o => o.url), ['https://g/ok'], 'Ollama gates reject hallucinated, low-conf, OR-alt, and optional entries');
assertEq(guarded.mismatched[0].experienceSource, 'ollama', 'Ollama mismatch records source: ollama');
assertEq(guarded.mismatched[0].experienceQuote, 'four (4) years of production backend work', 'Ollama mismatch records exact verbatim quote');
assertEq(guarded.passing.length, 4, 'all rejected/uncertain Ollama candidates fail open to passing');

// Batching: 20 unstated snippet items with batchSize 18 -> 2 requests
const twentyUnstated = Array.from({ length: 20 }, (_, i) => ({
  url: `https://b/${i}`,
  description: `Needs tenure of ${i + 1} years delivering APIs`,
  note: 'exp: unstated',
}));
let batchCalls = 0;
const batchRes = await applyOllamaExperienceTieBreaker(
  { passing: twentyUnstated, matched: [], stretch: [], unstated: twentyUnstated, mismatched: [] },
  fresherCandidate,
  {
    enabled: true,
    batchSize: 18,
    fetchFn: async (url) => {
      if (url.endsWith('/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'm' }] }) };
      batchCalls++;
      return { ok: true, json: async () => ({ message: { content: 'not valid json {{{' } }) };
    },
  },
);
assertEq(batchCalls, 2, 'splits 20 items into 2 batches at batchSize 18');
assertEq(batchRes.mismatched.length, 0, 'malformed JSON from Ollama fails open');
assertEq(batchRes.passing.length, 20, 'malformed JSON keeps all 20 items in passing');

// Unreachable Ollama fails open cleanly
const downRes = await applyOllamaExperienceTieBreaker(syntheticUnstated, fresherCandidate, {
  enabled: true,
  fetchFn: async () => { throw new Error('ECONNREFUSED'); },
});
assertEq(downRes.ollama.skipped, 'unreachable', 'unreachable Ollama reports skipped: unreachable');
assertEq(downRes.mismatched.length, 0, 'unreachable Ollama fails open with 0 exclusions');
assertEq(downRes.passing.length, 5, 'unreachable Ollama keeps every offer');

// 6. appendExperienceMismatches + loadCandidateExperience + end-to-end scan.mjs
const tmp = mkdtempSync(join(tmpdir(), 'career-ops-exp-'));
try {
  mkdirSync(join(tmp, 'data'), { recursive: true });
  mkdirSync(join(tmp, 'config'), { recursive: true });

  const mismatchFile = join(tmp, 'data', 'experience-mismatch.md');
  const firstAdded = await appendExperienceMismatches([
    {
      url: 'https://example.com/jobs/sr-1/',
      company: 'Acme',
      title: 'Senior Eng',
      location: 'Remote',
      experienceSource: 'regex',
      experienceQuote: 'Must have 5+ years of backend experience',
      note: 'exp required: 5+ yrs (profile: 0-2 yrs)',
    },
  ], { filePath: mismatchFile, date: '2026-12-21' });
  const dupAdded = await appendExperienceMismatches([
    { url: 'https://example.com/jobs/sr-1', company: 'Acme', title: 'Senior Eng', location: 'Remote', note: 'exp required: 5+ yrs (profile: 0-2 yrs)' },
  ], { filePath: mismatchFile, date: '2026-12-21' });
  assertEq(firstAdded, 1, 'appendExperienceMismatches writes first mismatch');
  assertEq(dupAdded, 0, 'appendExperienceMismatches dedups normalized URLs');
  const savedMismatch = readFileSync(mismatchFile, 'utf-8');
  if (savedMismatch.includes('source: regex') && savedMismatch.includes('quote: "Must have 5+ years of backend experience"')) {
    pass('appendExperienceMismatches persists source and verbatim quote');
  } else {
    fail(`appendExperienceMismatches missing source/quote:\n${savedMismatch}`);
  }

  const profilePath = join(tmp, 'config', 'profile.yml');
  writeFileSync(profilePath, 'experience:\n  min_years: 0\n  max_years: 2\n  ollama_fallback: false\n', 'utf-8');
  assertEq(loadCandidateExperience(profilePath)?.label, '0-2 yrs', 'loadCandidateExperience reads profile.yml');

  // Local-parser fixture returning match + unstated + mismatch
  const portalsPath = join(tmp, 'portals.yml');
  writeFileSync(portalsPath, [
    'title_filter:',
    '  positive: ["Software Engineer"]',
    'tracked_companies:',
    '  - name: ExpFixture',
    '    careers_url: https://jobs.example.com',
    '    parser:',
    '      command: node',
    '      script: tests/fixtures/experience-board.mjs',
  ].join('\n') + '\n', 'utf-8');

  const outPipeline = join(tmp, 'data', 'pipeline.md');
  const outMismatch = join(tmp, 'data', 'exp-mismatch-e2e.md');
  const outHistory = join(tmp, 'data', 'scan-history.tsv');

  const childEnv = { ...process.env };
  for (const k of ['CAREER_OPS_PORTALS', 'CAREER_OPS_PROFILE', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_EXPERIENCE_MISMATCH', 'CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR']) {
    delete childEnv[k];
  }

  const stdout = execFileSync(NODE, [join(ROOT, 'scan.mjs'), '--quiet'], {
    cwd: tmp,
    env: {
      ...childEnv,
      CAREER_OPS_ROOT: tmp,
      CAREER_OPS_PROFILE: profilePath,
      CAREER_OPS_PORTALS: portalsPath,
      CAREER_OPS_PIPELINE: outPipeline,
      CAREER_OPS_SCAN_HISTORY: outHistory,
      CAREER_OPS_EXPERIENCE_MISMATCH: outMismatch,
    },
    encoding: 'utf-8',
    timeout: 30_000,
  });

  const pipelineText = existsSync(outPipeline) ? readFileSync(outPipeline, 'utf-8') : '';
  const mismatchText = existsSync(outMismatch) ? readFileSync(outMismatch, 'utf-8') : '';

  if (pipelineText.includes('https://jobs.example.com/match') && pipelineText.includes('https://jobs.example.com/unstated') && !pipelineText.includes('https://jobs.example.com/mismatch')) {
    pass('scan.mjs puts matched + unstated links in pipeline.md and excludes mismatch');
  } else {
    fail(`scan.mjs pipeline.md segregation wrong:\n${pipelineText}`);
  }
  if (mismatchText.includes('https://jobs.example.com/mismatch') && !mismatchText.includes('/match') && !mismatchText.includes('/unstated')) {
    pass('scan.mjs writes ONLY experience-mismatch links to segregated mismatch file');
  } else {
    fail(`scan.mjs mismatch file wrong:\n${mismatchText}`);
  }
  if (mismatchText.includes('source: regex') && mismatchText.includes('quote: "')) {
    pass('scan.mjs records source and verbatim quote in mismatch file');
  } else {
    fail(`scan.mjs mismatch file missing source/quote:\n${mismatchText}`);
  }
  if (/Experience \(0-2 yrs\): 1 matched, 1 unstated \(kept\), 1 segregated/.test(stdout)) {
    pass('scan.mjs summary reports matched, unstated (kept), and segregated counts');
  } else {
    fail(`scan.mjs summary missing experience breakdown:\n${stdout}`);
  }

  // Disabled mode (no experience key in profile.yml): all 3 offers pass untagged
  const offProfile = join(tmp, 'config', 'profile-off.yml');
  const offPipeline = join(tmp, 'data', 'pipeline-off.md');
  const offMismatch = join(tmp, 'data', 'mismatch-off.md');
  const offHistory = join(tmp, 'data', 'history-off.tsv');
  writeFileSync(offProfile, '{}\n', 'utf-8');
  execFileSync(NODE, [join(ROOT, 'scan.mjs'), '--quiet'], {
    cwd: tmp,
    env: {
      ...childEnv,
      CAREER_OPS_ROOT: tmp,
      CAREER_OPS_PROFILE: offProfile,
      CAREER_OPS_PORTALS: portalsPath,
      CAREER_OPS_PIPELINE: offPipeline,
      CAREER_OPS_SCAN_HISTORY: offHistory,
      CAREER_OPS_EXPERIENCE_MISMATCH: offMismatch,
    },
    encoding: 'utf-8',
    timeout: 30_000,
  });
  const offText = readFileSync(offPipeline, 'utf-8');
  if (
    offText.includes('/match') &&
    offText.includes('/unstated') &&
    offText.includes('/mismatch') &&
    !offText.includes('exp:') &&
    !existsSync(offMismatch)
  ) {
    pass('scan.mjs leaves behavior unchanged (all links untagged, no mismatch file) when experience is unset');
  } else {
    fail(`scan.mjs disabled-mode behavior wrong:\n${offText}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
