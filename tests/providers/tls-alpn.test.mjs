import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import net from 'node:net';
import tls from 'node:tls';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Agent, fetch as undiciFetch } from 'undici';
import { EventEmitter } from 'node:events';
import { withConnectionScope, withAbortScope, currentConnectionScope } from '../../providers/_connection-scope.mjs';
import { fetchJson, makeHttpCtx } from '../../providers/_http.mjs';
import { ROOT } from '../helpers.mjs';
import { describeSpawn } from '../helpers/describe-spawn.mjs';
import { listenOnSafePort } from '../helpers/listen-safe-port.mjs';

function derLen(n) {
  if (n < 128) return Buffer.from([n]);
  const bytes = [];
  for (let x = n; x > 0; x >>= 8) bytes.unshift(x & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLen(buf.length), buf]);
}

const seq = (...items) => derTag(0x30, items);
const set = (...items) => derTag(0x31, items);
const oid = (bytes) => derTag(0x06, Buffer.from(bytes));
const utf8 = (s) => derTag(0x0c, Buffer.from(s, 'utf8'));
const utc = (s) => derTag(0x17, Buffer.from(s, 'ascii'));
const derInt = (buf) => derTag(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);
const bitStr = (buf) => derTag(0x03, Buffer.concat([Buffer.from([0]), buf]));

function createTestCert(cn = 'localhost') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const algId = seq(oid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));
  const name = seq(set(seq(oid([0x55, 0x04, 0x03]), utf8(cn))));
  const validity = seq(utc('250101000000Z'), utc('350101000000Z'));
  const sanVal = seq(
    derTag(0x82, Buffer.from('localhost', 'ascii')),
    derTag(0x87, Buffer.from([127, 0, 0, 1])),
  );
  const exts = derTag(0xa3, [seq(seq(oid([0x55, 0x1d, 0x11]), derTag(0x04, [sanVal])))]);
  const tbs = seq(
    derTag(0xa0, [derInt(Buffer.from([2]))]),
    derInt(Buffer.from([1])),
    algId,
    name,
    validity,
    name,
    spki,
    exts,
  );
  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = seq(tbs, algId, bitStr(sig));
  const b64 = certDer.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function createAlpnGateServer({ cert, key }) {
  const seen = [];
  const server = https.createServer({
    key,
    cert,
    ALPNCallback({ protocols, servername }) {
      seen.push({ protocols, servername });
      return protocols[0];
    },
  }, (req, res) => {
    const sockAlpn = req.socket.alpnProtocol;
    if (sockAlpn) {
      res.writeHead(429, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' });
      res.end('<html>Security Check</html>');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ total: 1, alpn: sockAlpn ?? null }));
  });
  return { server, seen };
}

test('stock undici.Agent and withConnectionScope both offer ALPN http/1.1', async () => {
  const { cert, key } = createTestCert();
  const { server, seen } = createAlpnGateServer({ cert, key });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    // Control: stock undici.Agent advertises ALPN and gets 429. undici 7 offers
    // ['http/1.1']; undici 8 enables allowH2 by default and offers
    // ['http/1.1', 'h2']. Either way http/1.1 comes first, and the scoped and
    // direct connectors below offer http/1.1 alone.
    const stockAgent = new Agent({ connect: { ca: cert } });
    try {
      const blocked = await undiciFetch(`https://127.0.0.1:${port}/wday/cxs/acme/site/jobs`, {
        method: 'POST',
        body: '{}',
        dispatcher: stockAgent,
      });
      assert.equal(blocked.status, 429);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].protocols[0], 'http/1.1');
      assert.ok(
        seen[0].protocols.every((p) => p === 'http/1.1' || p === 'h2'),
        `unexpected ALPN offer: ${JSON.stringify(seen[0].protocols)}`,
      );
    } finally {
      await stockAgent.destroy();
    }

    // The scoped agent offers http/1.1 too (#9558): a host that resets a
    // handshake with no ALPN accepts this one. The 429 rather than a TLS error
    // also shows top-level agentOptions.tls / connectTimeout forwarding, since
    // the test certificate is trusted.
    seen.length = 0;
    await withConnectionScope(async () => {
      const { agent, fetch: scopedFetch } = currentConnectionScope();
      const res = await scopedFetch(`https://localhost:${port}/wday/cxs/acme/site/jobs`, {
        method: 'POST',
        body: '{}',
        dispatcher: agent,
      });
      assert.equal(res.status, 429);
    }, { agentOptions: { tls: { ca: cert }, connectTimeout: 5_000 } });
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].protocols, ['http/1.1']);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('withConnectionScope forwards top-level connectTimeout and fetchJson keeps IP guard inside scope', async () => {
  const prevTrustProxy = process.env.CAREER_OPS_TRUST_PROXY_EGRESS;
  process.env.CAREER_OPS_TRUST_PROXY_EGRESS = '0';
  const blackholeSockets = new Set();
  const blackhole = net.createServer((sock) => {
    blackholeSockets.add(sock);
    sock.on('close', () => blackholeSockets.delete(sock));
    sock.pause();
  });
  await new Promise((r) => blackhole.listen(0, '127.0.0.1', r));
  try {
    await withConnectionScope(async () => {
      const { agent, fetch: scopedFetch } = currentConnectionScope();
      await assert.rejects(
        scopedFetch(`https://127.0.0.1:${blackhole.address().port}/`, { dispatcher: agent }),
        (err) => (err?.cause?.code ?? err?.code) === 'UND_ERR_CONNECT_TIMEOUT',
      );
      // SSRF guard in _http.mjs still blocks private addresses inside withConnectionScope.
      await assert.rejects(
        fetchJson(`https://localhost:${blackhole.address().port}/`),
        (err) => (err?.cause?.code ?? err?.code) === 'ECAREEROPS_BLOCKED_ADDRESS',
      );
    }, { agentOptions: { connectTimeout: 80 } });
  } finally {
    if (prevTrustProxy === undefined) delete process.env.CAREER_OPS_TRUST_PROXY_EGRESS;
    else process.env.CAREER_OPS_TRUST_PROXY_EGRESS = prevTrustProxy;
    for (const sock of blackholeSockets) sock.destroy();
    await new Promise((r) => blackhole.close(r));
  }
});

test('createDirectConnect offers http/1.1, omits IP SNI, handles http and timeouts', async () => {
  const { createDirectConnect } = await import('../../providers/_tls-connect.mjs');
  const { cert, key } = createTestCert();
  const { server, seen } = createAlpnGateServer({ cert, key });
  const httpServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"plain":true}');
  });

  await Promise.all([
    new Promise((r) => server.listen(0, '127.0.0.1', r)),
    new Promise((r) => httpServer.listen(0, '127.0.0.1', r)),
  ]);

  // Passing ALPNProtocols / alpnProtocols in options is replaced by http/1.1.
  const connect = createDirectConnect({ ca: cert, ALPNProtocols: ['h2'], alpnProtocols: ['h2'] });
  const agent = new Agent({ connect });

  try {
    // IP literal must omit SNI (no ERR_TLS_CERT_ALTNAME_INVALID or invalid SNI) and offers http/1.1.
    const httpsRes = await undiciFetch(`https://127.0.0.1:${server.address().port}/`, { dispatcher: agent });
    assert.equal(httpsRes.status, 429);
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].protocols, ['http/1.1']);

    // Bracketed IPv6 explicit servername must also omit SNI, and multiple errors
    // must settle callback once without crashing.
    let cbCount = 0;
    const fakeUpgradeErrSock = new EventEmitter();
    await new Promise((resolve) => {
      connect({ hostname: '::1', host: '[::1]', servername: '[::1]', protocol: 'http:', httpSocket: fakeUpgradeErrSock }, (err) => {
        cbCount++;
        assert.match(err?.message ?? '', /TLS upgrade/);
        resolve();
      });
    });
    assert.equal(cbCount, 1);

    // Plain http:// still works via net.connect.
    const httpRes = await undiciFetch(`http://127.0.0.1:${httpServer.address().port}/`, { dispatcher: agent });
    assert.equal(httpRes.status, 200);
    assert.deepEqual(await httpRes.json(), { plain: true });

    // Unbracketed IPv6 literals (e.g. '::1') must NOT be stripped to ':' as TLS servername.
    const { default: tlsMod } = await import('node:tls');
    const origTlsConnect = tlsMod.connect;
    let capturedTlsOpts = null;
    tlsMod.connect = (opts) => {
      capturedTlsOpts = opts;
      const sock = new EventEmitter();
      sock.setKeepAlive = () => sock;
      sock.setNoDelay = () => sock;
      sock.destroy = () => sock;
      queueMicrotask(() => sock.emit('error', new Error('stop')));
      return sock;
    };
    try {
      await new Promise((resolve) => {
        connect({ hostname: '::1', host: '::1', servername: '::1', protocol: 'https:', port: 443 }, () => resolve());
      });
      assert.equal('servername' in (capturedTlsOpts ?? {}), false, 'unbracketed ::1 must omit TLS servername');
      assert.deepEqual(capturedTlsOpts?.ALPNProtocols, ['http/1.1']);
    } finally {
      tlsMod.connect = origTlsConnect;
    }

    // agentOptions.connect.socketPath must map to Node's IPC `path` option (not TCP).
    const sockDir = mkdtempSync(join(tmpdir(), 'co-alpn-sock-'));
    const sockPath = process.platform === 'win32'
      ? `\\\\.\\pipe\\co-alpn-sock-${process.pid}-${Date.now()}`
      : join(sockDir, 'provider.sock');
    const ipcServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ipc":true}');
    });
    await new Promise((r) => ipcServer.listen(sockPath, r));
    try {
      await withConnectionScope(async () => {
        const { agent: ipcAgent, fetch: scopedFetch } = currentConnectionScope();
        const ipcRes = await scopedFetch('http://localhost/', { dispatcher: ipcAgent });
        assert.equal(ipcRes.status, 200);
        assert.deepEqual(await ipcRes.json(), { ipc: true });
      }, { agentOptions: { connect: { socketPath: sockPath } } });
    } finally {
      await new Promise((r) => ipcServer.close(r));
      rmSync(sockDir, { recursive: true, force: true });
    }
  } finally {
    await agent.destroy();
    await Promise.all([
      new Promise((r) => server.close(r)),
      new Promise((r) => httpServer.close(r)),
    ]);
  }

  // Connect timeout destroys a stalled handshake and rejects once.
  const blackholeSockets = new Set();
  const blackhole = net.createServer((sock) => {
    blackholeSockets.add(sock);
    sock.on('close', () => blackholeSockets.delete(sock));
    sock.pause();
  });
  await new Promise((r) => blackhole.listen(0, '127.0.0.1', r));
  const fastTimeoutAgent = new Agent({ connect: createDirectConnect({ timeout: 80 }) });
  try {
    await assert.rejects(
      undiciFetch(`https://127.0.0.1:${blackhole.address().port}/`, { dispatcher: fastTimeoutAgent }),
      (err) => (err?.cause?.code ?? err?.code) === 'UND_ERR_CONNECT_TIMEOUT',
    );
  } finally {
    await fastTimeoutAgent.destroy();
    for (const sock of blackholeSockets) sock.destroy();
    await new Promise((r) => blackhole.close(r));
  }
});

test('Workday and Rippling hosts get the browser-like ClientHello, other hosts offer http/1.1', async () => {
  const { createDirectConnect, isBrowserLikeTlsHost, supportedGroups, BROWSER_LIKE_TLS } = await import('../../providers/_tls-connect.mjs');

  assert.equal(isBrowserLikeTlsHost('acme.wd3.myworkdayjobs.com'), true);
  assert.equal(isBrowserLikeTlsHost('ACME.WD5.MyWorkdayJobs.com'), true);
  assert.equal(isBrowserLikeTlsHost('wd3.myworkdaysite.com'), true);
  assert.equal(isBrowserLikeTlsHost('acme.wd3.myworkdayjobs.com.'), true);
  assert.equal(isBrowserLikeTlsHost('notmyworkdayjobs.com'), false);
  assert.equal(isBrowserLikeTlsHost('acme.myworkdayjobs.com.example.org'), false);
  assert.equal(isBrowserLikeTlsHost('boards-api.greenhouse.io'), false);
  assert.equal(isBrowserLikeTlsHost('ats.rippling.com'), true);
  assert.equal(isBrowserLikeTlsHost('ATS.Rippling.com.'), true);
  assert.equal(isBrowserLikeTlsHost('api.rippling.com'), false);
  assert.equal(isBrowserLikeTlsHost('notats.rippling.com'), false);
  assert.equal(isBrowserLikeTlsHost('ats.rippling.com.example.org'), false);
  assert.equal(isBrowserLikeTlsHost(undefined), false);

  // An OpenSSL build that does not know a group rejects the whole list, so the
  // next list is used; the profile carries whichever list this build accepts.
  assert.equal(supportedGroups(['NoSuchGroup:X25519', 'X25519:P-256']), 'X25519:P-256');
  assert.equal(supportedGroups(['NoSuchGroup']), undefined);
  assert.equal(BROWSER_LIKE_TLS.ecdhCurve, supportedGroups());

  const { default: tlsMod } = await import('node:tls');
  const origTlsConnect = tlsMod.connect;
  const captured = [];
  tlsMod.connect = (opts) => {
    captured.push(opts);
    const sock = new EventEmitter();
    sock.setKeepAlive = () => sock;
    sock.setNoDelay = () => sock;
    sock.destroy = () => sock;
    queueMicrotask(() => sock.emit('error', new Error('stop')));
    return sock;
  };
  const connectTo = (connect, hostname) => new Promise((resolve) => {
    connect({ hostname, host: hostname, protocol: 'https:', port: 443 }, () => resolve());
  });
  try {
    await connectTo(createDirectConnect({ ALPNProtocols: ['http/1.1'] }), 'acme.wd3.myworkdayjobs.com');
    await connectTo(createDirectConnect(), 'wd3.myworkdaysite.com');
    await connectTo(createDirectConnect({ ALPNProtocols: ['h2'] }), 'boards-api.greenhouse.io');
    await connectTo(createDirectConnect({ ciphers: 'TLS_AES_128_GCM_SHA256' }), 'acme.wd3.myworkdayjobs.com');
    await connectTo(createDirectConnect(), 'ats.rippling.com');
  } finally {
    tlsMod.connect = origTlsConnect;
  }
  const [workday, site, other, override, rippling] = captured;
  for (const call of [workday, site, rippling]) {
    assert.deepEqual(call.ALPNProtocols, ['h2', 'http/1.1'], 'a caller ALPN list is replaced by h2, http/1.1');
    assert.equal(call.ciphers, BROWSER_LIKE_TLS.ciphers);
    assert.equal(call.sigalgs, BROWSER_LIKE_TLS.sigalgs);
    assert.equal(call.requestOCSP, true);
    assert.equal(call.secureOptions, BROWSER_LIKE_TLS.secureOptions);
  }
  assert.deepEqual(other.ALPNProtocols, ['http/1.1'], 'another host offers http/1.1');
  assert.equal('ciphers' in other, false);
  assert.equal('sigalgs' in other, false);
  assert.equal(override.ciphers, 'TLS_AES_128_GCM_SHA256', 'a cipher list the caller passes wins');
  assert.deepEqual(override.ALPNProtocols, ['h2', 'http/1.1']);

  // A real handshake with the profile: OpenSSL accepts every option, and undici
  // speaks HTTP/2 when the server picks h2.
  const { cert, key } = createTestCert();
  const server = http2.createSecureServer({ cert, key, allowHTTP1: true }, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ httpVersion: req.httpVersion }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const agent = new Agent({
    connect: createDirectConnect({ ca: cert, servername: 'acme.wd3.myworkdayjobs.com', checkServerIdentity: () => undefined }),
  });
  try {
    const res = await undiciFetch(`https://127.0.0.1:${server.address().port}/wday/cxs/acme/site/jobs`, { method: 'POST', body: '{}', dispatcher: agent });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { httpVersion: '2.0' });
  } finally {
    await agent.destroy();
    await new Promise((r) => server.close(r));
  }
});

test('unscoped native fetchJson uses the direct connector while preserving globalThis.fetch stubs', async () => {
  // 1. In-process stub after _http.mjs import must still be honored even if
  // the host environment has trusted proxy egress variables configured.
  const realFetch = globalThis.fetch;
  const prevTrustProxy = process.env.CAREER_OPS_TRUST_PROXY_EGRESS;
  process.env.CAREER_OPS_TRUST_PROXY_EGRESS = '0';
  globalThis.fetch = async () => new Response('{"stubbed":"after"}', { status: 200 });
  try {
    assert.deepEqual(await fetchJson('https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/site/jobs'), { stubbed: 'after' });
  } finally {
    globalThis.fetch = realFetch;
    if (prevTrustProxy === undefined) delete process.env.CAREER_OPS_TRUST_PROXY_EGRESS;
    else process.env.CAREER_OPS_TRUST_PROXY_EGRESS = prevTrustProxy;
  }

  // 2. Preload --import stub before _http.mjs import must still be honored.
  const dir = mkdtempSync(join(tmpdir(), 'co-alpn-preload-'));
  try {
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, 'globalThis.fetch = async () => new Response(\'{"stubbed":"preload"}\', { status: 200 });\n');
    const httpUrl = pathToFileURL(join(ROOT, 'providers/_http.mjs')).href;
    const preResult = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preload).href, '--input-type=module', '-e', `
        import assert from 'node:assert/strict';
        const { fetchJson } = await import(${JSON.stringify(httpUrl)});
        assert.deepEqual(await fetchJson('https://acme.wd3.myworkdayjobs.com/jobs'), { stubbed: 'preload' });
      `],
      {
        encoding: 'utf8',
        timeout: 15_000,
        env: { ...process.env, CAREER_OPS_TRUST_PROXY_EGRESS: '0' },
      },
    );
    assert.equal(preResult.status, 0, describeSpawn(preResult));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // 3. Unstubbed native fetchJson (direct, inside withAbortScope, and under
  // CAREER_OPS_CONNECTION_SCOPE=0 with signal) routes through the direct
  // connector: a Workday host gets the browser-like profile with ALPN
  // h2, http/1.1, and another host offers http/1.1.
  const httpUrl = pathToFileURL(join(ROOT, 'providers/_http.mjs')).href;
  const scopeUrl = pathToFileURL(join(ROOT, 'providers/_connection-scope.mjs')).href;
  const tlsConnectUrl = pathToFileURL(join(ROOT, 'providers/_tls-connect.mjs')).href;
  const nativeScript = `
    import assert from 'node:assert/strict';
    import dns from 'node:dns';
    import tls from 'node:tls';
    import { EventEmitter } from 'node:events';

    dns.lookup = (_host, optsOrCb, maybeCb) => {
      const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
      const opts = typeof optsOrCb === 'object' && optsOrCb ? optsOrCb : {};
      if (opts.all) cb(null, [{ address: '93.184.216.34', family: 4 }]);
      else cb(null, '93.184.216.34', 4);
    };

    const recorded = [];
    tls.connect = (opts) => {
      recorded.push(opts);
      const sock = new EventEmitter();
      sock.setKeepAlive = () => sock;
      sock.setNoDelay = () => sock;
      sock.destroy = () => sock;
      queueMicrotask(() => sock.emit('error', Object.assign(new Error('probe stop'), { code: 'ECONNREFUSED' })));
      return sock;
    };

    const { makeHttpCtx } = await import(${JSON.stringify(httpUrl)});
    const { BROWSER_LIKE_TLS } = await import(${JSON.stringify(tlsConnectUrl)});
    const { withAbortScope, withConnectionScope } = await import(${JSON.stringify(scopeUrl)});

    await assert.rejects(
      makeHttpCtx().fetchJson('https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/site/jobs', { method: 'POST', body: '{}' }),
      /fetch failed|probe stop/i,
    );
    await assert.rejects(
      withAbortScope(new AbortController().signal, () =>
        makeHttpCtx().fetchJson('https://abort.wd3.myworkdayjobs.com/wday/cxs/acme/site/jobs', { method: 'POST', body: '{}' })),
      /fetch failed|probe stop/i,
    );
    process.env.CAREER_OPS_CONNECTION_SCOPE = '0';
    await assert.rejects(
      withConnectionScope(
        () => makeHttpCtx().fetchJson('https://noscope.wd3.myworkdayjobs.com/wday/cxs/acme/site/jobs', { method: 'POST', body: '{}' }),
        { signal: new AbortController().signal },
      ),
      /fetch failed|probe stop/i,
    );
    delete process.env.CAREER_OPS_CONNECTION_SCOPE;
    await assert.rejects(
      makeHttpCtx().fetchJson('https://boards-api.greenhouse.io/v1/boards/acme/jobs'),
      /fetch failed|probe stop/i,
    );

    assert.equal(recorded.length, 4, 'expected all 4 native requests to connect via tls.connect');
    const workdayCalls = recorded.slice(0, 3);
    for (const call of workdayCalls) {
      assert.deepEqual(call.ALPNProtocols, ['h2', 'http/1.1'], 'a Workday host offers h2 first');
      assert.equal(call.ciphers, BROWSER_LIKE_TLS.ciphers);
      assert.equal(call.sigalgs, BROWSER_LIKE_TLS.sigalgs);
      assert.equal(call.requestOCSP, true);
    }
    const other = recorded[3];
    assert.deepEqual(other.ALPNProtocols, ['http/1.1'], 'another host offers http/1.1');
    assert.equal('ciphers' in other, false, 'another host keeps Node default ciphers');
    assert.deepEqual(
      recorded.map((c) => c.servername),
      ['acme.wd3.myworkdayjobs.com', 'abort.wd3.myworkdayjobs.com', 'noscope.wd3.myworkdayjobs.com', 'boards-api.greenhouse.io'],
    );
  `;
  const nativeResult = spawnSync(process.execPath, ['--input-type=module', '-e', nativeScript], {
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, CAREER_OPS_TRUST_PROXY_EGRESS: '0' },
  });
  assert.equal(nativeResult.status, 0, describeSpawn(nativeResult));
});

test('through a trusted proxy, Workday and Rippling hosts still get the browser-like ClientHello inside the tunnel (#9414)', async () => {
  const { BROWSER_LIKE_TLS } = await import('../../providers/_tls-connect.mjs');

  // The target: records the server name and ALPN list of each ClientHello it
  // receives. Its certificate is self-signed, so every request fails after the
  // hello, which is all this test needs.
  const { cert, key } = createTestCert();
  const hellos = [];
  const target = tls.createServer({
    cert,
    key,
    ALPNCallback({ servername, protocols }) {
      hellos.push({ servername, protocols });
      return protocols[0];
    },
  }, (socket) => socket.destroy());
  target.on('tlsClientError', () => {});
  await new Promise((r) => target.listen(0, '127.0.0.1', r));

  // A plain CONNECT proxy that tunnels every destination to the target.
  const destinations = [];
  const proxy = http.createServer();
  proxy.on('connect', (req, client, head) => {
    destinations.push(req.url);
    const upstream = net.connect(target.address().port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
  });
  await listenOnSafePort(proxy);

  // The options of each TLS connection made inside a tunnel (it carries the
  // tunnel as `socket`); the call still goes to the real tls.connect.
  const originalConnect = tls.connect;
  const tunneled = [];
  tls.connect = function recordTunneled(opts, ...rest) {
    if (opts && typeof opts === 'object' && opts.socket) tunneled.push(opts);
    return originalConnect.call(this, opts, ...rest);
  };

  const keys = ['CAREER_OPS_TRUST_PROXY_EGRESS', 'http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY'];
  const prior = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    process.env.CAREER_OPS_TRUST_PROXY_EGRESS = '1';
    process.env.HTTPS_PROXY = `http://127.0.0.1:${proxy.address().port}`;
    process.env.NO_PROXY = '';

    await assert.rejects(fetchJson('https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/site/jobs', { timeoutMs: 5000 }));
    await assert.rejects(fetchJson('https://ats.rippling.com/api/v2/board/acme/jobs', { timeoutMs: 5000 }));
    await assert.rejects(fetchJson('https://jobs.example.com/api/jobs', { timeoutMs: 5000 }));
  } finally {
    tls.connect = originalConnect;
    for (const k of keys) {
      if (prior[k] === undefined) delete process.env[k];
      else process.env[k] = prior[k];
    }
    await new Promise((r) => proxy.close(r));
    await new Promise((r) => target.close(r));
  }

  assert.ok(destinations.includes('acme.wd3.myworkdayjobs.com:443'), 'the Workday request went through the proxy');
  assert.ok(destinations.includes('jobs.example.com:443'), 'the other request went through the proxy');

  for (const servername of ['acme.wd3.myworkdayjobs.com', 'ats.rippling.com']) {
    // On the wire: the hello offers h2 first, as BROWSER_LIKE_TLS does.
    const hello = hellos.find((h) => h.servername === servername);
    assert.ok(hello, `the target saw the ClientHello for ${servername}`);
    assert.deepEqual(hello.protocols, ['h2', 'http/1.1']);

    // The TLS options inside the tunnel are the browser-like profile.
    const options = tunneled.find((o) => o.servername === servername);
    assert.ok(options, `${servername} opened a TLS session inside the tunnel`);
    assert.equal(options.ciphers, BROWSER_LIKE_TLS.ciphers);
    assert.equal(options.sigalgs, BROWSER_LIKE_TLS.sigalgs);
    assert.equal(options.requestOCSP, true);
    assert.equal(options.secureOptions, BROWSER_LIKE_TLS.secureOptions);
  }
  const other = tunneled.find((o) => o.servername === 'jobs.example.com');
  assert.ok(other, 'the other request opened a TLS session inside the tunnel');
  assert.equal('ciphers' in other, false, 'another host keeps Node default ciphers');
  assert.equal('sigalgs' in other, false);
});
