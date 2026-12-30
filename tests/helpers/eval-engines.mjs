// tests/helpers/eval-engines.mjs — run each direct-API evaluator against one
// data root and capture the system prompt it built, with no network.
//
// gemini-eval prints its prompt under --context-only. ollama-eval and
// openai-eval send to a local mock that records the request. batch-evaluate-gemini
// and openrouter-runner return their prompt from loadContext().
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { listenOnSafePort } from './listen-safe-port.mjs';
import { ROOT, NODE } from '../helpers.mjs';

/**
 * A throwaway data root with a profile, CV, _profile.md and a JD.
 *
 * @param {string} yaml - config/profile.yml text.
 * @param {{custom?: string}} [opts] - modes/_custom.md text; omitted means no file.
 * @returns {string}
 */
export function dataRoot(yaml, { custom } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'eval-engines-'));
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, 'modes'));
  writeFileSync(join(root, 'config', 'profile.yml'), yaml);
  writeFileSync(join(root, 'cv.md'), '# Test Candidate\n');
  writeFileSync(join(root, 'modes', '_profile.md'), '# Profile\n');
  if (custom !== undefined) writeFileSync(join(root, 'modes', '_custom.md'), custom);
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

/** The file list an engine logged on its `Mode files:` line. */
export const modeFilesLine = (out) => out.match(/🧭 +Mode files: ([^\r\n]+)/)?.[1] ?? null;

/** The system prompt from a captured chat request body, decoded. */
function systemMessage(body) {
  if (!body) return null;
  const { messages } = JSON.parse(body);
  const content = messages.find((m) => m.role === 'system')?.content;
  return Array.isArray(content) ? content.map((part) => part.text).join('') : content;
}

/** Each engine, run against one data root: what it logged, and the system prompt it built. */
export const ENGINES = {
  'gemini-eval': async (root) => {
    const r = await run([join(ROOT, 'gemini-eval.mjs'), '--file', join(root, 'jd.txt'), '--no-save', '--context-only'], root,
      { GEMINI_API_KEY: 'mock-api-key-12345' });
    return { ...r, prompt: r.out.match(/<<<SYSTEM PROMPT\n([\s\S]*)\nSYSTEM PROMPT>>>/)?.[1] ?? null };
  },
  'ollama-eval': async (root) => {
    const mock = await mockEndpoint((req, res) => {
      if (req.url === '/api/tags') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"models":[]}'); return; }
      res.writeHead(500); res.end('mock');
    });
    try {
      const r = await run([join(ROOT, 'ollama-eval.mjs'), `--url=${mock.url}`, '--no-save', '--file', join(root, 'jd.txt')], root,
        { OLLAMA_NUM_CTX: '1000000' });
      return { ...r, prompt: systemMessage(mock.bodies.find((body) => body.includes('"messages"'))) };
    } finally { mock.close(); }
  },
  'openai-eval': async (root) => {
    const mock = await mockEndpoint((req, res) => { res.writeHead(500); res.end('mock'); });
    try {
      const r = await run([join(ROOT, 'openai-eval.mjs'), `--url=${mock.url}/v1`, '--model=test/model', '--key=sk-test',
        '--no-save', '--no-compress', '--file', join(root, 'jd.txt')], root);
      return { ...r, prompt: systemMessage(mock.bodies.find((body) => body.includes('"messages"'))) };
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

/** Run every engine against `root` in parallel. */
export async function runEngines(root) {
  return Promise.all(Object.entries(ENGINES).map(async ([engine, runEngine]) => [engine, await runEngine(root)]));
}
