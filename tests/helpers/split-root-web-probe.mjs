// Child process for tests/split-root.test.mjs: runs one web call site against a
// data root outside the checkout and writes what it saw, as JSON, to
// SPLIT_ROOT_OUT.
//
//   node --experimental-strip-types split-root-web-probe.mjs <case>
//
// The parent runs it with cwd <checkout>/web and CAREER_OPS_CODE_ROOT unset, the
// layout `next start` has, so each module finds the checkout through
// resolveCodeRoot()'s own default and the data root through CAREER_OPS_ROOT.
// A child, not an import: the web modules are TypeScript, and Node 22.13 (the
// engines floor) strips types only behind --experimental-strip-types.
//
// Routes that would start an AI CLI get a spawnHeadlessCli stub that records
// what the CLI would have been given (every argument, and the text of any
// argument that names a file, since a long prompt is spilled to one) to
// SPLIT_ROOT_SPAWN_CAPTURE, then throws. No CLI, browser or network is used.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const WEB = process.cwd();
const CHECKOUT = join(WEB, '..');
const DATA_ROOT = process.env.CAREER_OPS_ROOT;
const OUT = process.env.SPLIT_ROOT_OUT;
if (!DATA_ROOT || !OUT) throw new Error('split-root web probe: CAREER_OPS_ROOT and SPLIT_ROOT_OUT are required');

await import(pathToFileURL(join(WEB, 'tests', 'helpers', 'web-ts-alias-loader.mjs')).href);

const cliStub = `export const resolveCliOrFallback = () => ({ spec: { id: "claude", streamArgs: () => ["--print"], args: () => ["--print"], parseEvent: () => null }, binPath: "/fixture/never-run" });
export const cliSubstitutionNotice = () => null;
export const cliUnavailableError = () => ({ error: "Fixture CLI unavailable" });`;
const spawnStub = `import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
export function spawnHeadlessCli(_bin, args) {
  const files = args.filter((a) => typeof a === "string" && a.length < 4096 && existsSync(a) && statSync(a).isFile());
  writeFileSync(process.env.SPLIT_ROOT_SPAWN_CAPTURE, [...args, ...files.map((f) => readFileSync(f, "utf8"))].join("\\n"));
  throw new Error("split-root fixture: no AI process may start");
}`;
const nextServerStub = `export class NextResponse extends Response {
  static json(body, init = {}) {
    const headers = new Headers(init.headers || {});
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(JSON.stringify(body), { status: init.status ?? 200, headers });
  }
}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    const stubs = ${JSON.stringify({ '@/lib/clis': cliStub, '@/lib/spawn-cli.mjs': spawnStub, 'next/server': nextServerStub })};
    if (Object.hasOwn(stubs, specifier)) return { url: "data:text/javascript," + encodeURIComponent(stubs[specifier]), shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

const web = (rel) => import(pathToFileURL(join(WEB, 'src', rel)).href);
const core = (rel) => import(pathToFileURL(join(CHECKOUT, rel)).href);

const post = (url, body) => new Request(`http://fixture.invalid${url}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Call a route and return its status, its body, and what the CLI would have been given. */
async function route(rel, body, url) {
  const { POST } = await web(rel);
  const response = await POST(post(url, body));
  const capture = process.env.SPLIT_ROOT_SPAWN_CAPTURE;
  return {
    status: response.status,
    body: await response.text(),
    spawned: capture && existsSync(capture) ? readFileSync(capture, 'utf8') : null,
  };
}

const CASES = {
  async 'followups-lock'() {
    const { withFollowupsLock } = await web('lib/core/followups-lock.ts');
    const lockDir = process.env.CAREER_OPS_FOLLOWUPS_LOCK;
    const heldDuringWrite = await withFollowupsLock(join(DATA_ROOT, 'data', 'follow-ups.md'), () => existsSync(lockDir));
    return { heldDuringWrite };
  },
  async pipeline() {
    const { addOffersToPipeline } = await web('lib/core/pipeline.ts');
    return addOffersToPipeline([{
      url: 'https://example.com/split-root/pipeline', company: 'Acme', title: 'Platform Engineer', location: 'Remote', source: 'fixture',
    }]);
  },
  async 'run-evaluate'() {
    return route('app/api/run/route.ts', { kind: 'evaluate', cliId: 'claude', input: 'https://jobs.example.test/split-root' }, '/api/run');
  },
  async 'run-pdf'() {
    return route('app/api/run/route.ts', { kind: 'pdf', cliId: 'claude', input: '1' }, '/api/run');
  },
  // The pdf run resolves the template before the worker starts but uses it only
  // after the worker answers, so the route cannot show it here. This makes the
  // route's call with the roots the route computes.
  async 'cv-template'() {
    const { resolveCvTemplate } = await web('lib/core/cv-template.mjs');
    const { resolveCodeRoot } = await web('lib/core/code-root.mjs');
    const { careerOpsRoot } = await web('lib/career-ops.ts');
    return { template: await resolveCvTemplate(resolveCodeRoot(process.cwd(), process.env), careerOpsRoot()) };
  },
  async 'inbox-skip'() {
    return route('app/api/inbox/skip/route.ts', { url: 'https://example.com/split-root/skip' }, '/api/inbox/skip');
  },
  async 'pdf-index'() {
    const { resolvePdfIndexPath } = await web('lib/core/pdf-index.ts');
    return { indexPath: await resolvePdfIndexPath() };
  },
  async 'text-key'() {
    const { getNormalizeTextKey } = await web('lib/core/text-key.ts');
    const { normalizeTextKey } = await core('tracker-parse.mjs');
    return { isCore: (await getNormalizeTextKey()) === normalizeTextKey };
  },
  async states() {
    const { readCanonicalStates } = await web('lib/core/states.ts');
    return { states: readCanonicalStates() };
  },
  async 'explore-ai'() {
    return route('app/api/explore/ai/route.ts', { query: 'platform roles in Berlin', cliId: 'claude' }, '/api/explore/ai');
  },
  async 'cv-ingest'() {
    return route('app/api/cv/ingest/route.ts', { text: '# Jane Fixture\n\nEngineer at Example Co.\n', cliId: 'claude' }, '/api/cv/ingest');
  },
};

const name = process.argv[2];
if (!Object.hasOwn(CASES, name)) throw new Error(`split-root web probe: unknown case ${name}`);
writeFileSync(OUT, JSON.stringify(await CASES[name]()));
