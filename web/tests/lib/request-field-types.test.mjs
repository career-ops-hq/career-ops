import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import "../helpers/web-ts-alias-loader.mjs";

const { POST: override } = await import("../../src/app/api/followups/override/route.ts");
const { POST: explore } = await import("../../src/app/api/explore/ai/route.ts");

const post = (handler, body) => handler(new Request("http://127.0.0.1/api/test", {
  method: "POST", body: JSON.stringify(body),
}));

for (const value of [42, 0, true, false, {}, [], ["2026-11-24"]]) {
  test(`override rejects non-string date ${JSON.stringify(value)}`, async () => {
    const response = await post(override, { appNum: 1, date: value });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "date must be a string");
  });
  test(`explore rejects non-string query ${JSON.stringify(value)}`, async () => {
    const response = await post(explore, { query: value, cliId: "unavailable-test-cli" });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "query and cliId required");
  });
}

for (const value of [undefined, null, "", "  "]) {
  test(`override preserves calendar validation for ${JSON.stringify(value)}`, async () => {
    const response = await post(override, { appNum: 1, date: value });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "date must be a real calendar date (YYYY-MM-DD)");
  });
  test(`explore requires nonempty query for ${JSON.stringify(value)}`, async () => {
    const response = await post(explore, { query: value, cliId: "unavailable-test-cli" });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "query and cliId required");
  });
}

for (const date of ["2026-02-29", "2026-11-24x"]) {
  test(`override rejects invalid calendar date ${date}`, async () => {
    const response = await post(override, { appNum: 1, date });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "date must be a real calendar date (YYYY-MM-DD)");
  });
}

// Stop at root resolution, before any user data is read or a pin is written.
// A valid field must reach this boundary; rejecting every request cannot pass.
for (const [name, handler, body] of [
  ["override", override, { appNum: 1, date: " 2026-11-24 " }],
  ["explore", explore, { query: " remote engineering ", cliId: "unavailable-test-cli" }],
]) {
  test(`${name} accepts a nonempty string up to the I/O boundary`, async (t) => {
    const boundary = new Error("root resolution boundary");
    t.mock.method(process, "cwd", () => { throw boundary; });
    // CLI detection must not consult installed executables or start a CLI.
    t.mock.method(fs, "accessSync", () => { throw new Error("not installed"); });
    await assert.rejects(post(handler, body), (error) => error === boundary);
  });
}
