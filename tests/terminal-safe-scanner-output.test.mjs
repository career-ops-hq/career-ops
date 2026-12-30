// tests/terminal-safe-scanner-output.test.mjs — a hostile board can put ANSI or
// other control characters in a posting title/company (and Node keeps raw ESC
// in a fetch Response.statusText read off the wire), which scan.mjs echoes
// straight to the terminal (and to the --json stderr log an agent reads). The
// shared sanitizer must strip C0/C1 control characters so the output cannot
// rewrite the terminal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { withLocalServerAs } from './helpers.mjs';

test('safeForTerminal strips control characters from board text', async () => {
  const { safeForTerminal } = await import('../lib/terminal-safe.mjs');
  assert.equal(safeForTerminal('Bad\u001b[31mRED\u001b[0m'), 'Bad[31mRED[0m');
  assert.equal(safeForTerminal('title\x1b]0;pwn\x07'), 'title]0;pwn');
  assert.equal(safeForTerminal('ok\ttab\nnewline'), 'oktabnewline');
  assert.equal(safeForTerminal(null), '');
});

test('lib/terminal-safe.mjs ships in the update manifest', async () => {
  // Without the entry the updater does not copy the module to an installed
  // copy, and providers/_http.mjs then fails on import.
  const { SYSTEM_PATHS } = await import('../lib/update-manifest.mjs');
  assert.ok(SYSTEM_PATHS.includes('lib/terminal-safe.mjs'), 'lib/terminal-safe.mjs missing from SYSTEM_PATHS');
});

test('verify-portals printResults strips control characters from the error detail', async () => {
  const { printResults } = await import('../verify-portals.mjs');
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    printResults([{ name: 'Acme', status: 'missing', reason: 'HTTP 404 Bad\u001b[31mRED\u001b[0m' }]);
  } finally {
    console.log = original;
  }
  const out = lines.join('\n');
  assert.ok(out.includes('Acme'), out);
  assert.ok(!/\u001b/.test(out), `ESC leaked into printResults output: ${JSON.stringify(out)}`);
});

test('the HTTP error message strips control characters from a hostile statusText', async () => {
  const { fetchJson } = await import('../providers/_http.mjs');
  const server = net.createServer((sock) => {
    sock.once('data', () => {
      sock.end('HTTP/1.1 500 Bad\x1b[31mRED\x1b[0m\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = 'http://caps.example.test';
    const via = (fn) => withLocalServerAs(base, `http://127.0.0.1:${server.address().port}`, fn);
    let err;
    try {
      await via(() => fetchJson(`${base}/`));
    } catch (e) {
      err = e;
    }
    assert.ok(err, 'expected fetchJson to throw on 500');
    assert.match(err.message, /500/);
    assert.ok(!/\u001b/.test(err.message), `ESC leaked into error message: ${JSON.stringify(err.message)}`);
  } finally {
    server.close();
  }
});
