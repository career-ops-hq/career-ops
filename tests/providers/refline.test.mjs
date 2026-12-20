// tests/providers/refline.test.mjs — Refline (Swiss public-sector / cantonal ATS).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — refline (apply.refline.ch Talent Gateway)');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/refline.mjs')).href);
  const refline = mod.default;
  const { resolveBoard, searchUrl, parseJobs, parsePublished, isSbrowserSkin } = mod;

  if (refline.id === 'refline') pass('refline.id is "refline"');
  else fail(`refline.id is ${JSON.stringify(refline.id)}`);

  // ── resolveBoard / detect ────────────────────────────────────────────
  const wsl = resolveBoard({ careers_url: 'https://apply.refline.ch/273855/search.html' });
  if (wsl && wsl.origin === 'https://apply.refline.ch' && wsl.tenant === '273855') {
    pass('resolveBoard() reads the tenant id out of the path');
  } else {
    fail(`resolveBoard() wrong: ${JSON.stringify(wsl)}`);
  }

  // The origin is REBUILT from the hostname, so a port cannot survive.
  const ported = resolveBoard({ careers_url: 'https://apply.refline.ch:8443/273855/search.html' });
  if (ported && ported.origin === 'https://apply.refline.ch') {
    pass('resolveBoard() drops a port by rebuilding the origin from the hostname');
  } else {
    fail(`resolveBoard() kept a port: ${JSON.stringify(ported)}`);
  }

  // Host allowlist is anchored on both ends.
  const rejects = [
    'https://apply.refline.ch.evil.example/273855/search.html',
    'https://evilrefline.ch/273855/search.html',
    'https://reflineXch/273855/search.html',
    'http://apply.refline.ch/273855/search.html',
    'ftp://apply.refline.ch/273855/search.html',
    'not a url',
  ];
  if (rejects.every((u) => resolveBoard({ careers_url: u }) === null)) {
    pass('resolveBoard() rejects look-alike hosts, non-https and malformed urls');
  } else {
    const leaked = rejects.filter((u) => resolveBoard({ careers_url: u }) !== null);
    fail(`resolveBoard() accepted: ${leaked.join(', ')}`);
  }

  // A refline host with no tenant id in the path is not a board.
  if (
    resolveBoard({ careers_url: 'https://apply.refline.ch/' }) === null &&
    resolveBoard({ careers_url: 'https://apply.refline.ch/abc/search.html' }) === null &&
    resolveBoard({ careers_url: 'https://apply.refline.ch/12/search.html' }) === null
  ) {
    pass('resolveBoard() requires a 4-12 digit tenant id');
  } else {
    fail('resolveBoard() accepted a board with no usable tenant id');
  }

  // An explicit tenant overrides the path (branded wrappers, deep permalinks).
  const configured = resolveBoard({
    careers_url: 'https://apply.refline.ch/999999/9/pub/1/index.html',
    refline: { tenant: '673276' },
  });
  if (configured && configured.tenant === '673276') {
    pass('resolveBoard() honours an explicit refline.tenant over the path');
  } else {
    fail(`resolveBoard() ignored refline.tenant: ${JSON.stringify(configured)}`);
  }

  if (refline.detect({ careers_url: 'https://apply.refline.ch/273855/search.html' })?.url
      === 'https://apply.refline.ch/273855/search.html?form.buttons.query=1&lang=en') {
    pass('detect() claims a refline board at its query-submit url');
  } else {
    fail('detect() did not return the expected search url');
  }

  if (refline.detect({ careers_url: 'https://boards.greenhouse.io/acme' }) === null) {
    pass('detect() leaves a non-refline board alone');
  } else {
    fail('detect() claimed a non-refline board');
  }

  if (searchUrl('https://apply.refline.ch', '273855').includes('form.buttons.query=1')) {
    pass('searchUrl() carries the form submit parameter that renders the table');
  } else {
    fail('searchUrl() is missing form.buttons.query=1');
  }

  // ── parsePublished ───────────────────────────────────────────────────
  if (parsePublished('04.11.2026') === Date.UTC(2026, 10, 4)) {
    pass('parsePublished() reads dd.mm.yyyy as UTC midnight');
  } else {
    fail(`parsePublished('04.11.2026') = ${parsePublished('04.11.2026')}`);
  }

  if (
    parsePublished('31.02.2026') === undefined &&
    parsePublished('00.11.2026') === undefined &&
    parsePublished('04.13.2026') === undefined &&
    parsePublished('2026-11-04') === undefined &&
    parsePublished('') === undefined
  ) {
    pass('parsePublished() rejects impossible and foreign date shapes');
  } else {
    fail('parsePublished() accepted an invalid date');
  }

  // ── parseJobs ────────────────────────────────────────────────────────
  // Shape taken from a live WSL response (2026-12-13).
  const table = `
    <table class="jquery-tablesorter">
      <thead><tr><th class="position">Position</th></tr></thead>
      <tbody>
        <tr>
          <td class="position"><a href="https://apply.refline.ch/273855/1918/pub/1/index.html" target="_blank">PostDoc in Optical &amp; Microwave Remote Sensing 80-100% (f/m/d)</a></td>
          <td class="workload">80% - 100%</td>
          <td class="workplace">Birmensdorf</td>
          <td class="published">04.11.2026</td>
        </tr>
        <tr>
          <td class="position"><a href="/273855/1923/pub/1/index.html">Datenbankadministrator/-in PostgreSQL</a></td>
          <td class="workload">100%</td>
          <td class="workplace">SLF Davos</td>
          <td class="published">nicht angegeben</td>
        </tr>
      </tbody>
    </table>`;
  const jobs = parseJobs(table, 'https://apply.refline.ch', 'WSL');
  if (jobs.length === 2) pass('parseJobs() returns one job per table row');
  else fail(`parseJobs() returned ${jobs.length} jobs`);

  const [first, second] = jobs;
  if (
    first?.title === 'PostDoc in Optical & Microwave Remote Sensing 80-100% (f/m/d)' &&
    first?.url === 'https://apply.refline.ch/273855/1918/pub/1/index.html' &&
    first?.company === 'WSL' &&
    first?.location === 'Birmensdorf' &&
    first?.postedAt === Date.UTC(2026, 10, 4)
  ) {
    pass('parseJobs() maps title, url, company, location and postedAt, decoding entities');
  } else {
    fail(`parseJobs() first row wrong: ${JSON.stringify(first)}`);
  }

  if (second?.url === 'https://apply.refline.ch/273855/1923/pub/1/index.html'
      && !('postedAt' in second)) {
    pass('parseJobs() resolves a relative href and omits postedAt for an unparseable date');
  } else {
    fail(`parseJobs() second row wrong: ${JSON.stringify(second)}`);
  }

  // An empty board is an answer, not a parse failure.
  const emptyPage = '<div>Derzeit sind keine Stellenangebote verf&uuml;gbar.</div>';
  if (parseJobs(emptyPage, 'https://apply.refline.ch', 'ZKB').length === 0) {
    pass('parseJobs() returns [] for an empty board instead of throwing');
  } else {
    fail('parseJobs() invented rows for an empty board');
  }

  // Malformed rows are skipped, not fatal, and off-host hrefs never escape.
  const hostile = `
    <tr><td class="position"><a href="https://evil.example/x">Phish</a></td></tr>
    <tr><td class="position"><a href="javascript:alert(1)">Bad scheme</a></td></tr>
    <tr><td class="position"><a href="https://apply.refline.ch/1/2/pub/1/index.html"></a></td></tr>
    <tr><td class="workload">100%</td></tr>
    <tr><td class="position"><a href="https://apply.refline.ch/273855/1/pub/1/index.html">Real</a></td></tr>
    <tr><td class="position"><a href="https://apply.refline.ch/273855/1/pub/1/index.html">Real duplicate</a></td></tr>`;
  const safe = parseJobs(hostile, 'https://apply.refline.ch', 'WSL');
  if (safe.length === 1 && safe[0].title === 'Real') {
    pass('parseJobs() drops off-host, bad-scheme, titleless and duplicate rows');
  } else {
    fail(`parseJobs() hostile input gave: ${JSON.stringify(safe)}`);
  }

  if (isSbrowserSkin('<script>proxy.j01FormProcessor(data)</script>') && !isSbrowserSkin('<table>')) {
    pass('isSbrowserSkin() recognises the JSON-RPC skin');
  } else {
    fail('isSbrowserSkin() misread the skin');
  }

  // ── fetch(): guard runs before any network call ──────────────────────
  let called = false;
  const spyCtx = { fetchText: async () => { called = true; return ''; } };
  try {
    await refline.fetch({ name: 'Evil', careers_url: 'https://evilrefline.ch/273855/search.html' }, spyCtx);
    fail('fetch() did not throw on a disallowed host');
  } catch (err) {
    if (!called && /cannot derive a Refline board URL/.test(String(err.message))) {
      pass('fetch() throws on a disallowed host before calling ctx.fetchText');
    } else {
      fail(`fetch() guard wrong (called=${called}): ${err.message}`);
    }
  }

  // ── fetch(): classic skin ────────────────────────────────────────────
  /** @type {string[]} */
  const urls = [];
  const classicCtx = {
    fetchText: async (url, opts) => {
      urls.push(url);
      if (opts?.redirect !== 'error') throw new Error('refline must not follow redirects');
      return table;
    },
  };
  const classic = await refline.fetch(
    { name: 'WSL', careers_url: 'https://apply.refline.ch/273855/search.html' },
    classicCtx,
  );
  if (classic.length === 2 && urls.length === 1 && urls[0].includes('form.buttons.query=1')) {
    pass('fetch() reads the classic skin in one request with redirect:error');
  } else {
    fail(`fetch() classic wrong: ${classic.length} jobs over ${urls.length} requests`);
  }

  // ── fetch(): sbrowser skin falls back to JSON-RPC ────────────────────
  /** @type {any[]} */
  const calls = [];
  const rpcCtx = {
    fetchText: async (url, opts) => {
      calls.push({ url, method: opts?.method, ct: opts?.headers?.['content-type'], body: opts?.body });
      if (opts?.method === 'POST') {
        return JSON.stringify({ jsonrpc: '2.0', result: { content: table } });
      }
      return '<html><script>proxy.j01FormProcessor(data)</script></html>';
    },
  };
  const viaRpc = await refline.fetch(
    { name: 'ZKB', careers_url: 'https://apply.refline.ch/792841/search.html' },
    rpcCtx,
  );
  const post = calls.find((c) => c.method === 'POST');
  const params = post ? JSON.parse(post.body).params : null;
  if (
    viaRpc.length === 2 &&
    post &&
    post.ct === 'application/json-rpc' &&
    params && !Array.isArray(params) &&
    params.j01FormHandlerName === 'doSearch'
  ) {
    pass('fetch() falls back to JSON-RPC with a bare params object and application/json-rpc');
  } else {
    fail(`fetch() rpc fallback wrong: ${viaRpc.length} jobs, post=${JSON.stringify(post)}`);
  }

  // A non-JSON reply on the fallback is empty, not a crash.
  const brokenRpc = {
    fetchText: async (url, opts) =>
      (opts?.method === 'POST' ? '<html>not json</html>' : '<script>j01FormProcessor</script>'),
  };
  const broken = await refline.fetch(
    { name: 'ZKB', careers_url: 'https://apply.refline.ch/792841/search.html' },
    brokenRpc,
  );
  if (Array.isArray(broken) && broken.length === 0) {
    pass('fetch() returns [] when the JSON-RPC reply is not JSON');
  } else {
    fail(`fetch() broke on a non-JSON rpc reply: ${JSON.stringify(broken)}`);
  }
} catch (err) {
  fail(`refline provider test threw: ${err.message}`);
}
