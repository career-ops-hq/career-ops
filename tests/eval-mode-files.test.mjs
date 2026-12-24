// tests/eval-mode-files.test.mjs — every evaluation engine reads the same mode
// files for the same profile.
//
// Each engine used to work out language.modes_dir on its own. gemini-eval and
// the web read it, the other engines never did, so a `modes_dir: modes/it`
// profile was scored under Italian rules by one engine and global rules by the
// next. lib/eval-mode-files.mjs now owns the resolution. This suite pins its
// rules, checks the web's byte copy, then runs every engine against the same
// profiles and compares what each one loaded and sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { listenOnSafePort } from './helpers/listen-safe-port.mjs';
import { ROOT, NODE, rmSync } from './helpers.mjs';
import { describeEvalModeFiles, resolveEvalModeFiles } from '../lib/eval-mode-files.mjs';

const resolve = (modesDir) => resolveEvalModeFiles(ROOT, modesDir);
// A core-only checkout has no web/, so there is no copy to compare.
const NO_WEB = !existsSync(join(ROOT, 'web', 'src'));

test('the web copy is byte-identical to lib/eval-mode-files.mjs', { skip: NO_WEB }, () => {
  const core = readFileSync(join(ROOT, 'lib', 'eval-mode-files.mjs'));
  const web = readFileSync(join(ROOT, 'web', 'src', 'lib', 'core', 'eval-mode-files.mjs'));
  assert.ok(core.equals(web), 'web/src/lib/core/eval-mode-files.mjs drifted from lib/eval-mode-files.mjs');
});

test('no modes_dir reads the English canon only', () => {
  for (const value of [undefined, null, '', 'modes', ['modes']]) {
    assert.deepEqual(resolve(value), {
      markets: ['modes'],
      evalModeFile: 'modes/oferta.md',
      sharedFiles: ['modes/_shared.md'],
      evaluationFiles: ['modes/oferta.md'],
      warnings: [],
    }, JSON.stringify(value));
  }
});

test('modes/it layers the Italian market on the English canon', () => {
  for (const value of ['modes/it', 'modes/it/', './modes/it', ['modes/it']]) {
    assert.deepEqual(resolve(value), {
      markets: ['modes/it'],
      evalModeFile: 'modes/it/annuncio.md',
      sharedFiles: ['modes/_shared.md', 'modes/it/_shared.md'],
      evaluationFiles: ['modes/oferta.md', 'modes/it/annuncio.md'],
      warnings: [],
    }, JSON.stringify(value));
  }
});

// Its title, "Full A-H Evaluation", is the one an A-F/A-G title match missed.
test('modes/sg resolves to offer.md', () => {
  const files = resolve('modes/sg');
  assert.equal(files.evalModeFile, 'modes/sg/offer.md');
  assert.deepEqual(files.evaluationFiles, ['modes/oferta.md', 'modes/sg/offer.md']);
  assert.deepEqual(files.sharedFiles, ['modes/_shared.md', 'modes/sg/_shared.md']);
});

test('a list declares several markets; the first supplies the evaluation mode', () => {
  const files = resolve(['modes/de', 'modes/zh']);
  assert.deepEqual(files.markets, ['modes/de', 'modes/zh']);
  assert.deepEqual(files.sharedFiles, ['modes/_shared.md', 'modes/de/_shared.md', 'modes/zh/_shared.md']);
  assert.deepEqual(files.evaluationFiles, ['modes/oferta.md', 'modes/de/angebot.md']);
  // `modes` is a declared market of its own; its _shared.md is the baseline, never repeated.
  assert.deepEqual(resolve(['modes', 'modes/zh']).sharedFiles, ['modes/_shared.md', 'modes/zh/_shared.md']);
  assert.deepEqual(resolve(['modes/de', 'modes/de']).markets, ['modes/de']);
});

test('an unusable primary keeps the English evaluation mode and never promotes a later market', () => {
  const files = resolve(['modes/does-not-exist', 'modes/de']);
  assert.deepEqual(files.markets, ['modes', 'modes/de']);
  assert.deepEqual(files.evaluationFiles, ['modes/oferta.md']);
  assert.deepEqual(files.sharedFiles, ['modes/_shared.md', 'modes/de/_shared.md']);
  assert.match(files.warnings[0], /modes_dir "modes\/does-not-exist" not found/);
});

test('a modes_dir that is not a market set is skipped with a warning', () => {
  for (const value of ['modes/../etc', '/etc', 'templates', 'modes/de/extra', 42, 'modes/interview', 'modes/pdf']) {
    const files = resolve(value);
    assert.deepEqual(files.evaluationFiles, ['modes/oferta.md'], JSON.stringify(value));
    assert.deepEqual(files.sharedFiles, ['modes/_shared.md'], JSON.stringify(value));
    assert.equal(files.warnings.length, 1, JSON.stringify(value));
  }
});

test('a directory with two evaluation modes, or a _shared.md that is no file, is not a market set', () => {
  const root = mkdtempSync(join(tmpdir(), 'eval-mode-files-'));
  try {
    mkdirSync(join(root, 'modes', 'xx'), { recursive: true });
    writeFileSync(join(root, 'modes', 'xx', '_shared.md'), '# Shared\n');
    writeFileSync(join(root, 'modes', 'xx', 'a.md'), '# Mode: a — Full A-G Evaluation\n');
    writeFileSync(join(root, 'modes', 'xx', 'b.md'), '﻿# Mode: b — Full A–H Evaluation\n');
    const files = resolveEvalModeFiles(root, 'modes/xx');
    assert.deepEqual(files.evaluationFiles, ['modes/oferta.md']);
    assert.match(files.warnings[0], /2 evaluation modes \(a\.md, b\.md\)/);
    // A directory named _shared.md is not the market's shared context.
    mkdirSync(join(root, 'modes', 'yy', '_shared.md'), { recursive: true });
    writeFileSync(join(root, 'modes', 'yy', 'a.md'), '# Mode: a — Full A-G Evaluation\n');
    assert.match(resolveEvalModeFiles(root, 'modes/yy').warnings[0], /has no _shared\.md/);
    // A-F inside a word, ASCII or not, is no block range and makes no second evaluation mode.
    mkdirSync(join(root, 'modes', 'zz'), { recursive: true });
    writeFileSync(join(root, 'modes', 'zz', '_shared.md'), '# Shared\n');
    writeFileSync(join(root, 'modes', 'zz', 'architecture.md'), '# DATA-FLOW\n');
    writeFileSync(join(root, 'modes', 'zz', 'buero.md'), '# A-FÖRMIGE BÜROGEBÄUDE\n');
    writeFileSync(join(root, 'modes', 'zz', 'gebaeude.md'), '# ÜA-G\n');
    writeFileSync(join(root, 'modes', 'zz', 'offer.md'), '# Mode: offer — Full A-H Evaluation\n');
    assert.deepEqual(resolveEvalModeFiles(root, 'modes/zz').evaluationFiles, ['modes/oferta.md', 'modes/zz/offer.md']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A market set is a directory with its own _shared.md; each must resolve to
// exactly one evaluation mode of its own, or every engine falls back to English.
test('every market directory in the repo resolves to its own evaluation mode', () => {
  const markets = readdirSync(join(ROOT, 'modes'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(ROOT, 'modes', entry.name, '_shared.md')))
    .map((entry) => entry.name);
  assert.ok(markets.length >= 20, `found only ${markets.length} market directories`);
  for (const market of markets) {
    const files = resolve(`modes/${market}`);
    assert.deepEqual(files.warnings, [], market);
    assert.match(files.evalModeFile, new RegExp(`^modes/${market}/[^/]+\\.md$`), market);
  }
});

// ── engine parity ────────────────────────────────────────────────────────

const PROFILES = {
  'no modes_dir': { yaml: 'language:\n  output: en\n', modesDir: undefined },
  'modes/it': { yaml: 'language:\n  modes_dir: modes/it\n', modesDir: 'modes/it' },
  'modes/sg': { yaml: 'language:\n  modes_dir: modes/sg\n', modesDir: 'modes/sg' },
  '[modes/de, modes/zh]': { yaml: 'language:\n  modes_dir:\n    - modes/de\n    - modes/zh\n', modesDir: ['modes/de', 'modes/zh'] },
};

// Every market file sits after a `[path]` line in the assembled prompt.
const LAYER_FILES = ['modes/it/_shared.md', 'modes/it/annuncio.md', 'modes/sg/_shared.md', 'modes/sg/offer.md',
  'modes/de/_shared.md', 'modes/de/angebot.md', 'modes/zh/_shared.md', 'modes/zh/oferta.md'];

function dataRoot(yaml) {
  const root = mkdtempSync(join(tmpdir(), 'eval-mode-parity-'));
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, 'modes'));
  writeFileSync(join(root, 'config', 'profile.yml'), yaml);
  writeFileSync(join(root, 'cv.md'), '# Test Candidate\n');
  writeFileSync(join(root, 'modes', '_profile.md'), '# Profile\n');
  writeFileSync(join(root, 'jd.txt'), 'Senior Platform Engineer at Acme.\n');
  return root;
}

function childEnv(root, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(CAREER_OPS_|OPENAI_|OLLAMA_|GEMINI_|OPENROUTER_)/.test(key)));
  return { ...env, CAREER_OPS_ROOT: root, ...extra };
}

function run(args, root, extra) {
  return new Promise((done) => {
    execFile(NODE, args, { cwd: root, env: childEnv(root, extra), timeout: 60_000, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => done({ code: err ? err.code : 0, out: `${stdout ?? ''}${stderr ?? ''}` }));
  });
}

/** Start a local endpoint that records each request body and answers with `reply`. */
async function mockEndpoint(reply) {
  const bodies = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      bodies.push(raw);
      reply(req, res);
    });
  });
  await listenOnSafePort(server);
  return { url: `http://127.0.0.1:${server.address().port}`, bodies, close: () => server.close() };
}

const modeFilesLine = (out) => out.match(/🧭 +Mode files: ([^\r\n]+)/)?.[1] ?? null;

/** Each engine, run against one data root: what it logged, and the prompt it built, when observable. */
const ENGINES = {
  'gemini-eval': async (root) => {
    const r = await run([join(ROOT, 'gemini-eval.mjs'), '--file', join(root, 'jd.txt'), '--no-save', '--context-only'], root,
      { GEMINI_API_KEY: 'mock-api-key-12345' });
    return { ...r, prompt: null };
  },
  'ollama-eval': async (root) => {
    const mock = await mockEndpoint((req, res) => {
      if (req.url === '/api/tags') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"models":[]}'); return; }
      res.writeHead(500); res.end('mock');
    });
    try {
      const r = await run([join(ROOT, 'ollama-eval.mjs'), `--url=${mock.url}`, '--no-save', '--file', join(root, 'jd.txt')], root,
        { OLLAMA_NUM_CTX: '1000000' });
      return { ...r, prompt: mock.bodies.find((body) => body.includes('"messages"')) ?? null };
    } finally { mock.close(); }
  },
  'openai-eval': async (root) => {
    const mock = await mockEndpoint((req, res) => { res.writeHead(500); res.end('mock'); });
    try {
      const r = await run([join(ROOT, 'openai-eval.mjs'), `--url=${mock.url}/v1`, '--model=test/model', '--key=sk-test',
        '--no-save', '--no-compress', '--file', join(root, 'jd.txt')], root);
      return { ...r, prompt: mock.bodies.find((body) => body.includes('"messages"')) ?? null };
    } finally { mock.close(); }
  },
  'batch-evaluate-gemini': async (root) => {
    const url = pathToFileURL(join(ROOT, 'batch-evaluate-gemini.mjs')).href;
    const r = await run(['--input-type=module', '-e',
      `const { loadContext } = await import(${JSON.stringify(url)}); process.stdout.write('<<<' + loadContext('full') + '>>>');`], root);
    return { ...r, prompt: r.out.match(/<<<([\s\S]*)>>>/)?.[1] ?? null };
  },
  'openrouter-runner': async (root) => {
    const url = pathToFileURL(join(ROOT, 'openrouter-runner.mjs')).href;
    const r = await run(['--input-type=module', '-e',
      `const { loadContext, buildSystemPrompt } = await import(${JSON.stringify(url)});
       const ctx = loadContext();
       process.stdout.write('<<<' + buildSystemPrompt(ctx.evaluation, ctx, { evaluate: true }) + '>>>');`], root);
    return { ...r, prompt: r.out.match(/<<<([\s\S]*)>>>/)?.[1] ?? null };
  },
};

for (const [name, profile] of Object.entries(PROFILES)) {
  test(`every engine loads the same mode files for ${name}`, async () => {
    const expected = resolve(profile.modesDir);
    const root = dataRoot(profile.yaml);
    try {
      const results = await Promise.all(Object.entries(ENGINES).map(async ([engine, runEngine]) => [engine, await runEngine(root)]));
      for (const [engine, result] of results) {
        assert.equal(modeFilesLine(result.out), describeEvalModeFiles(expected), `${engine}\n${result.out.slice(-1500)}`);
        if (engine === 'gemini-eval') continue;
        assert.ok(result.prompt, `${engine} built no prompt\n${result.out.slice(-1500)}`);
        const layers = [...expected.sharedFiles, ...expected.evaluationFiles].filter((file) => LAYER_FILES.includes(file));
        for (const file of LAYER_FILES) {
          assert.equal(result.prompt.includes(`[${file}]`), layers.includes(file), `${engine}: ${file}`);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
