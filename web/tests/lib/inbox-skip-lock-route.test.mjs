// /api/inbox/skip writes data/pipeline.md under the checkout's pipeline lock.
// In a multi-root install (CAREER_OPS_ROOT is a data-only folder, scripts live
// in CAREER_OPS_CODE_ROOT) the lock must come from the checkout, and when the
// checkout has none the route answers 503 and leaves pipeline.md untouched: a
// pipeline-lock.mjs sitting in the data folder is not used.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import "../helpers/web-ts-alias-loader.mjs";

// The core CI installs root dependencies only, without Next. Stub just its
// response adapter (as gated-run-log.test.mjs does) and run the real handler.
const frameworkAdapter = `data:text/javascript,${encodeURIComponent("export const NextResponse = { json: (body, init) => Response.json(body, init) };")}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return { url: ${JSON.stringify(frameworkAdapter)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

const BETA = "https://jobs.lever.co/beta/2";
const PENDING = `## Pending\n\n- [ ] ${BETA} | Beta | Platform Engineer | NYC\n`;
const SKIPPED = `## Pending\n\n- [x] ${BETA} | Beta | Platform Engineer | NYC\n`;

const temps = [];
function tempDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

async function withRoots(codeRoot, dataRoot, fn) {
  const keys = ["CAREER_OPS_CODE_ROOT", "CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CAREER_OPS_TRACKER"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.CAREER_OPS_CODE_ROOT = codeRoot;
  process.env.CAREER_OPS_ROOT = dataRoot;
  process.env.CAREER_OPS_DATA_DIR = "";
  process.env.CAREER_OPS_TRACKER = "";
  try {
    return await fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

async function post(body) {
  const { POST } = await import("@/app/api/inbox/skip/route.ts");
  const res = await POST(new Request("http://localhost/api/inbox/skip", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
}

test("/api/inbox/skip answers 503 and leaves pipeline.md alone when the checkout has no pipeline-lock", async () => {
  // The lock lives in the code checkout; a data-only root that is not the
  // checkout must never be written without it, even if a pipeline-lock.mjs sits
  // in the data directory.
  const data = tempDir("inbox-skip-nolock-data-");
  const code = tempDir("inbox-skip-nolock-code-");
  fs.mkdirSync(path.join(data, "data"));
  const file = path.join(data, "data", "pipeline.md");
  fs.writeFileSync(file, PENDING);
  fs.writeFileSync(path.join(code, "unrelated.mjs"), "");
  fs.writeFileSync(path.join(data, "pipeline-lock.mjs"), "export const withPipelineLock = () => {};\n");

  await withRoots(code, data, async () => {
    assert.deepEqual(await post({ url: BETA }), {
      status: 503,
      body: { error: "inbox skip needs the career-ops scripts; this root has data only", code: "core-script-missing" },
    });
  });
  assert.equal(fs.readFileSync(file, "utf8"), PENDING, "pipeline.md must not be written without the lock");
});
