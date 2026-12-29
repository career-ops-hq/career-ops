// tests/scan-url-dedup.test.mjs — the URL dedupe gate must recognize a posting
// it has already seen, whatever query string it arrives with and wherever the URL
// sits in the pipeline.md line that recorded it.
//
// Two halves, one gate:
//
// 1. `normalizeUrlForDedup` — the *value*: two spellings of one posting must
//    produce one key, and two postings must never collapse onto one.
// 2. `collectSeenUrls` over pipeline.md — the *shape*: six line shapes are
//    documented across the modes, and only the one `appendToPipeline` writes
//    leads with the URL. Anchoring the match to the checkbox found that one and
//    missed the rest, so a posting already sitting in the inbox under any other
//    shape was re-added on the next scan. These tests previously covered only
//    part 1, which is how five documented shapes drifted out of support unnoticed.
//
// Both halves guard the same asymmetry: a missed key re-adds a duplicate, but a
// *wrong* key silently hides a real job. Every boundary below — which characters
// end a URL, where the checkbox may sit — is pinned in the hiding direction.
//
// StepStone regenerates its `rltr` parameter on every request, so a dedup key that
// keeps it treats the same posting as new on each scan (one Vonovia posting was
// stored under three URLs across three scans, HDI and Lloyds under four each, and
// every re-add flowed into pipeline.md as a fresh offer to evaluate).
//
// DEDUP_STRIP_PARAMS is an allowlist rather than a blanket strip because the risk
// is asymmetric: an unstripped param leaves a visible duplicate, while stripping an
// identity-bearing one (Greenhouse's `gh_jid`) silently hides a real job. These
// tests pin both sides of that line.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { collectSeenUrls } from '../scan.mjs';

console.log('\nscan.mjs — normalizeUrlForDedup() ignores tracking params, preserves identity');
try {
  const { normalizeUrlForDedup, seenJobKey } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);

  // The reported bug: one StepStone posting, two scans, two `rltr` values.
  const SS = 'https://www.stepstone.de/stellenangebote--AI-Engineer-Berlin-Acme--12345-inline.html';
  const a = normalizeUrlForDedup(`${SS}?rltr=23_23_25_seorl_a_0_0_0_0_1_0`);
  const b = normalizeUrlForDedup(`${SS}?rltr=42_17_25_seorl_r_0_0_0_0_1_0`);
  if (a === b && a === normalizeUrlForDedup(SS)) pass('rltr variants collapse onto the bare posting key');
  else fail(`rltr = ${JSON.stringify({ a, b, bare: normalizeUrlForDedup(SS) })}`);

  // utm_* are analytics only.
  const utm = normalizeUrlForDedup('https://jobs.example.com/j/7?utm_source=x&utm_medium=y&utm_campaign=z');
  if (utm === 'https://jobs.example.com/j/7') pass('utm_* parameters are stripped');
  else fail(`utm = ${utm}`);

  // Identity-bearing params MUST survive: collapsing two real postings would
  // silently hide a job, which is worse than re-adding a duplicate.
  const gh1 = normalizeUrlForDedup('https://boards.greenhouse.io/acme/jobs/1?gh_jid=1');
  const gh2 = normalizeUrlForDedup('https://boards.greenhouse.io/acme/jobs/1?gh_jid=2');
  if (gh1 !== gh2) pass('identity params (gh_jid) stay distinct');
  else fail(`collapsed distinct gh_jid postings onto ${gh1}`);

  // SPA job routes carry identity in the fragment. Dropping every fragment
  // makes distinct postings on the same tenant path compare equal.
  const hashJob1 = normalizeUrlForDedup('https://jobs.example.com/careers#/job/123');
  const hashJob2 = normalizeUrlForDedup('https://jobs.example.com/careers#/jobs/456');
  if (hashJob1 !== hashJob2) pass('recognized hash-route job IDs stay distinct');
  else fail(`collapsed distinct hash-route postings onto ${hashJob1}`);

  const preExistingInternalParam = normalizeUrlForDedup(
    'https://jobs.example.com/careers?_career_ops_fragment_job_id=query-id#/jobs/hash-id',
  );
  const fragmentParams = new URL(preExistingInternalParam).searchParams.getAll('_career_ops_fragment_job_id');
  if (fragmentParams.includes('query-id') && fragmentParams.includes('hash-id')) {
    pass('pre-existing internal fragment key is preserved beside promoted hash job ID');
  } else {
    fail(`pre-existing fragment query key was overwritten: ${preExistingInternalParam}`);
  }

  const cosmeticHash = normalizeUrlForDedup('https://jobs.example.com/careers#apply');
  const fragmentFree = normalizeUrlForDedup('https://jobs.example.com/careers');
  if (cosmeticHash === fragmentFree) pass('cosmetic fragments still collapse onto the fragment-free key');
  else fail(`cosmetic fragment changed the key: ${JSON.stringify({ cosmeticHash, fragmentFree })}`);

  // A company-site gh_jid is the Greenhouse posting, so tracking params drop
  // and the board URL for that id is the same key. A different id stays apart
  // (asserted above).
  const mixedUrl = normalizeUrlForDedup('https://jobs.example.com/j?gh_jid=9&rltr=abc&utm_source=feed');
  const boardUrl = normalizeUrlForDedup('https://boards.greenhouse.io/acme/jobs/9');
  if (mixedUrl.includes('gh_jid=9') && boardUrl.includes('gh_jid') === false && boardUrl.includes('boards.greenhouse.io')) {
    pass('normalizeUrlForDedup stays a URL and keeps gh_jid');
  } else fail(`URL shape = ${JSON.stringify({ mixedUrl, boardUrl })}`);
  const mixed = seenJobKey('https://jobs.example.com/j?gh_jid=9&rltr=abc&utm_source=feed');
  const board = seenJobKey('https://boards.greenhouse.io/acme/jobs/9');
  if (mixed === 'greenhouse:9' && mixed === board) pass('gh_jid and the Greenhouse board URL share one same-job key');
  else fail(`mixed query = ${JSON.stringify({ mixed, board })}`);

  // Untracked URLs must keep matching what is already in scan-history.
  const plain = 'https://jobs.ashbyhq.com/acme/abc-123';
  if (normalizeUrlForDedup(plain) === plain) pass('a tracking-free URL is left unchanged');
  else fail(`plain = ${normalizeUrlForDedup(plain)}`);

  // pipeline.md supports `local:jds/foo.md`. `local:` is a valid URL scheme, so this
  // parses and round-trips unchanged rather than hitting the catch — either way the
  // key must equal the input, or a local JD would be re-added on every scan.
  const local = 'local:jds/acme-ai-engineer.md';
  if (normalizeUrlForDedup(local) === local) pass('local: pipeline entries round-trip unchanged');
  else fail(`local = ${normalizeUrlForDedup(local)}`);

  // A genuinely unparseable value (no scheme) is what the catch actually handles.
  const bare = 'jds/acme-ai-engineer.md';
  if (normalizeUrlForDedup(bare) === bare) pass('scheme-less values pass through unchanged');
  else fail(`scheme-less = ${normalizeUrlForDedup(bare)}`);

  // Empty and nullish input is returned as-is, so a blank history cell never
  // becomes the shared key that every other blank cell dedups against.
  if (normalizeUrlForDedup('') === '' && normalizeUrlForDedup(null) === null && normalizeUrlForDedup(undefined) === undefined) {
    pass('empty/nullish input is returned unchanged');
  } else {
    fail('empty/nullish input should be returned unchanged');
  }
} catch (err) {
  fail(`scan.mjs normalizeUrlForDedup tests crashed: ${err && err.message}`);
}

console.log('\nscan.mjs — collectSeenUrls() finds the URL in every documented pipeline.md shape');
try {
  const { normalizeUrlForDedup, seenJobKey } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);

  // Transcribed from the docs that specify each shape, so these fail if the
  // documented format changes. Only the first leads with the URL.
  const SHAPES = [
    // modes/pipeline.md → "Format of pipeline.md" (what appendToPipeline writes).
    ['- [ ] https://boards.greenhouse.io/acme/jobs/1 | Acme Corp | Staff Engineer',
      'https://boards.greenhouse.io/acme/jobs/1', 'pending entry (URL first)'],
    // modes/pipeline.md → workflow step 2f and the "Processed" example.
    ['- [x] #143 | https://jobs.example.com/posting/2 | Acme Corp | AI PM | 4.2/5 | PDF ✅',
      'https://jobs.example.com/posting/2', 'processed entry led by a report number'],
    // reconcile-pipeline.mjs → the line it writes when moving an entry to Processed.
    // The report link is not a URL, so the gate must not stop at the first `(`…`)`.
    ['- [x] [144](reports/144-acme-2026-01-01.md) | https://jobs.example.com/posting/3 | Acme Corp | Solutions Architect | 3.1/5 | PDF ❌',
      'https://jobs.example.com/posting/3', 'processed entry led by a report link'],
    // modes/pipeline.md → pre-screen gate.
    ['- [x] #-- | https://jobs.example.com/posting/4 | skipped (pre-screen mismatch: not a North Star archetype)',
      'https://jobs.example.com/posting/4', 'pre-screen discard'],
    // modes/pipeline.md → liveness sweep step 3. The `~~` wrapper must not be
    // absorbed into the URL, or the key would never match the live posting.
    ['- [x] ~~https://jobs.example.com/posting/5 | Acme Corp | Backend Engineer~~ — posting expired (liveness sweep)',
      'https://jobs.example.com/posting/5', 'expired entry with a URL'],
    // modes/oferta.md → liveness gate; modes/auto-pipeline.md → Step 0.5 / 0.6.
    // No URL at all — nothing to seed, and nothing to crash on.
    ['- [x] ~~Acme Corp | Data Engineer~~ — oferta nieaktywna', null, 'expired entry without a URL'],
  ];

  // `collectSeenUrls` takes the source texts directly (#2382), so pipeline.md
  // parsing is testable without touching the filesystem at all.
  const seenUrlsFor = (pipelineText) => collectSeenUrls({ pipelineText }).seen;

  const seen = seenUrlsFor(SHAPES.map(([line]) => line).join('\n') + '\n');

  for (const [, url, label] of SHAPES) {
    if (!url) continue;
    if (seen.has(seenJobKey(url))) pass(`pipeline.md: ${label} reaches the URL gate`);
    else fail(`pipeline.md: ${label} did not reach the URL gate — ${url} is missing`);
  }

  // Exact size, not just membership: a truncated or over-greedy match would add a
  // near-miss key alongside the right one and still pass every check above.
  const expected = SHAPES.filter(([, url]) => url).length;
  if (seen.size === expected) pass(`pipeline.md: ${expected} URL-bearing shapes seed exactly ${expected} keys`);
  else fail(`expected ${expected} keys, got ${seen.size}: [${[...seen].join(', ')}]`);

  // Where the checkbox may sit. Matching the URL anywhere in the line only works
  // if the checkbox itself is anchored: pipeline.md is hand-edited, and a note
  // that merely contains checkbox syntax must not seed the link it mentions —
  // a false dedupe hides a live posting, which is the costlier direction of
  // error. Indented entries still count, as they did when the URL had to sit
  // immediately after the checkbox.
  const prose = 'Reminder: - [ ] chase the recruiter, posting is https://jobs.example.com/posting/9 (still open)';
  if (seenUrlsFor(prose + '\n').size === 0) pass('pipeline.md: mid-line checkbox syntax in prose seeds nothing');
  else fail(`prose line seeded a URL: [${[...seenUrlsFor(prose + '\n')].join(', ')}]`);

  const indented = '  - [ ] https://jobs.example.com/posting/10 | Acme Corp | Staff Engineer';
  if (seenUrlsFor(indented + '\n').has(seenJobKey('https://jobs.example.com/posting/10'))) {
    pass('pipeline.md: an indented entry still reaches the URL gate');
  } else {
    fail('indented entry did not reach the URL gate');
  }

  // Where the URL may END. Only whitespace and `|` terminate it: `|` cannot
  // appear unencoded in a URL and is this format's separator. Excluding any
  // legal URL character instead truncates the key, which is the expensive
  // direction twice over — the entry stops deduping, *and* the truncated prefix
  // enters the seen-set, so every other posting on that host false-dedupes
  // against it. `~` is RFC 3986 unreserved (`~user` paths) and `)` is a
  // sub-delim (parenthesised region suffixes); both are ordinary URL characters.
  for (const [url, label] of [
    ['https://jobs.example.com/~acme/jobs/11', 'a tilde path survives intact'],
    ['https://jobs.example.com/jobs/12(eu)', 'a parenthesised suffix survives intact'],
  ]) {
    const got = seenUrlsFor(`- [ ] ${url} | Acme Corp | Staff Engineer\n`);
    if (got.size === 1 && got.has(seenJobKey(url))) pass(`pipeline.md: ${label}`);
    else fail(`${label} — expected [${seenJobKey(url)}], got [${[...got].join(', ')}]`);
  }
} catch (err) {
  fail(`scan.mjs collectSeenUrls tests crashed: ${err && err.message}`);
}

console.log('\nscan.mjs — one Microsoft requisition, one dedup key in either URL shape');
try {
  const { normalizeUrlForDedup, seenJobKey } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const job = 'https://apply.careers.microsoft.com/careers/job/1970000000000001';
  const pid = 'https://apply.careers.microsoft.com/careers?pid=1970000000000001&domain=microsoft.com&hl=en';
  const other = 'https://apply.careers.microsoft.com/careers?pid=1970000000000002&domain=microsoft.com';
  if (normalizeUrlForDedup(job) === normalizeUrlForDedup(pid) && seenJobKey(job) === seenJobKey(pid)) {
    pass('the job-path and pid shapes share one scan dedup key');
  } else fail(`Microsoft keys differ: ${JSON.stringify({ a: seenJobKey(job), b: seenJobKey(pid) })}`);
  const dotted = 'https://apply.careers.microsoft.com./careers/job/1970000000000001';
  if (normalizeUrlForDedup(dotted) === normalizeUrlForDedup(pid) && seenJobKey(dotted) === seenJobKey(pid)) {
    pass('a trailing-dot Microsoft host gets the same scan dedup key');
  } else fail(`trailing-dot Microsoft host keys differ: ${JSON.stringify({ a: normalizeUrlForDedup(dotted), b: normalizeUrlForDedup(pid) })}`);
  const tagged = 'https://apply.careers.microsoft.com/careers/job/1970000000000001?gh_jid=42';
  if (seenJobKey(tagged) === seenJobKey(pid)) pass('a Microsoft link carrying a gh_jid keeps the pid scan key');
  else fail(`gh_jid Microsoft link keys differ: ${JSON.stringify({ a: seenJobKey(tagged), b: seenJobKey(pid) })}`);
  if (seenJobKey(pid) !== seenJobKey(other) && normalizeUrlForDedup(pid) !== normalizeUrlForDedup(other)) {
    pass('a different Microsoft pid is a different posting');
  } else fail('two Microsoft pids collapsed onto one key');
  const { seen } = collectSeenUrls({ pipelineText: `- [x] ${job} | Microsoft | Software Engineer II\n` });
  if (seen.has(seenJobKey(pid))) pass('a pipeline.md row in the job-path shape recognises the feed shape');
  else fail('feed-shape Microsoft URL not recognised against a job-path row in pipeline.md');
} catch (err) {
  fail(`scan.mjs Microsoft dedup tests crashed: ${err && err.message}`);
}

console.log('\nscan.mjs — two jobs named only after the # are not one seen job');
try {
  const { seenJobKey } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const link = (id) => `https://careers.acme.example/#/position/${id}`;
  const { seen } = collectSeenUrls({ pipelineText: `- [x] ${link(101)} | Acme | Data Engineer\n` });
  if (!seen.has(seenJobKey(link(202)))) pass('another job on the same site is still new to the scan');
  else fail('a job was skipped because another job on its site had been seen');
  if (seen.has(seenJobKey(`https://careers.acme.example/?utm_source=x#/position/101/`))) pass('the job itself is still recognised');
  else fail(`the seen job was not recognised: ${JSON.stringify([...seen])}`);
} catch (err) {
  fail(`scan.mjs hash-route dedup tests crashed: ${err && err.message}`);
}
