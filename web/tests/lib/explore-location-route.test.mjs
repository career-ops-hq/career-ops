import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const cliStub = `
export const resolveCliOrFallback = () => ({ spec: { id: globalThis.__locationCli || "claude", name: "Fixture CLI", args: p => ["-p", p] }, binPath: "/fixture/never-run", substitutedFrom: null });
export const cliSubstitutionNotice = () => null;
export const cliUnavailableError = () => ({ error: "Fixture CLI unavailable" });`;
const spawnStub = `
import { EventEmitter } from "node:events";
import fs from "node:fs";
export function spawnHeadlessCli(bin, args, options) {
  const prompt = args.includes("-p") ? args[args.indexOf("-p") + 1] : args.at(-1);
  globalThis.__locationLaunch = { prompt, args, cwd: options.cwd, files: fs.readdirSync(options.cwd) };
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  child.stdout.setEncoding = child.stderr.setEncoding = () => {};
  child.kill = () => true;
  setImmediate(() => {
    const result = args.indexOf("--output-last-message");
    if (result !== -1) fs.writeFileSync(args[result + 1], "Fixture complete");
    child.emit("close", 0);
  });
  return child;
}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    const stubs = ${JSON.stringify({
      "@/lib/clis": cliStub,
      "@/lib/spawn-cli.mjs": spawnStub,
      "@/lib/cli-fencing-probe.mjs": "export const codexFencingSupported = async () => true;",
    })};
    if (Object.hasOwn(stubs, specifier)) return { url: "data:text/javascript," + encodeURIComponent(stubs[specifier]), shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { POST } = await import("../../src/app/api/explore/ai/route.ts");

function fixture(t, profile, override) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "co-explore-location-"));
  const root = path.join(base, "data");
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(root, "config"));
  fs.mkdirSync(path.join(root, "modes"));
  if (profile !== undefined) fs.writeFileSync(path.join(root, "config", "profile.yml"), profile);
  const previous = Object.fromEntries(["CAREER_OPS_ROOT", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_PROFILE"].map(key => [key, process.env[key]]));
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
  if (override === undefined) delete process.env.CAREER_OPS_PROFILE;
  else process.env.CAREER_OPS_PROFILE = path.isAbsolute(override) ? path.join(base, path.basename(override)) : override;
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    delete globalThis.__locationLaunch;
    delete globalThis.__locationCli;
    fs.rmSync(base, { recursive: true, force: true });
  });
  return root;
}

async function search(cliId = "claude") {
  globalThis.__locationCli = cliId;
  const response = await POST(new Request("http://fixture.invalid/api/explore/ai", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "platform engineering roles", cliId }),
  }));
  assert.equal(response.status, 200);
  await response.text();
  assert.ok(globalThis.__locationLaunch, "the real POST handler reaches the spawn boundary");
  return globalThis.__locationLaunch;
}

const strict = "location:\n  explore_filter: strict\ncompensation:\n  location_flexibility: Fixture metro only\n";
const flexible = "location:\n  explore_filter: flexible\n";
const countHardFilters = prompt => (prompt.match(/LOCATION IS A HARD PRE-FILTER/g) || []).length;

test("strict adds one instruction naming the effective default profile", async t => {
  const root = fixture(t, strict);
  const launch = await search();
  assert.equal(countHardFilters(launch.prompt), 1);
  assert.ok(launch.prompt.includes(JSON.stringify(path.join(root, "config", "profile.yml"))));
  assert.match(launch.prompt, /compensation\.location_flexibility/);
  assert.match(launch.prompt, /ambiguous/);
});

test("an absolute flexible override wins over a strict default profile", async t => {
  fixture(t, strict, path.resolve("selected.yml"));
  fs.writeFileSync(process.env.CAREER_OPS_PROFILE, flexible);
  const launch = await search();
  assert.equal(countHardFilters(launch.prompt), 0);
  assert.ok(launch.prompt.includes(process.env.CAREER_OPS_PROFILE));
});

test("a strict absolute override wins over a flexible default profile", async t => {
  fixture(t, flexible, path.resolve("selected.yml"));
  fs.writeFileSync(process.env.CAREER_OPS_PROFILE, strict);
  const launch = await search();
  assert.equal(countHardFilters(launch.prompt), 1);
  assert.ok(launch.prompt.includes(JSON.stringify(process.env.CAREER_OPS_PROFILE)));
});

test("a relative profile override is resolved from the data root", async t => {
  const root = fixture(t, flexible, "selected.yml");
  fs.writeFileSync(path.join(root, "selected.yml"), strict);
  const launch = await search();
  assert.equal(countHardFilters(launch.prompt), 1);
  assert.ok(launch.prompt.includes(JSON.stringify(path.join(root, "selected.yml"))));
});

test("strict Codex search can locate the default profile from its empty cwd", async t => {
  const root = fixture(t, strict);
  const launch = await search("codex");
  assert.notEqual(launch.cwd, root);
  assert.deepEqual(launch.files, []);
  assert.equal(countHardFilters(launch.prompt), 1);
  assert.ok(launch.prompt.includes(JSON.stringify(path.join(root, "config", "profile.yml"))));
});

// OpenCode cannot read a file outside its project, so the prompt carries the policy.
test("strict search carries the policy of a profile outside the project", async t => {
  fixture(t, flexible, path.resolve("selected.yml"));
  fs.writeFileSync(process.env.CAREER_OPS_PROFILE, "location:\n  explore_filter: strict\n  country: Fixtureland\ncompensation:\n  location_flexibility: Fixture metro only\n  minimum: fixture-pay-floor\n");
  const { prompt } = await search();
  assert.match(prompt, /Fixture metro only/);
  assert.match(prompt, /Fixtureland/);
  assert.doesNotMatch(prompt, /fixture-pay-floor/);
});

// Inverse case: without strict, the policy stays out of the prompt, as before.
test("flexible search leaves the location policy out of the prompt", async t => {
  fixture(t, "location:\n  explore_filter: flexible\n  country: Fixtureland\ncompensation:\n  location_flexibility: Fixture metro only\n");
  const { prompt } = await search();
  assert.doesNotMatch(prompt, /Fixture metro only|Fixtureland/);
});

for (const [name, profile] of [["flexible", flexible], ["missing", undefined], ["empty", ""], ["comment-only", "# nothing configured yet\n"], ["explicit null document", "null\n...\n"]]) {
  test(`${name} profile keeps the flexible default`, async t => {
    fixture(t, profile);
    assert.equal(countHardFilters((await search()).prompt), 0);
  });
}

test("flexible search keeps the default generous-finder location instruction", async t => {
  fixture(t, flexible);
  assert.match((await search()).prompt, /when a constraint \(location, seniority, stage\) can't be confirmed/);
});

test("a CR-only strict profile after a comment is still parsed", async t => {
  fixture(t, "# header\rlocation:\r  explore_filter: strict\r");
  assert.equal(countHardFilters((await search()).prompt), 1);
});

for (const [name, profile] of [["unclosed flow", "location: ["], ["bad value after a comment", "# header\nlocation: [\n"], ["NUL byte in a comment-only file", "# header\u0000\n"]]) {
test(`malformed profile (${name}) is reported and no search starts`, async t => {
  fixture(t, profile);
  const response = await POST(new Request("http://fixture.invalid/api/explore/ai", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "platform engineering roles", cliId: "claude" }),
  }));
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.code, "PROFILE_INVALID");
  assert.match(body.error, /profile\.yml/);
  assert.equal(globalThis.__locationLaunch, undefined);
});
}
