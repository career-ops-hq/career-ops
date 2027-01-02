// tests/batch-runner-jd-prefetch.test.mjs — pins the JD pre-fetch logic added
// in fix #2492.
//
// THE BUG THIS PINS
//
// process_offer() in batch/batch-runner.sh created a temp file with mktemp but
// never wrote to it. Workers always found an empty $jd_file and fell through to
// WebFetch (batch-prompt.md Step 1 fallback). WebFetch is unreliable on
// JS-rendered boards (Phenom, Workday, iCIMS): it returns the JS shell rather
// than the JD text. 35 of 251 offers failed in the original report.
//
// The fix adds a curl pre-fetch + a word-count sufficiency check:
//   - curl writes the raw HTML into $jd_file in one round-trip
//   - node strips HTML tags and counts visible words
//   - < 80 words → likely a JS shell → truncate to 0 bytes → WebFetch fallback
//   - curl absent or failing → $jd_file stays empty → WebFetch fallback
//
// Tests extract the real bash snippets from batch-runner.sh so the tests and
// the implementation can never drift apart.
import { pass, fail, rmSync, getBash } from './helpers.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync, mkdtempSync as _mdt } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf-8').replace(/\r\n/g, '\n');

// Extract the curl prefetch block once so flag assertions target only that region,
// not unrelated SRC matches that happen to share flag names.
const curlPrefetchBlock = (() => {
  const m = SRC.match(/if command -v curl >\/dev\/null 2>&1; then[\s\S]*?\n  fi\n/);
  if (!m) throw new Error('Missing curl prefetch block');
  return m[0];
})();

console.log('\nbatch-runner.sh — JD pre-fetch (issue #2492)');

// A board that sets a fixed cookie with JavaScript before serving any page
// (lib/site-cookies.mjs) needs it on every curl hop, or the prefetch reads the
// cookie-setting page. Net-Empregos postings all failed that way on 2026-12-09.
if (
  /_site_cookie="\$\(node "\$PROJECT_DIR\/lib\/site-cookies\.mjs" "\$current_url"/.test(curlPrefetchBlock) &&
  /\$\{_site_cookie:\+--cookie "\$_site_cookie"\}/.test(curlPrefetchBlock)
) {
  pass('curl prefetch sends the site cookie from lib/site-cookies.mjs on every hop');
} else {
  fail('curl prefetch must ask lib/site-cookies.mjs for each hop and pass --cookie when it answers');
}

// ── presence checks ─────────────────────────────────────────────────────────

// The comment must reference #2492 for git-blame traceability.
if (/#2492/.test(SRC)) {
  pass('batch-runner.sh references issue #2492 in the prefetch comment');
} else {
  fail('issue reference #2492 is missing — hard to trace the reason for this block later');
}

// The mktemp line must still be present (security: prevents predictable paths).
if (/mktemp.*batch-jd/.test(SRC)) {
  pass('mktemp with per-offer prefix is present (symlink-attack guard intact)');
} else {
  fail('mktemp with batch-jd prefix is missing from batch-runner.sh');
}

// curl must be invoked with --output pointing at $jd_file (may span lines).
// The pattern appears as:  curl ...\ \n  --output "$jd_file"
if (/--output "\$jd_file"/.test(SRC) || /-o "\$jd_file"/.test(SRC)) {
  pass('curl --output writes fetched content to $jd_file');
} else {
  fail('curl is not writing to $jd_file — the file stays empty');
}

// The threshold must be held in a named local variable (not a bare 80 literal).
if (/local prefetch_min_words=80/.test(SRC)) {
  pass('word-count threshold is in named variable prefetch_min_words=80');
} else {
  fail('could not find local prefetch_min_words=80 in batch-runner.sh');
}

// Both prefetch variables must be declared with `local` to avoid leaking into
// callers when process_offer() is invoked by the parallel fan-out dispatcher.
if (/local jd_prefetch_words=0/.test(SRC)) {
  pass('jd_prefetch_words is declared local (no global state leak between offers)');
} else {
  fail('jd_prefetch_words must be declared with `local` to prevent parallel-run interference');
}

// The prefetch block must be guarded by `command -v curl` so it is skipped when
// curl is absent instead of throwing "command not found" and aborting the offer.
if (/command -v curl/.test(SRC)) {
  pass('prefetch is guarded by "command -v curl" (skipped gracefully when curl is absent)');
} else {
  fail('"command -v curl" guard is missing — a system without curl aborts the offer');
}

// The curl status must be captured so a curl failure cannot propagate to the
// outer `set -e` shell (if enabled) and abort process_offer().
if (/curl_status=\$\?/.test(curlPrefetchBlock)) {
  pass('curl status is captured (curl failure cannot abort the offer processing)');
} else {
  fail('curl status is not captured — a curl failure may abort process_offer()');
}

// The comparison uses the named variable, not a bare literal.
if (/-lt "\$prefetch_min_words"/.test(SRC)) {
  pass('comparison references $prefetch_min_words (not a bare literal)');
} else {
  fail('comparison does not use $prefetch_min_words — magic number still present');
}

// curl must use --fail so HTTP error pages do not reach the worker.
if (/--fail\b/.test(curlPrefetchBlock)) {
  pass('curl uses --fail (HTTP error responses discard body, not passed to worker)');
} else {
  fail('curl is missing --fail — HTTP error pages could pass the word-count check');
}

// curl must cap redirect hops.
if (/--max-redirs\s+\d+/.test(curlPrefetchBlock)) {
  pass('curl uses --max-redirs to cap redirect chains');
} else {
  fail('curl is missing --max-redirs — unbounded redirect loops possible');
}

// curl must request compressed (gzip/deflate) responses.
if (/--compressed\b/.test(curlPrefetchBlock)) {
  pass('curl uses --compressed (accepts gzip/deflate encoded boards)');
} else {
  fail('curl is missing --compressed — gzip responses write binary garbage to $jd_file');
}

// curl must send an Accept header so boards serve HTML rather than JSON.
if (/--header.*Accept.*text\/html/.test(curlPrefetchBlock) || /--header.*text\/html/.test(curlPrefetchBlock)) {
  pass('curl sends Accept: text/html header (boards serve HTML, not JSON or mobile variant)');
} else {
  fail('curl is missing Accept header — some boards may serve JSON or redirect to a mobile view');
}

// max-time must be in a sensible range (5–120 seconds). Extract early so it
// can be referenced by the connect-timeout ordering check below.
const maxTimeMatch = curlPrefetchBlock.match(/--max-time\s+(\d+)/);
if (maxTimeMatch) {
  const maxTime = Number(maxTimeMatch[1]);
  if (maxTime >= 5 && maxTime <= 120) {
    pass(`curl --max-time is ${maxTime}s (within the 5-120s reasonable range)`);
  } else {
    fail(`curl --max-time is ${maxTime}s — too short (<5s) or too long (>120s) for a prefetch`);
  }
} else {
  fail('curl is missing --max-time — unbounded requests could hang a batch worker indefinitely');
}

// curl must use a browser-like user-agent so job boards don't block the prefetch.
if (/--user-agent\s+"Mozilla/.test(curlPrefetchBlock)) {
  pass('curl uses a Mozilla/... user-agent (bot-blockers and rate-limiters are less likely to block)');
} else {
  fail('curl user-agent is missing or does not start with Mozilla — some boards block non-browser UAs');
}

// curl must have a separate connect timeout (TCP stall should not eat the full budget).
const connectTimeoutMatch = curlPrefetchBlock.match(/--connect-timeout\s+(\d+)/);
if (connectTimeoutMatch) {
  pass('curl uses --connect-timeout (TCP stalls fail fast, not consuming the full max-time)');
  // connect-timeout must be strictly less than max-time; otherwise it is redundant.
  const connectTimeout = Number(connectTimeoutMatch[1]);
  const maxTimeValue = maxTimeMatch ? Number(maxTimeMatch[1]) : Infinity;
  if (connectTimeout < maxTimeValue) {
    pass(`connect-timeout (${connectTimeout}s) < max-time (${maxTimeValue}s) — connect guard is meaningful`);
  } else {
    fail(`connect-timeout (${connectTimeout}s) >= max-time (${maxTimeValue}s) — connect-timeout is redundant`);
  }
} else {
  fail('curl is missing --connect-timeout — unreachable servers stall for the full max-time');
}

// curl must restrict initial requests and redirects to http/https (prevents protocol-smuggling to internal targets).
if (
  (/--proto\s+'?=http,https'?/.test(curlPrefetchBlock) || /--proto\s+'?=https,http'?/.test(curlPrefetchBlock)) &&
  (/--proto-redir\s+'https,http'/.test(curlPrefetchBlock) || /--proto-redir\s+https,http/.test(curlPrefetchBlock))
) {
  pass('curl uses --proto and --proto-redir (requests and redirects limited to http/https — no protocol smuggling)');
} else {
  fail('curl is missing --proto or --proto-redir — a request could follow a non-http protocol to an internal target');
}

// The destination guard must be present — blocks loopback, link-local, and private-network
// addresses before curl connects (--proto/--proto-redir restrict schemes, not destination
// addresses). lib/egress-pin.mjs checks every hop, DNS answers included, and curl is pinned
// with --resolve to the addresses it checked, so a rebinding name cannot swap them.
if (
  /node "\$PROJECT_DIR\/lib\/egress-pin\.mjs" "\$current_url"/.test(curlPrefetchBlock) &&
  /\$\{_egress_pin:\+--resolve "\$_egress_pin"\}/.test(curlPrefetchBlock)
) {
  pass('SSRF destination guard is present (every hop checked by lib/egress-pin.mjs, curl pinned with --resolve)');
} else {
  fail('SSRF destination guard is missing — a malicious offer URL could reach 169.254.169.254 or 127.x through curl');
}

// curl must cap response size so a huge payload cannot fill disk or stall a batch worker.
if (/--max-filesize\s+\d+/.test(curlPrefetchBlock)) {
  pass('curl uses --max-filesize (oversized responses are aborted, not buffered to disk)');
} else {
  fail('curl is missing --max-filesize — a multi-GB response could stall or crash a batch worker');
}

// The integer sanitization guard must be present — strips non-digit chars, defaults to 0.
if (/jd_prefetch_words="\$\{jd_prefetch_words\/\/\[/.test(SRC) || /jd_prefetch_words.*\[.*\^0-9\]/.test(SRC)) {
  pass('jd_prefetch_words is sanitized to integer (non-digit characters stripped)');
} else {
  fail('jd_prefetch_words integer sanitization is missing — non-integer node output causes bash arithmetic error');
}

// The curl call must use `-- "$url"` to separate options from the URL operand.
// A URL starting with `-` would otherwise be parsed as a curl flag (flag injection).
if (/-- "\$current_url"/.test(SRC) || /-- "\$url"/.test(SRC)) {
  pass('curl uses -- before the URL (URL-as-flag injection prevented)');
} else {
  fail('curl is missing "-- \\"$current_url\\"" — a URL starting with - would be parsed as a flag');
}

// The node word-count snippet must use process.argv[1] (not "$jd_file" expanded into the JS)
// to prevent shell injection if the temp path ever contains characters meaningful to JavaScript.
if (/readFileSync\(process\.argv\[1\]/.test(SRC)) {
  pass('node snippet reads file via process.argv[1] (not shell-expanded path in JS string — injection safe)');
} else {
  fail('node snippet does not use process.argv[1] — a special-char temp path could cause JS parse error');
}

// jd_file must be cleaned up in the rm -f line alongside resolved_prompt.
if (/rm -f "\$resolved_prompt" "\$jd_file"/.test(SRC) || /rm -f "\$jd_file"/.test(SRC)) {
  pass('$jd_file is removed during cleanup (no temp file leak)');
} else {
  fail('$jd_file is not cleaned up — temp files accumulate in /tmp');
}

// The prefetch block must occur BEFORE the "--- Processing offer" log line so
// the operator sees the prefetch outcome before the worker launch message.
const mktemPos = SRC.indexOf('jd_file="$(mktemp');
const prefetchPos = SRC.indexOf('if command -v curl');
const processingPos = SRC.indexOf('echo "--- Processing offer');
if (mktemPos >= 0 && prefetchPos >= 0 && processingPos >= 0 &&
    mktemPos < prefetchPos && prefetchPos < processingPos) {
  pass('prefetch block is ordered correctly: mktemp → prefetch → "--- Processing offer" echo');
} else {
  fail('prefetch block ordering is wrong — expected mktemp → prefetch → echo Processing');
}

// Log messages must be present for both the thin-content and rich-content paths.
if (/JD prefetch.*thin content/.test(SRC)) {
  pass('thin-content log message is present ("JD prefetch: thin content")');
} else {
  fail('thin-content log message is missing — operators cannot see prefetch fallback reason');
}
if (/JD prefetch.*words written/.test(SRC)) {
  pass('success log message is present ("JD prefetch: N words written")');
} else {
  fail('success log message is missing — operators cannot verify prefetch outcome');
}

// ── word-count node snippet ──────────────────────────────────────────────────
// Extract the node -e program that counts visible words so we can run it in
// isolation. This ensures the stripping + counting logic stays correct as the
// surrounding shell code evolves.
const wordCountMatch = SRC.match(/jd_prefetch_words=\$\(node -e "([\s\S]*?)" "\$jd_file"/);

if (!wordCountMatch) {
  fail('could not extract the word-count node snippet from batch-runner.sh — tests need updating');
} else {
  pass('word-count node snippet is present and extractable');

  const nodeSnippet = wordCountMatch[1];
  const work = mkdtempSync(join(tmpdir(), 'cops-jdprefetch-'));

  try {
    const runWordCount = (content) => {
      const filePath = join(work, 'jd.html');
      writeFileSync(filePath, content);
      const result = spawnSync(process.execPath, ['-e', nodeSnippet, filePath], {
        encoding: 'utf-8',
        timeout: 10000,
      });
      if (result.error || result.status !== 0) {
        throw new Error(`word-count snippet failed: ${result.error?.message || result.stderr}`);
      }
      const output = result.stdout.trim();
      if (!/^\d+$/.test(output)) {
        throw new Error(`word-count snippet returned non-numeric output: ${JSON.stringify(output)}`);
      }
      return Number(output);
    };

    const runWordCountWithColor = (content) => {
      const filePath = join(work, 'jd-force-color.html');
      writeFileSync(filePath, content);
      const result = spawnSync(process.execPath, ['-e', nodeSnippet, filePath], {
        encoding: 'utf-8',
        timeout: 10000,
        env: { ...process.env, FORCE_COLOR: '3', TERM: 'xterm-256color' },
      });
      return result.stdout.trim();
    };

    // A real job description has hundreds of visible words.
    const realJdHtml = `
      <html><body>
        <h1>Senior Software Engineer</h1>
        <p>We are looking for an experienced engineer to join our team. You will work on
        distributed systems, design APIs, mentor junior engineers, and drive technical
        decisions. Requirements include five years of backend experience, proficiency in
        Go or Python, and strong communication skills. Responsibilities include building
        scalable microservices, reviewing pull requests, participating in on-call
        rotation, collaborating with product managers, and documenting architecture
        decisions. We offer competitive compensation, equity, remote flexibility, and a
        strong engineering culture. Apply today to join our mission-driven team.</p>
      </body></html>`;
    const realCount = runWordCount(realJdHtml);
    if (realCount >= 80) {
      pass(`real JD HTML counts ${realCount} visible words (>= 80 threshold)`);
    } else {
      fail(`real JD HTML counted only ${realCount} words — threshold of 80 would wrongly truncate it`);
    }

    const colorCount = runWordCountWithColor('<p>' + 'word '.repeat(79).trim() + '</p>');
    if (/^79$/.test(colorCount)) {
      pass('FORCE_COLOR does not add ANSI escapes to the machine-readable word count');
    } else {
      fail(`FORCE_COLOR produced ${JSON.stringify(colorCount)} instead of the machine-readable count 79`);
    }

    // A JS shell (Workday, Phenom, iCIMS pattern) has near-zero visible text.
    const jsShellHtml = `
      <!doctype html><html lang="en"><head>
        <meta charset="utf-8">
        <title>Jobs</title>
        <script src="/static/js/main.chunk.js"></script>
      </head><body>
        <div id="root"></div>
        <script>window.__REDUX_STATE__={}</script>
      </body></html>`;
    const shellCount = runWordCount(jsShellHtml);
    if (shellCount < 80) {
      pass(`JS shell HTML counts only ${shellCount} visible words (< 80 threshold → truncates correctly)`);
    } else {
      fail(`JS shell HTML counted ${shellCount} words — threshold of 80 would not catch it`);
    }

    // A JS shell with a large inline bundle: script content must NOT be counted.
    // Without explicit <script> stripping, JS code inflates the word count and
    // the shell passes the threshold, sending JS code to the worker.
    const inlineBundleHtml = `
      <!doctype html><html><head></head><body>
        <div id="app"></div>
        <script>
          const routes = [
            { path: '/home', component: 'Home', exact: true, strict: false },
            { path: '/jobs', component: 'JobList', exact: true, strict: false },
            { path: '/jobs/:id', component: 'JobDetail', exact: true },
          ];
          const store = configureStore({ reducer: { jobs: jobsReducer, auth: authReducer } });
          const theme = createTheme({ palette: { primary: { main: '#3f51b5' } } });
          function App() { return createElement(Provider, { store }, createElement(Router, { routes })); }
          function JobList() { return jobs.map(j => createElement(JobCard, { key: j.id, job: j })); }
          function JobDetail() { return createElement(JobContent, { job: selectedJob, loading }); }
        </script>
      </body></html>`;
    const bundleCount = runWordCount(inlineBundleHtml);
    if (bundleCount < 80) {
      pass(`JS shell with inline bundle: ${bundleCount} visible words (script content stripped correctly)`);
    } else {
      fail(`JS shell with inline bundle: ${bundleCount} words — script content was not stripped and inflated the count`);
    }

    // A <style> block with many rules must also be stripped.
    const styleHeavyHtml = `
      <!doctype html><html><head>
        <style>
          .container { display: flex; flex-direction: column; align-items: center; }
          .header { font-size: 24px; font-weight: bold; color: #333; margin-bottom: 16px; }
          .body { font-size: 16px; line-height: 1.5; color: #666; max-width: 800px; }
          .footer { font-size: 12px; color: #999; margin-top: 32px; text-align: center; }
        </style>
      </head><body><div id="root"></div></body></html>`;
    const styleCount = runWordCount(styleHeavyHtml);
    if (styleCount < 80) {
      pass(`style-heavy shell: ${styleCount} visible words (style block stripped correctly)`);
    } else {
      fail(`style-heavy shell: ${styleCount} words — style block was not stripped`);
    }

    // An empty file (curl failed) should count zero words.
    const emptyCount = runWordCount('');
    if (emptyCount === 0) {
      pass('empty file counts 0 words (curl-failure path handled)');
    } else {
      fail(`empty file counted ${emptyCount} words instead of 0`);
    }

    // Exactly 80 words is at the boundary — should NOT be truncated (< not <=).
    const exactly80 = '<p>' + 'word '.repeat(80).trim() + '</p>';
    const boundaryCount = runWordCount(exactly80);
    if (boundaryCount >= 80) {
      pass(`80-word boundary: counted ${boundaryCount} words (threshold is < 80, so this is kept)`);
    } else {
      fail(`80-word boundary miscounted as ${boundaryCount}`);
    }

    // 79 words is just below — must be truncated.
    const exactly79 = '<p>' + 'word '.repeat(79).trim() + '</p>';
    const below79Count = runWordCount(exactly79);
    if (below79Count < 80) {
      pass(`79-word boundary: counted ${below79Count} words (< 80 → file truncated)`);
    } else {
      fail(`79-word boundary miscounted as ${below79Count} (expected < 80)`);
    }

    // Whitespace-only content (blank page, minimal HTML with no text) must count 0.
    const whitespaceOnly = '   \n\t  \r\n   ';
    const wsCount = runWordCount(whitespaceOnly);
    if (wsCount === 0) {
      pass('whitespace-only content counts 0 words');
    } else {
      fail(`whitespace-only content counted ${wsCount} words instead of 0`);
    }

    // A binary file (e.g. accidentally fetching a PDF URL) should count 0 safe words.
    // Node reads it as UTF-8, gets garbled text, and the visible-word count stays low.
    // We simulate this with a short run of non-text bytes as a string.
    const binaryContent = '\x00\x01\x02\x03\xff\xfe\xfd binary payload \x04\x05';
    const binaryCount = runWordCount(binaryContent);
    if (binaryCount < 80) {
      pass(`binary content (${binaryCount} words): file would be truncated → WebFetch fallback`);
    } else {
      fail(`binary content: counted ${binaryCount} words — too high, worker would receive garbage`);
    }

    // HTML entities in visible text should be counted as words (they are readable).
    // `&amp;`, `&lt;`, `&#8203;` etc. remain as-is after tag-stripping and count.
    const entityHtml = '<p>' + 'word&amp;word '.repeat(10).trim() + '</p>';
    const entityCount = runWordCount(entityHtml);
    if (entityCount > 0) {
      pass(`HTML entities in visible text are counted as words (${entityCount} words)`);
    } else {
      fail('HTML entities in visible text counted as 0 — they should still count');
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// ── end-to-end bash simulation ───────────────────────────────────────────────
// Run the full curl → word-count → truncate decision in an isolated bash script
// that substitutes curl with a function so no network is needed.
{
  const work = mkdtempSync(join(tmpdir(), 'cops-jdprefetch-e2e-'));
  // The guard (lib/egress-pin.mjs) resolves names. Answer from a fixed table
  // instead of the network: a preload swaps dns.promises.lookup in every node
  // the block starts, so the suite stays offline and deterministic. Names not
  // in the table fail as ENOTFOUND, which the guard refuses.
  const dnsStub = join(work, 'dns-stub.mjs');
  writeFileSync(dnsStub, [
    "import dns from 'node:dns';",
    'const table = {',
    "  'example.com': ['93.184.215.14'],",
    "  'jobs.example.com': ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'],",
    "  'mybox.local': ['192.168.1.20'],",
    "  'rebind.example': ['10.0.0.7'],",
    "  'mixed.example': ['93.184.215.14', '169.254.169.254'],",
    '};',
    'dns.promises.lookup = async (host, opts = {}) => {',
    '  const hit = table[String(host).toLowerCase()];',
    "  if (!hit) { const err = new Error(`stub: no answer for ${host}`); err.code = 'ENOTFOUND'; throw err; }",
    "  const answers = hit.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));",
    '  return opts.all ? answers : answers[0];',
    '};',
    '',
  ].join('\n'));
  const savedEnv = { PROJECT_DIR: process.env.PROJECT_DIR, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.PROJECT_DIR = ROOT;
  process.env.NODE_OPTIONS = `--import=${pathToFileURL(dnsStub).href}`;
  try {
    // Extract the curl block and word-count block from SRC.
    // We look for the block between mktemp and the echo "--- Processing offer" line.
    const prefetchBlock = SRC.match(
      /jd_file="\$\(mktemp[\s\S]*?\n\n  echo "--- Processing offer/
    );

    if (!prefetchBlock) {
      fail('could not extract the prefetch block from batch-runner.sh for e2e test');
    } else {
      pass('prefetch block is extractable for e2e simulation');

      // Helper: write a script that mocks curl and runs the real prefetch logic.
      const buildScript = (curlOutput, curlExit = 0, redirectUrl = null) => {
        const jdFilePath = join(work, 'jd.html');

        return [
          '#!/usr/bin/env bash',
          `jd_file=${JSON.stringify(jdFilePath)}`,
          `> "$jd_file"`,  // mktemp creates empty file
          `# Stub curl: writes predetermined content or fails`,
          `curl() {`,
          `  local output_arg=""`,
          `  local header_arg=""`,
          `  while [[ $# -gt 0 ]]; do`,
          `    if [[ "$1" == "--output" || "$1" == "-o" ]]; then output_arg="$2"; shift 2`,
          `    elif [[ "$1" == "--dump-header" ]]; then header_arg="$2"; shift 2`,
          `    else shift; fi`,
          `  done`,
          redirectUrl !== null
            ? `  printf 'HTTP/1.1 302 Found\nLocation: %s\n\n' ${JSON.stringify(redirectUrl)} > "$header_arg"; return 47`
            : curlExit === 0
            ? `  [[ -n "$output_arg" ]] && printf '%s' ${JSON.stringify(curlOutput)} > "$output_arg" || true`
            : `  return 1`,
          `}`,
          `prefetch_min_words=80`,
          `jd_prefetch_words=0`,
          `url="https://example.com/job"`,
          `runPrefetch() {`,
          curlPrefetchBlock,
          `}`,
          `runPrefetch`,
          // Report results: file size and word count
          `file_size=$(wc -c < "$jd_file" 2>/dev/null || echo 0)`,
          `printf 'RESULT:%s|%s\\n' "$jd_prefetch_words" "$file_size"`,
        ].join('\n');
      };

      const bash = getBash();

      // Case 1: rich HTML → file stays populated
      const richHtml = '<p>' + 'word '.repeat(120).trim() + '</p>';
      const script1 = join(work, 'case1.sh');
      writeFileSync(script1, buildScript(richHtml));
      const result1 = execFileSync(bash, [script1], { encoding: 'utf-8', timeout: 30000 }).trim();
      const [words1, size1] = result1.match(/RESULT:\s*(\d+)\|\s*(\d+)/).slice(1).map(Number);
      if (words1 >= 80 && size1 > 0) {
        pass(`rich HTML (${words1} words): file kept (${size1} bytes) — worker reads real JD`);
      } else {
        fail(`rich HTML: expected kept file, got words=${words1} size=${size1}`);
      }
      // Node must write stripped text back: file should contain visible text, not raw HTML.
      const content1 = readFileSync(join(work, 'jd.html'), 'utf-8');
      if (!/<[^>]+>/.test(content1) && content1.trim().length > 0) {
        pass('case 1: file contains stripped visible text (HTML tags removed — worker reads clean content)');
      } else {
        fail(`case 1: raw HTML or empty file — stripped text not written back; snippet=${JSON.stringify(content1.slice(0, 80))}`);
      }

      // Case 2: JS shell HTML → file truncated to 0 bytes
      const jsShell = '<div id="root"></div><script>window.__STATE__={}</script>';
      const script2 = join(work, 'case2.sh');
      writeFileSync(script2, buildScript(jsShell));
      const result2 = execFileSync(bash, [script2], { encoding: 'utf-8', timeout: 30000 }).trim();
      const [words2, size2] = result2.match(/RESULT:\s*(\d+)\|\s*(\d+)/).slice(1).map(Number);
      if (size2 === 0) {
        pass(`JS shell HTML (${words2} words): file truncated → WebFetch fallback fires`);
      } else {
        fail(`JS shell HTML: expected truncated file, got words=${words2} size=${size2}`);
      }

      // Case 3: curl failure → file empty → WebFetch fallback fires
      const script3 = join(work, 'case3.sh');
      writeFileSync(script3, buildScript('', 1));
      const result3 = execFileSync(bash, [script3], { encoding: 'utf-8', timeout: 30000 }).trim();
      const [, size3] = result3.match(/RESULT:\s*(\d+)\|\s*(\d+)/).slice(1).map(Number);
      if (size3 === 0) {
        pass('curl failure: file stays empty → WebFetch fallback fires');
      } else {
        fail(`curl failure: expected empty file, got size=${size3}`);
      }

      // Case 4: exactly 79 words → truncated (< 80)
      const html79 = '<p>' + 'word '.repeat(79).trim() + '</p>';
      const script4 = join(work, 'case4.sh');
      writeFileSync(script4, buildScript(html79));
      const result4 = execFileSync(bash, [script4], { encoding: 'utf-8', timeout: 30000 }).trim();
      const [words4, size4] = result4.match(/RESULT:\s*(\d+)\|\s*(\d+)/).slice(1).map(Number);
      if (size4 === 0) {
        pass(`79-word HTML in bash: file truncated (words=${words4}) → WebFetch fallback fires`);
      } else {
        fail(`79-word HTML in bash: expected truncated, got words=${words4} size=${size4}`);
      }

      // Case 5: exactly 80 words → file kept (threshold is < 80, not <=)
      const html80 = '<p>' + 'word '.repeat(80).trim() + '</p>';
      const script5 = join(work, 'case5.sh');
      writeFileSync(script5, buildScript(html80));
      const result5 = execFileSync(bash, [script5], { encoding: 'utf-8', timeout: 30000 }).trim();
      const [words5, size5] = result5.match(/RESULT:\s*(\d+)\|\s*(\d+)/).slice(1).map(Number);
      if (size5 > 0) {
        pass(`80-word HTML in bash: file kept (words=${words5}, size=${size5}) — threshold is strict <`);
      } else {
        fail(`80-word HTML in bash: expected kept file, got words=${words5} size=${size5}`);
      }
      // Boundary case also gets stripped text written back.
      const content5 = readFileSync(join(work, 'jd.html'), 'utf-8');
      if (!/<[^>]+>/.test(content5) && content5.trim().length > 0) {
        pass('case 5: file contains stripped visible text (boundary — tags removed)');
      } else {
        fail(`case 5: raw HTML or empty file at boundary; snippet=${JSON.stringify(content5.slice(0, 80))}`);
      }

      // Case 8: exactly 80 words separated by NBSP entities → file kept
      const html80nbsp = '<p>' + Array.from({length: 80}, () => 'word').join('&nbsp;&#160;&#xA0;') + '</p>';
      const script8 = join(work, 'case8.sh');
      writeFileSync(script8, buildScript(html80nbsp));
      const result8 = execFileSync(bash, [script8], { encoding: 'utf-8', timeout: 30000 }).trim();
      const [words8, size8] = result8.match(/RESULT:\s*(\d+)\|\s*(\d+)/).slice(1).map(Number);
      if (size8 > 0 && words8 === 80) {
        pass(`80 words separated by NBSP entities: file kept (words=${words8}, size=${size8})`);
      } else {
        fail(`80 words separated by NBSP entities: expected kept file with 80 words, got words=${words8} size=${size8}`);
      }

      // Case 7: page with large inline JS bundle → script stripped → file truncated.
      // Without <script> stripping, the JS token count would exceed the threshold
      // and send JS code to the worker. This verifies the fix in bash context.
      const inlineBundle = [
        '<html><head></head><body><div id="root"></div>',
        '<script>',
        // 150+ JS tokens that would pass a naive word-count
        Array.from({ length: 20 }, (_, i) =>
          `const route${i} = { path: '/job/${i}', component: 'Job${i}', exact: true };`
        ).join(' '),
        '</script>',
        '</body></html>',
      ].join('');
      const script7 = join(work, 'case7.sh');
      writeFileSync(script7, buildScript(inlineBundle));
      const result7 = execFileSync(bash, [script7], { encoding: 'utf-8', timeout: 30000 }).trim();
      const [words7, size7] = result7.match(/RESULT:\s*(\d+)\|\s*(\d+)/).slice(1).map(Number);
      if (size7 === 0) {
        pass(`inline JS bundle (${words7} visible words after stripping): file truncated → WebFetch fires`);
      } else {
        fail(`inline JS bundle: expected truncated file (JS stripped), got words=${words7} size=${size7}`);
      }

      // A refused address check says why, and curl never runs.
      const refusal = (target, projectDir = ROOT) => {
        const script = join(work, 'refusal.sh');
        writeFileSync(script, [
          '#!/usr/bin/env bash',
          `jd_file=${JSON.stringify(join(work, 'jd-refusal.html'))}`,
          `> "$jd_file"`,
          `curl() { echo CURL-RAN; return 1; }`,
          `prefetch_min_words=80`,
          `jd_prefetch_words=0`,
          `url=${JSON.stringify(target)}`,
          `runPrefetch() {`,
          curlPrefetchBlock,
          `}`,
          `runPrefetch`,
        ].join('\n'));
        return execFileSync(bash, [script], { encoding: 'utf-8', timeout: 30000, env: { ...process.env, PROJECT_DIR: projectDir } });
      };
      const brokenDir = join(work, 'broken-checker');
      mkdirSync(join(brokenDir, 'lib'), { recursive: true });
      writeFileSync(join(brokenDir, 'lib', 'egress-pin.mjs'), 'throw new Error("boom");\n');
      const privateMsg = /private\/loopback destination/;
      const notFoundMsg = /address was not found/;
      const failedMsg = /address check failed/;
      const eitherMsg = /private\/loopback destination|address was not found/;
      for (const [name, out, want, not] of [
        ['a name with no address', refusal('https://nowhere.example/job'), notFoundMsg, privateMsg],
        ['a private answer', refusal('https://rebind.example/job'), privateMsg, notFoundMsg],
        ['a missing checker', refusal('https://example.com/job', join(work, 'no-such-dir')), failedMsg, eitherMsg],
        ['a crashing checker', refusal('https://example.com/job', brokenDir), failedMsg, eitherMsg],
      ]) {
        if (want.test(out) && !not.test(out) && !out.includes('CURL-RAN')) {
          pass(`${name}: its own message, and curl does not run`);
        } else {
          fail(`${name}: ${JSON.stringify(out)}`);
        }
      }

      // Case 6: fake curl shim on PATH → curl exits non-zero → file stays empty.
      // A fake curl shim keeps `command -v curl` deterministic without stripping
      // /usr/bin or /bin from PATH, ensuring bash and core tools remain available.
      const jd6Path = join(work, 'jd-nocurl.html');
      const emptyBinPath = join(work, 'empty-bin');
      mkdirSync(emptyBinPath, { recursive: true });
      writeFileSync(join(emptyBinPath, 'curl'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
      const script6Source = [
        '#!/usr/bin/env bash',
        `jd_file=${JSON.stringify(jd6Path)}`,
        `> "$jd_file"`,
        `prefetch_min_words=80`,
        `jd_prefetch_words=0`,
        `url="https://example.com/job"`,
        `runPrefetch() {`,
        curlPrefetchBlock,
        `}`,
        `runPrefetch`,
      ].join('\n');
      const script6 = join(work, 'case6.sh');
      writeFileSync(script6, script6Source);
      const env6 = {
        ...process.env,
        PATH: [emptyBinPath, process.env.PATH || ''].join(':'),
      };
      const r6 = spawnSync(bash, [script6], { encoding: 'utf-8', timeout: 30000, env: env6 });
      const exit6 = r6.status ?? 1;
      const stderr6 = (r6.stderr || '').trim();
      const size6 = existsSync(jd6Path) ? readFileSync(jd6Path).length : -1;
      if (exit6 === 0 && stderr6 === '' && size6 === 0) {
        pass('curl absent from PATH: file stays empty → WebFetch fallback fires');
      } else {
        fail(`curl absent: exit=${exit6} stderr=${JSON.stringify(stderr6)} size=${size6}`);
      }

      // A public two-hop redirect must be followed manually because curl is
      // capped at --max-redirs 0. Exercise both Location header spellings:
      // `Location:https://...` and `Location: https://...`.
      const publicRedirectTrace = join(work, 'public-redirect-trace.txt');
      const publicRedirectFile = join(work, 'public-redirect.html');
      const publicRedirectHtml = '<p>' + 'word '.repeat(120).trim() + '</p>';
      const publicRedirectScript = join(work, 'case-redirect-public.sh');
      writeFileSync(publicRedirectScript, [
        '#!/usr/bin/env bash',
        `jd_file=${JSON.stringify(publicRedirectFile)}`,
        `> "$jd_file"`,
        `trace_file=${JSON.stringify(publicRedirectTrace)}`,
        `: > "$trace_file"`,
        'curl() {',
        '  local output_arg="" header_arg="" request_url=""',
        '  while [[ $# -gt 0 ]]; do',
        '    case "$1" in',
        '      --output|-o|--dump-header) if [[ "$1" == "--dump-header" ]]; then header_arg="$2"; else output_arg="$2"; fi; shift 2 ;;',
        '      --) request_url="$2"; shift 2 ;;',
        '      *) shift ;;',
        '    esac',
        '  done',
        '  printf "%s\\n" "$request_url" >> "$trace_file"',
        '  case "$request_url" in',
        '    https://example.com/job) printf "HTTP/1.1 302 Found\\nLocation:https://example.com/hop1\\n\\n" > "$header_arg"; return 47 ;;',
        '    https://example.com/hop1) printf "HTTP/1.1 302 Found\\nLocation: https://example.com/final\\n\\n" > "$header_arg"; return 47 ;;',
        `    https://example.com/final) printf '%s' ${JSON.stringify(publicRedirectHtml)} > "$output_arg"; return 0 ;;`,
        '    *) return 1 ;;',
        '  esac',
        '}',
        'prefetch_min_words=80',
        'jd_prefetch_words=0',
        'url="https://example.com/job"',
        'runPrefetch() {',
        curlPrefetchBlock,
        '}',
        'runPrefetch',
        `printf 'RESULT:%s|%s|%s\\n' "$jd_prefetch_words" "$(wc -c < "$jd_file")" "$(wc -l < "$trace_file")"`,
      ].join('\n'));
      const publicRedirectResult = execFileSync(bash, [publicRedirectScript], { encoding: 'utf-8', timeout: 30000 }).trim();
      const [, publicWords, publicSize, publicCalls] = publicRedirectResult.match(/RESULT:\s*(\d+)\|\s*(\d+)\|\s*(\d+)/).map(Number);
      const publicContent = readFileSync(publicRedirectFile, 'utf-8');
      if (publicWords >= 80 && publicSize > 0 && publicCalls === 3 && !/<[^>]+>/.test(publicContent)) {
        pass(`public two-hop redirect: curl called ${publicCalls} times and final rich JD retained (${publicWords} words)`);
      } else {
        fail(`public two-hop redirect: expected 3 calls and rich content, got calls=${publicCalls} words=${publicWords} size=${publicSize}`);
      }

      // The status of an HTTP error decides whether the offer is tried again. It
      // is the last hop's, after a redirect and an interim 103. A header byte that
      // is not UTF-8, on the redirect or on the error, must not stop the run
      // (macOS awk fails on it).
      const httpStatusFile = join(work, 'http-status.html');
      const httpStatusScript = join(work, 'case-http-status.sh');
      writeFileSync(httpStatusScript, [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'BATCH_DIR=/nonexistent',
        `jd_file=${JSON.stringify(httpStatusFile)}`,
        `> "$jd_file"`,
        'curl() {',
        '  local header_arg="" request_url=""',
        '  while [[ $# -gt 0 ]]; do',
        '    case "$1" in',
        '      --dump-header) header_arg="$2"; shift 2 ;;',
        '      --) request_url="$2"; shift 2 ;;',
        '      *) shift ;;',
        '    esac',
        '  done',
        '  case "$request_url" in',
        '    https://example.com/job) printf "HTTP/1.1 302 Found\\r\\nX-Msg: caf\\351\\r\\nLocation: https://example.com/busy\\r\\n\\r\\n" > "$header_arg"; return 47 ;;',
        '    https://example.com/busy) printf "HTTP/2 103 \\r\\n\\r\\nHTTP/2 503 \\r\\nretry-after: 429\\r\\n\\r\\n" > "$header_arg"; return 22 ;;',
        '    https://example.com/gone) printf "HTTP/1.1 404\\r\\nX-Msg: caf\\351\\r\\n\\r\\n" > "$header_arg"; return 22 ;;',
        '    *) return 28 ;;',
        '  esac',
        '}',
        'prefetch_min_words=80',
        'runPrefetch() {',
        '  local url="$1" jd_prefetch_words=0',
        curlPrefetchBlock,
        `  printf 'STATUS:%s|%s\n' "$curl_status" "\${jd_http_status-unset}"`,
        '}',
        'for path in job gone slow; do runPrefetch "https://example.com/$path"; done',
      ].join('\n'));
      const httpStatusRun = spawnSync(bash, [httpStatusScript], {
        encoding: 'utf-8', timeout: 30000, env: { ...process.env, LC_ALL: 'en_US.UTF-8' },
      });
      const httpStatuses = httpStatusRun.stdout
        .split('\n').filter((l) => l.startsWith('STATUS:')).map((l) => l.slice(7)).join(' ');
      if (httpStatuses === '22|503 22|404 28|') {
        pass('an HTTP error keeps the status of the last response; a timeout has none');
      } else {
        fail(`HTTP error status: expected "22|503 22|404 28|", got ${JSON.stringify(httpStatuses)} ${httpStatusRun.stderr}`);
      }

      // A redirect to a private destination must be blocked before the second
      // curl request is made.
      const privateRedirectTrace = join(work, 'private-redirect-trace.txt');
      const privateRedirectFile = join(work, 'private-redirect.html');
      const privateRedirectScript = join(work, 'case-redirect-private.sh');
      writeFileSync(privateRedirectScript, [
        '#!/usr/bin/env bash',
        `jd_file=${JSON.stringify(privateRedirectFile)}`,
        `> "$jd_file"`,
        `trace_file=${JSON.stringify(privateRedirectTrace)}`,
        `: > "$trace_file"`,
        'curl() {',
        '  local output_arg="" header_arg="" request_url=""',
        '  while [[ $# -gt 0 ]]; do',
        '    case "$1" in',
        '      --output|-o|--dump-header) if [[ "$1" == "--dump-header" ]]; then header_arg="$2"; else output_arg="$2"; fi; shift 2 ;;',
        '      --) request_url="$2"; shift 2 ;;',
        '      *) shift ;;',
        '    esac',
        '  done',
        '  printf "%s\\n" "$request_url" >> "$trace_file"',
        '  if [[ "$request_url" == "https://example.com/job" ]]; then printf "HTTP/1.1 302 Found\\nLocation:http://127.0.0.1/private\\n\\n" > "$header_arg"; return 47; fi',
        '  return 1',
        '}',
        'prefetch_min_words=80',
        'jd_prefetch_words=0',
        'url="https://example.com/job"',
        'runPrefetch() {',
        curlPrefetchBlock,
        '}',
        'runPrefetch',
        `printf 'RESULT:%s|%s|%s\\n' "$jd_prefetch_words" "$(wc -c < "$jd_file")" "$(wc -l < "$trace_file")"`,
      ].join('\n'));
      const privateRedirectResult = execFileSync(bash, [privateRedirectScript], { encoding: 'utf-8', timeout: 30000 }).trim();
      const [, privateWords, privateSize, privateCalls] = privateRedirectResult.match(/RESULT:\s*(\d+)\|\s*(\d+)\|\s*(\d+)/).map(Number);
      const privateTrace = readFileSync(privateRedirectTrace, 'utf-8');
      if (privateWords === 0 && privateSize === 0 && privateCalls === 1 && !privateTrace.includes('127.0.0.1')) {
        pass('redirect to private destination: private second hop was blocked before curl → WebFetch fallback fires');
      } else {
        fail(`redirect to private destination: expected one public request and no private hop, got calls=${privateCalls} words=${privateWords} size=${privateSize}`);
      }

      // Cases 9-10: SSRF guard blocks loopback and cloud-metadata URLs before curl fires.
      // The production curlPrefetchBlock is used directly. curl is stubbed as a bash
      // function that sets curl_was_called=1 — if the guard fires correctly, curl is
      // never reached and the variable stays 0.
      const ssrfCases = [
        { label: 'loopback',       url: 'http://127.0.0.1/job'                   },
        { label: 'cloud-metadata', url: 'http://169.254.169.254/latest/meta-data' },
        { label: 'RFC-1918-10',    url: 'http://10.0.0.1/job'                    },
        { label: 'RFC-1918-172',   url: 'http://172.16.0.1/job'                  },
        { label: 'RFC-1918-192',   url: 'http://192.168.1.1/job'                 },
        { label: 'localhost',      url: 'http://localhost/job'                    },
        { label: 'dot-local',      url: 'http://mybox.local/job'                 },
        // Names and spellings the old literal-only check let through (GHSA-wwfx).
        { label: 'ipv6-loopback',  url: 'http://[::1]/job'                       },
        { label: 'cgnat-metadata', url: 'http://100.100.100.200/latest/meta-data' },
        { label: 'dns-private',    url: 'https://rebind.example/job'             },
        { label: 'dns-mixed',      url: 'https://mixed.example/job'              },
        { label: 'dns-unresolved', url: 'https://nowhere.example/job'            },
      ];
      for (const { label, url: badUrl } of ssrfCases) {
        const jdSsrfPath = join(work, `jd-ssrf-${label}.html`);
        const scriptSsrfSource = [
          '#!/usr/bin/env bash',
          `jd_file=${JSON.stringify(jdSsrfPath)}`,
          `> "$jd_file"`,
          `prefetch_min_words=80`,
          `jd_prefetch_words=0`,
          `curl_was_called=0`,
          `curl() { curl_was_called=1; }`,
          `url=${JSON.stringify(badUrl)}`,
          `runPrefetch() {`,
          curlPrefetchBlock,
          `}`,
          `runPrefetch`,
          `printf '%s|%s\\n' "$jd_prefetch_words" "$curl_was_called"`,
        ].join('\n');
        const scriptSsrf = join(work, `case-ssrf-${label}.sh`);
        writeFileSync(scriptSsrf, scriptSsrfSource);
        const resultSsrf = execFileSync(bash, [scriptSsrf], { encoding: 'utf-8', timeout: 30000 }).trim();
        const lastLineSsrf = resultSsrf.split('\n').at(-1);
        const [wordsSsrf, curlCalled] = lastLineSsrf.split('|').map(Number);
        if (wordsSsrf === 0 && curlCalled === 0) {
          pass(`SSRF guard (${label}): curl not called, jd_prefetch_words=0 → WebFetch fallback fires`);
        } else {
          fail(`SSRF guard (${label}): expected blocked — words=${wordsSsrf} curl_called=${curlCalled}`);
        }
      }

      // Positive case: a safe public URL must pass the guard and reach curl.
      const jdSafeGuardPath = join(work, 'jd-safe-guard.html');
      const scriptSafeGuardSource = [
        '#!/usr/bin/env bash',
        `jd_file=${JSON.stringify(jdSafeGuardPath)}`,
        `> "$jd_file"`,
        `prefetch_min_words=80`,
        `jd_prefetch_words=0`,
        `curl_was_called=0`,
        `curl() { curl_was_called=1; }`,
        `url="https://jobs.example.com/eng-42"`,
        `runPrefetch() {`,
        curlPrefetchBlock,
        `}`,
        `runPrefetch`,
        `printf '%s\\n' "$curl_was_called"`,
      ].join('\n');
      const scriptSafeGuard = join(work, 'case-ssrf-safe.sh');
      writeFileSync(scriptSafeGuard, scriptSafeGuardSource);
      const resultSafeGuard = execFileSync(bash, [scriptSafeGuard], { encoding: 'utf-8', timeout: 30000 }).trim();
      const safeGuardCurlCalled = Number(resultSafeGuard.split('\n').at(-1));
      if (safeGuardCurlCalled === 1) {
        pass('SSRF guard (safe public URL): guard passes, curl is called — only private IPs are blocked');
      } else {
        fail(`SSRF guard (safe public URL): curl_was_called=${safeGuardCurlCalled} — guard is over-blocking public URLs`);
      }

      // The addresses the guard checked are the ones curl dials: --resolve pins
      // the name, IPv4 first, so a second lookup by curl cannot swap in a
      // private answer (DNS rebinding).
      const pinArgsPath = join(work, 'pin-args.txt');
      const pinScript = join(work, 'case-pin.sh');
      writeFileSync(pinScript, [
        '#!/usr/bin/env bash',
        `jd_file=${JSON.stringify(join(work, 'jd-pin.html'))}`,
        '> "$jd_file"',
        `args_file=${JSON.stringify(pinArgsPath)}`,
        'curl() { printf "%s\\n" "$@" > "$args_file"; return 1; }',
        'prefetch_min_words=80',
        'jd_prefetch_words=0',
        'url="https://jobs.example.com/eng-42"',
        'runPrefetch() {',
        curlPrefetchBlock,
        '}',
        'runPrefetch',
      ].join('\n'));
      execFileSync(bash, [pinScript], { encoding: 'utf-8', timeout: 30000 });
      const pinArgs = existsSync(pinArgsPath) ? readFileSync(pinArgsPath, 'utf-8').split('\n') : [];
      const resolveAt = pinArgs.indexOf('--resolve');
      const pinValue = resolveAt === -1 ? null : pinArgs[resolveAt + 1];
      if (pinValue === 'jobs.example.com:443:93.184.215.14,[2606:2800:21f:cb07:6820:80da:af6b:8b2c]') {
        pass('SSRF guard pins curl to the checked addresses with --resolve (IPv4 first)');
      } else {
        fail(`SSRF guard must pin curl with --resolve to the checked addresses, got ${JSON.stringify(pinValue)}`);
      }

      // A redirect hop to a NAME that resolves privately is refused before the
      // second request, not only a literal private address.
      const nameHopTrace = join(work, 'name-hop-trace.txt');
      const nameHopScript = join(work, 'case-redirect-name.sh');
      writeFileSync(nameHopScript, [
        '#!/usr/bin/env bash',
        `jd_file=${JSON.stringify(join(work, 'name-hop.html'))}`,
        '> "$jd_file"',
        `trace_file=${JSON.stringify(nameHopTrace)}`,
        ': > "$trace_file"',
        'curl() {',
        '  local header_arg="" request_url=""',
        '  while [[ $# -gt 0 ]]; do',
        '    case "$1" in',
        '      --dump-header) header_arg="$2"; shift 2 ;;',
        '      --) request_url="$2"; shift 2 ;;',
        '      *) shift ;;',
        '    esac',
        '  done',
        '  printf "%s\\n" "$request_url" >> "$trace_file"',
        '  printf "HTTP/1.1 302 Found\\nLocation: https://rebind.example/internal\\n\\n" > "$header_arg"; return 47',
        '}',
        'prefetch_min_words=80',
        'jd_prefetch_words=0',
        'url="https://example.com/job"',
        'runPrefetch() {',
        curlPrefetchBlock,
        '}',
        'runPrefetch',
      ].join('\n'));
      execFileSync(bash, [nameHopScript], { encoding: 'utf-8', timeout: 30000 });
      const nameHopCalls = readFileSync(nameHopTrace, 'utf-8').split('\n').filter(Boolean);
      if (nameHopCalls.length === 1 && nameHopCalls[0] === 'https://example.com/job') {
        pass('redirect to a name that resolves privately: second hop refused before curl');
      } else {
        fail(`redirect to a name that resolves privately: expected one request, got ${JSON.stringify(nameHopCalls)}`);
      }
    }
  } finally {
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(work, { recursive: true, force: true });
  }
}
