// inbox-name.mjs keeps its own copy of three url-key.mjs rules: which fragment
// routes name a posting, when a Greenhouse embed `token` is the posting id, and
// when Microsoft's `pid` is. This checks the copy against the core by
// behaviour, through functions url-key.mjs already exports, so a change to the
// core rules that the inbox name does not follow fails here instead of quietly
// showing the wrong name.
//
// Run (from web/):        node --test tests/lib/inbox-name-core-parity.test.mjs
// From the repo root:     node --test web/tests/lib/inbox-name-core-parity.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveCodeRoot } from "../../src/lib/core/code-root.mjs";
import { urlName } from "../../src/lib/inbox-name.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.join(resolveCodeRoot(path.join(HERE, "..", "..")), "url-key.mjs");
const core = fs.existsSync(CORE) ? await import(pathToFileURL(CORE).href) : null;
const skip = core ? false : "url-key.mjs not found next to web/";

// The inbox only ever hides more than the core: an id must also be a short
// opaque token (letters, digits, `_` or `-`, at most 40 characters), and a
// numeric board id at most 20 digits. Every id below fits both limits.
test("a fragment shows in the inbox name exactly when the core reads it as a posting route, with the same id", { skip }, () => {
  const hashes = [
    "#/job/abc123", "#/jobs/abc123", "#/job/abc123/", "#!/job/77", "#!/jobs/77/?ref=x",
    "#detail/job/77", "#detail/jobs/77", "#/JOB/77", "#/job/a%2Db",
    "#/about", "#/job/", "#/job/a/b", "#job/77", "#detail/77", "#/team/jobs/77", "#",
  ];
  for (const hash of hashes) {
    const name = urlName(`https://careers.example.com/open${hash}`);
    const id = core.fragmentPostingId(hash);
    assert.equal(name.includes("#"), id !== null, hash);
    if (id !== null) assert.ok(name.endsWith(`#/job/${id}`), `${hash} -> ${name}`);
  }
});

const GREENHOUSE_HOSTS = [
  "boards.greenhouse.io", "boards.eu.greenhouse.io", "job-boards.greenhouse.io",
  "job-boards.eu.greenhouse.io", "boards-api.greenhouse.io", "boards.greenhouse.io.",
  "www.boards.greenhouse.io", "www.job-boards.greenhouse.io",
  "greenhouse.io", "app.greenhouse.io", "boards.greenhouse.io.example.com", "careers.example.com",
];
const GREENHOUSE_TAILS = [
  "/embed/job_app?token=4012345", "/embed/job_app/?token=4012345", "/embed/job_app//?token=4012345",
  "/embed/job_app/x?token=4012345", "/EMBED/job_app?token=4012345", "/acme/apply?token=4012345",
  "/embed/job_app?token=4012345&token=999", "/embed/job_app?token=999&token=4012345",
  "/embed/job_app?token=4012345&gh_jid=4012345", "/embed/job_app?token=4012345&gh_jid=777",
  "/embed/job_app?token=4012345&gh_jid=abc", "/embed/job_app?for=acme&token=4012345",
  "/embed/job_app?token=777&gh_jid=4012345", "/acme/jobs/777?gh_jid=4012345", "/acme/jobs/4012345",
  "/careers?gh_jid=4012345",
];

// `gh_jid` is one of the plain posting-id keys the inbox always shows, so the
// parity is: the `token` rule matches the core both ways, and every URL the
// core keys as a Greenhouse posting shows that id.
test("a Greenhouse embed token shows exactly when the core reads it, and every Greenhouse posting the core keys shows its id", { skip }, () => {
  let keyed = 0;
  for (const host of GREENHOUSE_HOSTS) {
    for (const tail of GREENHOUSE_TAILS) {
      const url = `https://${host}${tail}`;
      const name = urlName(url);
      const key = core.canonicalJobKey(url);
      // The core reads the token itself only when the key stays that token
      // with `gh_jid` taken out, and nothing else overrides it.
      const bare = new URL(url);
      const token = bare.searchParams.get("token");
      bare.searchParams.delete("gh_jid");
      const tokenRead = key === `greenhouse:${token}` && core.canonicalJobKey(bare.href) === key;
      const shownTokens = [...name.matchAll(/[?&]token=([^&#]*)/g)].map((m) => m[1]);
      assert.deepEqual(shownTokens, tokenRead ? [token] : [], url);
      if (key === "greenhouse:4012345") {
        keyed += 1;
        assert.match(name, /(^|[/?&])(token=|gh_jid=|jobs\/)4012345(&|$)/, url);
      }
    }
  }
  assert.ok(keyed > 0, "no URL in the grid was keyed as a Greenhouse posting");
});

const MICROSOFT_HOSTS = [
  "apply.careers.microsoft.com", "apply.careers.microsoft.com.", "www.apply.careers.microsoft.com",
  "careers.microsoft.com", "jobs.careers.microsoft.com", "careers.example.com",
];
const MICROSOFT_TAILS = [
  "/careers?pid=1970393556642428", "/careers/?pid=1970393556642428", "/CAREERS?pid=1970393556642428",
  "/careers?pid=1970393556642428&domain=microsoft.com&hl=en", "/careers?hl=en&pid=1970393556642428",
  "/careers?pid=1970393556642428&pid=5", "/careers/search?pid=1970393556642428",
  "/careers/job/5?pid=1970393556642428", "/careers//?pid=1970393556642428", "/jobs?pid=1970393556642428",
  "/careers?pid=1970393556642428&domain=microsoft.com",
];

test("a numeric `pid` shows in the inbox name exactly when the core reads it as Microsoft's posting id", { skip }, () => {
  for (const host of MICROSOFT_HOSTS) {
    for (const tail of MICROSOFT_TAILS) {
      const url = `https://${host}${tail}`;
      const shown = urlName(url).includes("pid=1970393556642428");
      const read = core.canonicalJobKey(url) === "https://apply.careers.microsoft.com/careers?domain=microsoft.com&pid=1970393556642428";
      assert.equal(shown, read, url);
    }
  }
});
