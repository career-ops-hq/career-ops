import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getInbox, POST: postInbox } = await import("../../src/app/api/inbox/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-inbox-test-"));
  mkdirSync(path.join(root, "data"), { recursive: true });
  const inboxPath = path.join(root, "data", "agent-inbox.md");
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevInbox = process.env.CAREER_OPS_INBOX;
  const prevCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_INBOX = inboxPath;
  process.env.CAREER_OPS_CODE_ROOT = REPO_ROOT;
  try {
    await fn({ root, inboxPath });
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevInbox === undefined) delete process.env.CAREER_OPS_INBOX;
    else process.env.CAREER_OPS_INBOX = prevInbox;
    if (prevCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = prevCodeRoot;
    rmSync(root, { recursive: true, force: true });
  }
}

function postJson(payload) {
  return postInbox(
    new Request("http://fixture.invalid/api/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

test("inbox GET returns empty list when file is missing", async () => {
  await withTempRoot(async () => {
    const res = await getInbox();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.exists, false);
    assert.deepEqual(data.items, []);
    assert.equal(data.pendingCount, 0);
    assert.equal(data.resolvedCount, 0);
  });
});

test("inbox GET preserves literal result delimiter in pending items and parses it on done items", async () => {
  await withTempRoot(async ({ inboxPath }) => {
    writeFileSync(
      inboxPath,
      [
        "# Agent Inbox",
        "",
        "- [ ] 2026-12-01 09:00 — verify → result: literal text",
        "- [x] 2026-12-01 09:05 — evaluate Acme → result: scored 4.4",
        "",
      ].join("\n"),
      "utf8",
    );

    const res = await getInbox();
    const data = await res.json();
    assert.equal(data.exists, true);
    assert.equal(data.items.length, 2);
    assert.equal(data.items[0].done, false);
    assert.equal(data.items[0].request, "verify → result: literal text");
    assert.equal(data.items[0].result, undefined);
    assert.equal(data.items[1].done, true);
    assert.equal(data.items[1].request, "evaluate Acme");
    assert.equal(data.items[1].result, "scored 4.4");
  });
});

test("inbox POST add queues a sanitized single-line task via CLI", async () => {
  await withTempRoot(async ({ inboxPath }) => {
    const res = await postJson({ action: "add", request: "evaluate\nhttps://example.com/jobs/123\tnow" });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0].done, false);
    assert.equal(data.items[0].request, "evaluate https://example.com/jobs/123 now");

    const fileContent = readFileSync(inboxPath, "utf8");
    assert.match(fileContent, /- \[ \] \d{4}-\d{2}-\d{2} \d{2}:\d{2} — evaluate https:\/\/example\.com\/jobs\/123 now/);
  });
});

test("inbox POST resolve and toggle reopen item via CLI", async () => {
  await withTempRoot(async () => {
    await postJson({ action: "add", request: "draft follow-up for Acme" });

    const resolveRes = await postJson({
      action: "resolve",
      id: 1,
      result: "Email\ndrafted",
      expect: "Acme",
    });
    assert.equal(resolveRes.status, 200);
    const resolved = await resolveRes.json();
    assert.equal(resolved.ok, true);
    assert.equal(resolved.items[0].done, true);
    assert.equal(resolved.items[0].result, "Email drafted");

    const reopenRes = await postJson({
      action: "toggle",
      id: 1,
      done: false,
      expect: "Acme",
    });
    assert.equal(reopenRes.status, 200);
    const reopened = await reopenRes.json();
    assert.equal(reopened.ok, true);
    assert.equal(reopened.items[0].done, false);
    assert.equal(reopened.items[0].result, undefined);
  });
});

test("inbox POST keeps a request that contains '→ result:' whole through resolve, reopen and delete", async () => {
  await withTempRoot(async () => {
    // Not the spelling the command writes: page and command have to agree on every one.
    const request = "investigate →Result: missing data";
    const post = async (payload) => {
      const res = await postJson(payload);
      const data = await res.json();
      assert.equal(res.status, 200, data.error);
      return data.items;
    };
    const [added] = await post({ action: "add", request });
    // Each step sends back what the step before returned, as the page does.
    const guard = (item) => ({ id: 1, expectExact: item.request, expectTimestamp: item.timestamp });

    const [resolved] = await post({ action: "resolve", ...guard(added), result: "fixed" });
    assert.deepEqual([resolved.request, resolved.result], [request, "fixed"]);

    const [reopened] = await post({ action: "toggle", done: false, ...guard(resolved) });
    assert.deepEqual([reopened.request, reopened.result], [request, undefined]);

    const [again] = await post({ action: "resolve", ...guard(reopened) });
    assert.deepEqual([again.request, again.result], [request, "done"]);

    assert.deepEqual(await post({ action: "delete", ...guard(again) }), []);
  });
});

test("inbox POST delete and clear-resolved delegate cleanly via CLI", async () => {
  await withTempRoot(async () => {
    await postJson({ action: "add", request: "task 1" });
    await postJson({ action: "add", request: "task 2" });
    await postJson({ action: "add", request: "task 3" });

    const delRes = await postJson({ action: "delete", id: 1, expect: "task 1" });
    assert.equal(delRes.status, 200);
    const afterDel = await delRes.json();
    assert.equal(afterDel.items.length, 2);
    assert.equal(afterDel.items[0].request, "task 2");

    await postJson({ action: "resolve", id: 1, result: "done" });
    const clearRes = await postJson({ action: "clear-resolved" });
    assert.equal(clearRes.status, 200);
    const afterClear = await clearRes.json();
    assert.equal(afterClear.items.length, 1);
    assert.equal(afterClear.items[0].request, "task 3");
  });
});

test("inbox POST rejects invalid JSON, missing items, and expect mismatches", async () => {
  await withTempRoot(async () => {
    for (const raw of ["null", "[]", "not-json"]) {
      const bad = await postJson(raw);
      assert.equal(bad.status, 400);
    }

    await postJson({ action: "add", request: "evaluate Acme" });

    const missing = await postJson({ action: "delete", id: 99 });
    assert.equal(missing.status, 404);

    const mismatch = await postJson({ action: "resolve", id: 1, expect: "OtherCo" });
    assert.equal(mismatch.status, 409);

    const exactToggleMismatch = await postJson({ action: "toggle", id: 1, done: true, expectExact: "evaluate" });
    assert.equal(exactToggleMismatch.status, 409);

    const exactResolveMismatch = await postJson({ action: "resolve", id: 1, expectExact: "evaluate" });
    assert.equal(exactResolveMismatch.status, 409);

    const substringDelete = await postJson({ action: "delete", id: 1, expect: "evaluate" });
    assert.equal(substringDelete.status, 409);

    const caseMismatchDelete = await postJson({ action: "delete", id: 1, expect: "evaluate acme" });
    assert.equal(caseMismatchDelete.status, 409);

    const exactDelete = await postJson({ action: "delete", id: 1, expect: "evaluate Acme" });
    assert.equal(exactDelete.status, 200);
    assert.equal((await exactDelete.json()).items.length, 0);
  });
});

test("inbox POST exact guards preserve internal tabs on hand-edited items", async () => {
  await withTempRoot(async ({ inboxPath }) => {
    writeFileSync(inboxPath, "# Agent Inbox\n\n- [ ] 2026-12-05 06:00 — compare\tAcme\n");

    const spaceMismatch = await postJson({
      action: "resolve",
      id: 1,
      expectExact: "compare Acme",
      result: "done",
    });
    assert.equal(spaceMismatch.status, 409);

    const resolveOk = await postJson({
      action: "resolve",
      id: 1,
      expectExact: "compare\tAcme",
      result: "done",
    });
    assert.equal(resolveOk.status, 200);
    assert.equal((await resolveOk.json()).items[0].done, true);

    const reopenSubOk = await postJson({
      action: "toggle",
      id: 1,
      done: false,
      expect: "compare\tAcme",
    });
    assert.equal(reopenSubOk.status, 200);
    assert.equal((await reopenSubOk.json()).items[0].done, false);

    const resolveSubOk = await postJson({
      action: "resolve",
      id: 1,
      expect: "compare\tAcme",
      result: "done",
    });
    assert.equal(resolveSubOk.status, 200);

    const reopenOk = await postJson({
      action: "toggle",
      id: 1,
      done: false,
      expectExact: "compare\tAcme",
    });
    assert.equal(reopenOk.status, 200);
    assert.equal((await reopenOk.json()).items[0].done, false);

    const deleteOk = await postJson({
      action: "delete",
      id: 1,
      expectExact: "compare\tAcme",
    });
    assert.equal(deleteOk.status, 200);
    assert.equal((await deleteOk.json()).items.length, 0);
  });
});

test("inbox POST rejects stale delete or toggle when identical request text shifts from another timestamp", async () => {
  await withTempRoot(async ({ inboxPath }) => {
    writeFileSync(
      inboxPath,
      [
        "# Agent Inbox",
        "",
        "- [ ] 2026-12-05 06:00 — evaluate Acme",
        "- [ ] 2026-12-05 06:05 — evaluate Acme",
      ].join("\n") + "\n",
    );

    const delFirst = await postJson({
      action: "delete",
      id: 1,
      expectExact: "evaluate Acme",
      expectTimestamp: "2026-12-05 06:00",
    });
    assert.equal(delFirst.status, 200);
    assert.equal((await delFirst.json()).items.length, 1);

    const staleTabB = await postJson({
      action: "delete",
      id: 1,
      expectExact: "evaluate Acme",
      expectTimestamp: "2026-12-05 06:00",
    });
    assert.equal(staleTabB.status, 409);

    const staleToggle = await postJson({
      action: "toggle",
      id: 1,
      done: true,
      expectExact: "evaluate Acme",
      expectTimestamp: "2026-12-05 06:00",
    });
    assert.equal(staleToggle.status, 409);

    const validToggle = await postJson({
      action: "toggle",
      id: 1,
      done: true,
      expectExact: "evaluate Acme",
      expectTimestamp: "2026-12-05 06:05",
    });
    assert.equal(validToggle.status, 200);
    assert.equal((await validToggle.json()).items[0].done, true);
  });
});

test("inbox POST refuses to delete an open copy in place of the finished item the page showed", async () => {
  for (const request of ["evaluate Acme", "investigate → result: missing data"]) {
    await withTempRoot(async ({ inboxPath }) => {
      const open = `- [ ] 2026-12-05 06:00 — ${request}`;
      writeFileSync(inboxPath, `# Agent Inbox\n\n- [x] 2026-12-05 06:00 — ${request} → result: done\n${open}\n`);
      const [shown] = (await (await getInbox()).json()).items;
      const payload = {
        action: "delete",
        id: shown.id,
        done: shown.done,
        expectExact: shown.request,
        expectTimestamp: shown.timestamp,
      };
      assert.equal((await postJson(payload)).status, 200);
      // The open copy is item 1 now, with the same request and minute.
      assert.equal((await postJson(payload)).status, 409);
      assert.equal(readFileSync(inboxPath, "utf8"), `# Agent Inbox\n\n${open}\n`);
      assert.equal((await postJson({ ...payload, done: false })).status, 200);
    });
  }
});

test("inbox POST preserves flag-shaped exact-request, expect, and result operands", async () => {
  await withTempRoot(async ({ inboxPath }) => {
    writeFileSync(inboxPath, "# Agent Inbox\n\n- [ ] 2026-12-05 06:00 — --help\n");

    const resolveOk = await postJson({
      action: "resolve",
      id: 1,
      expectExact: "--help",
      expectTimestamp: "2026-12-05 06:00",
      result: "--dry-run",
    });
    assert.equal(resolveOk.status, 200);
    const resolvedItems = (await resolveOk.json()).items;
    assert.equal(resolvedItems[0].done, true);
    assert.equal(resolvedItems[0].result, "--dry-run");

    const reopenOk = await postJson({
      action: "toggle",
      id: 1,
      done: false,
      expectExact: "--help",
      expectTimestamp: "2026-12-05 06:00",
    });
    assert.equal(reopenOk.status, 200);
    assert.equal((await reopenOk.json()).items[0].done, false);

    const resolveSubOk = await postJson({
      action: "resolve",
      id: 1,
      expect: "--help",
      expectTimestamp: "2026-12-05 06:00",
    });
    assert.equal(resolveSubOk.status, 200);
    assert.equal((await resolveSubOk.json()).items[0].done, true);

    const deleteOk = await postJson({
      action: "delete",
      id: 1,
      expectExact: "--help",
      expectTimestamp: "2026-12-05 06:00",
    });
    assert.equal(deleteOk.status, 200);
    assert.equal((await deleteOk.json()).items.length, 0);
  });
});
