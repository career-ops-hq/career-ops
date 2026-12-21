// tests/providers/ethz.test.mjs — ETH Zurich's own job portal (jobs.ethz.ch).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — ethz (jobs.ethz.ch)');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/ethz.mjs')).href);
  const ethz = mod.default;
  const { isEthzBoard, parseJobs, parseLocation, parsePostedAt } = mod;

  if (ethz.id === 'ethz') pass('ethz.id is "ethz"');
  else fail(`ethz.id is ${JSON.stringify(ethz.id)}`);

  // ── detect ───────────────────────────────────────────────────────────
  if (
    isEthzBoard({ careers_url: 'https://jobs.ethz.ch' }) &&
    isEthzBoard({ careers_url: 'https://jobs.ethz.ch/' }) &&
    isEthzBoard({ careers_url: 'https://JOBS.ETHZ.CH/site/index' })
  ) {
    pass('isEthzBoard() accepts the board host in any casing and at any path');
  } else {
    fail('isEthzBoard() rejected a valid jobs.ethz.ch url');
  }

  const rejects = [
    'https://jobs.ethz.ch.evil.example/',
    'https://notjobs.ethz.ch/',
    'https://ethz.ch/',
    'http://jobs.ethz.ch/',
    'not a url',
  ];
  if (rejects.every((u) => isEthzBoard({ careers_url: u }) === false)) {
    pass('isEthzBoard() rejects look-alike hosts, the bare domain and non-https');
  } else {
    fail(`isEthzBoard() accepted: ${rejects.filter((u) => isEthzBoard({ careers_url: u })).join(', ')}`);
  }

  if (ethz.detect({ careers_url: 'https://jobs.ethz.ch' })?.url === 'https://jobs.ethz.ch/?language=en') {
    pass('detect() claims the board at its English listing url');
  } else {
    fail(`detect() returned ${JSON.stringify(ethz.detect({ careers_url: 'https://jobs.ethz.ch' }))}`);
  }

  if (ethz.detect({ careers_url: 'https://boards.greenhouse.io/acme' }) === null) {
    pass('detect() leaves a foreign board alone');
  } else {
    fail('detect() claimed a foreign board');
  }

  // ── parseLocation ────────────────────────────────────────────────────
  if (
    parseLocation('100%, Zurich, fixed-term') === 'Zurich' &&
    parseLocation('80%-100%, Zürich, unbefristet') === 'Zürich' &&
    parseLocation('50% - 60%, Basel, permanent') === 'Basel' &&
    parseLocation('Basel, Lehrstelle') === 'Basel'
  ) {
    pass('parseLocation() keeps the place and drops workload and contract words');
  } else {
    fail(`parseLocation() wrong: ${parseLocation('100%, Zurich, fixed-term')} / ${parseLocation('Basel, Lehrstelle')}`);
  }

  if (parseLocation('100%, fixed-term') === '' && parseLocation('') === '') {
    pass('parseLocation() returns empty rather than guessing a place');
  } else {
    fail(`parseLocation() invented a place: ${JSON.stringify(parseLocation('100%, fixed-term'))}`);
  }

  // ── parsePostedAt ────────────────────────────────────────────────────
  if (parsePostedAt('11.12.2026 | Department of Architecture (D-ARCH)') === Date.UTC(2026, 11, 11)) {
    pass('parsePostedAt() reads the date out of the meta cell');
  } else {
    fail(`parsePostedAt() = ${parsePostedAt('11.12.2026 | Department of Architecture (D-ARCH)')}`);
  }

  if (
    parsePostedAt('31.02.2026') === undefined &&
    parsePostedAt('Department of Architecture') === undefined
  ) {
    pass('parsePostedAt() rejects an impossible date and a cell with none');
  } else {
    fail('parsePostedAt() accepted an invalid date');
  }

  // ── parseJobs ────────────────────────────────────────────────────────
  // Markup copied from the live board (2026-12-13).
  const page = `
  <ul id="w1" class="job-ad__wrapper">
  <div data-key="12334">
  <li class="job-ad__item__wrapper" role="article">
    <a href="/job/view/JOPG_ethz_q8Od9TRfcXasHnztUF" class="job-ad__item__link" target="_blank">
      <div>
        <h3 class="job-ad__item__title">
          Postdoctoral Researcher &amp; Coordinator &ndash; Intelligent Buildings (SNSF)        </h3>
        <div class="job-ad__item__details">
          100%, Zurich, fixed-term        </div>
        <div class="job-ad__item__company">
          11.12.2026                 |                 Department of Architecture (D-ARCH)        </div>
      </div>
    </a>
  </li>
  </div>
  <div data-key="12279">
  <li class="job-ad__item__wrapper" role="article">
    <a href="/job/view/12279" class="job-ad__item__link">
      <div>
        <h3 class="job-ad__item__title">Internship Image-Based Measurement System</h3>
        <div class="job-ad__item__details">100%, Zurich, fixed-term</div>
        <div class="job-ad__item__company">Department of Mechanical Engineering</div>
      </div>
    </a>
  </li>
  </div>
  </ul>`;

  const jobs = parseJobs(page, 'ETH Zurich');
  if (jobs.length === 2) pass('parseJobs() returns one job per data-key block');
  else fail(`parseJobs() returned ${jobs.length} jobs`);

  const [first, second] = jobs;
  if (
    first?.title === 'Postdoctoral Researcher & Coordinator – Intelligent Buildings (SNSF)' &&
    first?.url === 'https://jobs.ethz.ch/job/view/JOPG_ethz_q8Od9TRfcXasHnztUF' &&
    first?.company === 'ETH Zurich' &&
    first?.location === 'Zurich' &&
    first?.postedAt === Date.UTC(2026, 11, 11)
  ) {
    pass('parseJobs() maps title, absolute url, company, location and postedAt');
  } else {
    fail(`parseJobs() first row wrong: ${JSON.stringify(first)}`);
  }

  if (
    first?.listingIdentity?.ats_provider === 'ethz' &&
    first?.listingIdentity?.board_slug === 'jobs.ethz.ch' &&
    first?.listingIdentity?.posting_id === '12334'
  ) {
    pass('parseJobs() sets listingIdentity from the board\'s own data-key');
  } else {
    fail(`parseJobs() listingIdentity wrong: ${JSON.stringify(first?.listingIdentity)}`);
  }

  // A card with no date keeps the posting and omits postedAt.
  if (second && !('postedAt' in second) && second.title === 'Internship Image-Based Measurement System') {
    pass('parseJobs() keeps a dateless posting and omits postedAt');
  } else {
    fail(`parseJobs() second row wrong: ${JSON.stringify(second)}`);
  }

  // Hostile and malformed cards.
  const hostile = `
    <div data-key="1"><a href="https://evil.example/job/view/x"><h3 class="job-ad__item__title">Phish</h3></a></div>
    <div data-key="2"><a href="/job/view/ok"><h3 class="job-ad__item__title"></h3></a></div>
    <div data-key="3"><h3 class="job-ad__item__title">No link</h3></div>
    <div data-key="4"><a href="/job/view/real"><h3 class="job-ad__item__title">Real</h3></a></div>
    <div data-key="5"><a href="/job/view/real"><h3 class="job-ad__item__title">Real duplicate</h3></a></div>`;
  const safe = parseJobs(hostile, 'ETH Zurich');
  if (safe.length === 1 && safe[0].title === 'Real') {
    pass('parseJobs() drops off-host, titleless, linkless and duplicate cards');
  } else {
    fail(`parseJobs() hostile input gave: ${JSON.stringify(safe)}`);
  }

  if (parseJobs('<html><body>no postings</body></html>', 'ETH Zurich').length === 0) {
    pass('parseJobs() returns [] for a page with no postings');
  } else {
    fail('parseJobs() invented postings');
  }

  // ── fetch ────────────────────────────────────────────────────────────
  let called = false;
  try {
    await ethz.fetch({ name: 'Evil', careers_url: 'https://notjobs.ethz.ch/' },
      { fetchText: async () => { called = true; return ''; } });
    fail('fetch() did not throw on a foreign host');
  } catch (err) {
    if (!called && /not an ETH Zurich job board url/.test(String(err.message))) {
      pass('fetch() throws on a foreign host before calling ctx.fetchText');
    } else {
      fail(`fetch() guard wrong (called=${called}): ${err.message}`);
    }
  }

  /** @type {any[]} */
  const calls = [];
  const jobsOut = await ethz.fetch({ name: 'ETH Zurich', careers_url: 'https://jobs.ethz.ch' }, {
    fetchText: async (url, opts) => { calls.push({ url, redirect: opts?.redirect }); return page; },
  });
  if (
    jobsOut.length === 2 &&
    calls.length === 1 &&
    calls[0].url === 'https://jobs.ethz.ch/?language=en' &&
    calls[0].redirect === 'error'
  ) {
    pass('fetch() reads the whole board in one request with redirect:error');
  } else {
    fail(`fetch() wrong: ${jobsOut.length} jobs over ${JSON.stringify(calls)}`);
  }

  // An explicit provider: ethz entry works even without a careers_url.
  const explicit = await ethz.fetch({ name: 'ETH Zurich', provider: 'ethz' }, {
    fetchText: async () => page,
  });
  if (explicit.length === 2) pass('fetch() honours an explicit provider: ethz entry');
  else fail(`fetch() rejected an explicit provider entry: ${explicit.length} jobs`);
} catch (err) {
  fail(`ethz provider test threw: ${err.message}`);
}
