// The Preparation page saves the whole progress object, so a tab that loaded it
// earlier used to erase what another tab had saved since. The route now refuses
// a save made from an older version, and the page puts its own change on top of
// the newer one. The pages here talk to the real route over a temp data root.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../helpers/web-ts-alias-loader.mjs";
import { createPrepProgress, editTasks } from "../../src/lib/prep-progress.mjs";

const { GET, PUT } = await import("../../src/app/api/prep-progress/route.ts");

function useRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "co-prep-tabs-"));
  const previous = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    if (previous === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const file = path.join(root, "data", "prep-progress.json");
  return { file, saved: () => JSON.parse(fs.readFileSync(file, "utf8")) };
}

const route = (url, init) => (init?.method === "PUT" ? PUT(new Request(`http://fixture.invalid${url}`, init)) : GET());
const put = (body) => route("/api/prep-progress", { method: "PUT", body: JSON.stringify(body) });

/** One open page: `page.view` is what it displays. */
async function openPage(fetcher = route) {
  const page = createPrepProgress({ fetcher, onChange: (view) => { page.view = view; }, onSave: (error) => { page.error = error; } });
  await page.load();
  return page;
}
const tick = (key, to = true) => (p) => ({ ...p, ticks: { ...p.ticks, [key]: to } });
const addTask = (company, task) => editTasks(company, (list) => [...list.filter((x) => x.id !== task.id), task]);
const task = (id) => ({ id, text: `Fictional task ${id}`, done: false });

test("ticks made in two open tabs both survive, and the later tab shows both", async (t) => {
  const { saved } = useRoot(t);
  const a = await openPage();
  const b = await openPage();
  assert.equal(await a.mutate(tick("item 1")), true);
  assert.equal(await b.mutate(tick("item 5")), true);
  assert.deepEqual(saved().ticks, { "item 1": true, "item 5": true });
  assert.deepEqual(b.view.ticks, { "item 1": true, "item 5": true });
  // And the first tab, now the older one, does the same in turn.
  assert.equal(await a.mutate(tick("item 1", false)), true);
  assert.deepEqual(saved().ticks, { "item 1": false, "item 5": true });
});

test("tasks added for one company in two tabs both survive; a removed one stays removed", async (t) => {
  const { saved } = useRoot(t);
  const a = await openPage();
  const b = await openPage();
  await a.mutate(addTask("acme", task("1")));
  await b.mutate(addTask("acme", task("2")));
  assert.deepEqual(saved().tasks.acme.map((x) => x.id), ["1", "2"]);
  await a.mutate(editTasks("acme", (list) => list.filter((x) => x.id !== "1")));
  await b.mutate(tick("item 1"));
  assert.deepEqual(saved().tasks.acme.map((x) => x.id), ["2"]);
});

test("a run of quick changes in one tab is saved in order, without a conflict", async (t) => {
  const { saved } = useRoot(t);
  const statuses = [];
  const page = await openPage(async (url, init) => {
    const res = await route(url, init);
    if (init?.method === "PUT") statuses.push(res.status);
    return res;
  });
  const all = await Promise.all([page.mutate(tick("a")), page.mutate(tick("b")), page.mutate(tick("a", false))]);
  assert.deepEqual(all, [true, true, true]);
  assert.deepEqual(saved().ticks, { a: false, b: true });
  assert.ok(statuses.every((s) => s === 200), statuses.join());
});

test("a failed save reports false, stays on screen and goes out with the next one", async (t) => {
  const { saved } = useRoot(t);
  let down = false;
  const page = await openPage((url, init) => (down ? Promise.reject(new Error("offline")) : route(url, init)));
  down = true;
  assert.equal(await page.mutate(tick("a")), false);
  assert.deepEqual(page.view.ticks, { a: true });
  assert.equal(page.error, "Could not save your progress.");
  down = false;
  assert.equal(await page.mutate(tick("b")), true);
  assert.deepEqual(saved().ticks, { a: true, b: true });
  assert.equal(page.error, "");
});

test("a change taken back after a failed save is not sent later", async (t) => {
  const { saved } = useRoot(t);
  let down = false;
  const page = await openPage((url, init) => (down ? Promise.reject(new Error("offline")) : route(url, init)));
  down = true;
  const add = addTask("acme", task("1"));
  assert.equal(await page.mutate(add), false);
  page.drop(add);
  assert.deepEqual(page.view.tasks, {});
  down = false;
  await page.mutate(tick("a"));
  assert.deepEqual(saved(), { ticks: { a: true }, tasks: {} });
});

test("a save whose reply was lost is not repeated as a second task", async (t) => {
  const { saved } = useRoot(t);
  let lose = false;
  const page = await openPage(async (url, init) => {
    const res = await route(url, init);
    if (lose && init?.method === "PUT") throw new Error("reply lost");
    return res;
  });
  lose = true;
  const add = addTask("acme", task("1"));
  assert.equal(await page.mutate(add), false);
  page.drop(add);
  lose = false;
  assert.equal(await page.mutate(add), true);
  assert.deepEqual(saved().tasks.acme.map((x) => x.id), ["1"]);
});

test("a change taken back too late, after the next save carried it, shows as saved", async (t) => {
  const { saved } = useRoot(t);
  let failures = 0;
  const page = await openPage((url, init) => (init?.method === "PUT" && failures-- > 0 ? Promise.reject(new Error("offline")) : route(url, init)));
  failures = 1;
  const add = addTask("acme", task("1"));
  // Like the form, which takes the task back a few steps after the save failed.
  const adding = page.mutate(add).then(async (ok) => {
    for (let i = 0; i < 10; i++) await null;
    page.drop(add);
    return ok;
  });
  const ticking = page.mutate(tick("a"));
  assert.deepEqual([await adding, await ticking], [false, true]);
  assert.deepEqual(saved().tasks.acme.map((x) => x.id), ["1"], "the tick's save carried the task");
  assert.deepEqual(page.view, saved(), "the page shows what is on disk");
});

test("a second load that answers late doesn't undo a save", async (t) => {
  const { saved } = useRoot(t);
  let release;
  let loads = 0;
  const page = createPrepProgress({
    fetcher: async (url, init) => {
      const res = await route(url, init);
      if (!init && ++loads === 2) await new Promise((r) => { release = r; });
      return res;
    },
    onChange: (view) => { page.view = view; },
  });
  const first = page.load();
  const second = page.load();
  await first;
  await page.mutate(tick("a"));
  release();
  await second;
  assert.deepEqual(page.view, saved());
});

test("a task over the limit is refused, so the page doesn't show it as saved", async (t) => {
  const { file, saved } = useRoot(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ticks: {}, tasks: { acme: Array.from({ length: 199 }, (_, i) => task(`t${i}`)) } }));
  const a = await openPage();
  const b = await openPage();
  assert.equal(await a.mutate(addTask("acme", task("from a"))), true);
  const add = addTask("acme", task("from b"));
  assert.equal(await b.mutate(add), false);
  assert.match(b.error, /at most 200 tasks/);
  b.drop(add); // as the form does, which keeps the draft
  assert.deepEqual(b.view, saved());
  assert.equal(saved().tasks.acme.at(-1).id, "from a");
});

test("a tick sent along with a refused task is saved once the task is taken back", async (t) => {
  const { file, saved } = useRoot(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ticks: {}, tasks: { acme: Array.from({ length: 200 }, (_, i) => task(`t${i}`)) } }));
  const page = await openPage();
  const add = addTask("acme", task("one too many"));
  const first = page.mutate(tick("a"));
  const second = page.mutate(tick("b"));
  assert.equal(await page.mutate(add), false);
  assert.deepEqual(await Promise.all([first, second]), [false, false], "all three went out together");
  page.drop(add);
  for (let i = 0; i < 100 && !saved().ticks.b; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(saved().ticks, { a: true, b: true });
  assert.deepEqual(page.view, saved());
  assert.match(page.error, /at most 200 tasks/, "the reason for the refused task stays on screen");
});

test("a full list from before another tab removed a task doesn't block a new one", async (t) => {
  const { file, saved } = useRoot(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ticks: {}, tasks: { acme: Array.from({ length: 200 }, (_, i) => task(`t${i}`)) } }));
  const a = await openPage();
  const b = await openPage();
  await a.mutate(editTasks("acme", (list) => list.filter((x) => x.id !== "t0")));
  assert.equal(await b.mutate(addTask("acme", task("new"))), true);
  assert.equal(saved().tasks.acme.length, 200);
  assert.equal(saved().tasks.acme.at(-1).id, "new");
});

test("tasks for one company too many are refused, not dropped", async (t) => {
  const { file, saved } = useRoot(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ticks: {}, tasks: Object.fromEntries(Array.from({ length: 499 }, (_, i) => [`co-${i}`, [task("0")]])) }));
  const a = await openPage();
  const b = await openPage();
  assert.equal(await a.mutate(addTask("from-a", task("1"))), true);
  assert.equal(await b.mutate(addTask("from-b", task("2"))), false);
  assert.match(b.error, /at most 500 companies/);
  assert.equal(saved().tasks["from-a"].length, 1);
});

test("companies whose tasks were all removed leave room for a new one", async (t) => {
  const { file, saved } = useRoot(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ticks: {}, tasks: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`co-${i}`, i ? [task("0")] : []])) }));
  const page = await openPage();
  assert.equal(await page.mutate(editTasks("co-1", (list) => list.filter((x) => x.id !== "0"))), true);
  assert.equal(await page.mutate(addTask("new-a", task("1"))), true);
  assert.equal(await page.mutate(addTask("new-b", task("2"))), true);
  assert.deepEqual([saved().tasks["new-a"].length, saved().tasks["new-b"].length], [1, 1]);
});

test("when a save's reply can't be read, the page still shows only what was kept", async (t) => {
  const { file, saved } = useRoot(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ticks: Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`item ${i}`, true])), tasks: {} }));
  const page = await openPage(async (url, init) => {
    const res = await route(url, init);
    return init ? new Response("{", { status: res.status }) : res;
  });
  assert.equal(await page.mutate(tick("one too many")), true);
  assert.deepEqual(page.view, saved());
});

test("a save shows what the server kept, not what was sent", async (t) => {
  const { file, saved } = useRoot(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ticks: Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`item ${i}`, true])), tasks: {} }));
  const page = await openPage();
  await page.mutate(tick("one too many"));
  assert.deepEqual(page.view, saved());
});

test("after a reply that can't be read, the next save keeps what another tab saved", async (t) => {
  const { saved } = useRoot(t);
  let cut = false;
  const a = await openPage(async (url, init) => {
    const res = await route(url, init);
    return cut ? new Response("{", { status: res.status }) : res;
  });
  const b = await openPage();
  cut = true;
  assert.equal(await a.mutate(tick("a1")), true);
  cut = false;
  await b.mutate(tick("b1"));
  await a.mutate(tick("a2"));
  assert.deepEqual(saved().ticks, { a1: true, b1: true, a2: true });
});

test("a cut-off load is an error, not an empty checklist", async (t) => {
  const { file, saved } = useRoot(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ticks: { kept: true }, tasks: {} }));
  const page = createPrepProgress({ fetcher: (url, init) => (init ? route(url, init) : new Response("{", { status: 200 })), onChange() {} });
  await assert.rejects(page.load(), /Could not read/);
  assert.equal(await page.mutate(tick("new")), false);
  assert.deepEqual(saved().ticks, { kept: true });
});

test("a change an earlier save carried counts as saved when a newer one then fails", async (t) => {
  const { saved } = useRoot(t);
  const waiting = [];
  let puts = 0;
  const page = await openPage(async (url, init) => {
    if (init?.method === "PUT") {
      if (++puts > 2) throw new Error("offline");
      await new Promise((go) => waiting.push(go));
    }
    return route(url, init);
  });
  const reached = async (n) => { while (waiting.length < n) await new Promise((r) => setImmediate(r)); };
  const a = page.mutate(tick("a"));
  await reached(1);
  const b = page.mutate(tick("b"));
  const c = page.mutate(addTask("acme", task("c")));
  waiting[0]();
  await reached(2); // this save carries b and c
  const d = page.mutate(tick("d"));
  waiting[1]();
  assert.deepEqual(await Promise.all([a, b, c, d]), [true, true, true, false]);
  assert.deepEqual(saved().tasks.acme.map((x) => x.id), ["c"]);
  assert.equal(page.error, "Could not save your progress.", "the newer change still reports its own failure");
});

test("nothing is saved before the progress has loaded", async (t) => {
  const { file } = useRoot(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ broken");
  const page = createPrepProgress({ fetcher: route, onChange() {} });
  await assert.rejects(page.load(), /could not be read/);
  assert.equal(await page.mutate(tick("a")), false);
  assert.equal(fs.readFileSync(file, "utf8"), "{ broken");
});

test("the route refuses an older revision with the current state, and writes nothing", async (t) => {
  const { saved } = useRoot(t);
  const first = await (await GET()).json();
  assert.equal((await put({ ticks: { a: true }, tasks: {}, revision: first.revision })).status, 200);
  const res = await put({ ticks: { b: true }, tasks: {}, revision: first.revision });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.deepEqual(body.ticks, { a: true });
  assert.equal(body.revision, (await (await GET()).json()).revision);
  assert.deepEqual(saved(), { ticks: { a: true }, tasks: {} }, "the revision itself is never stored");
});

test("a save without a revision still works, and an unusable one is refused", async (t) => {
  const { saved } = useRoot(t);
  assert.equal((await put({ ticks: { a: true }, tasks: {} })).status, 200);
  for (const revision of [null, 7, "", {}]) {
    assert.equal((await put({ ticks: {}, tasks: {}, revision })).status, 409, JSON.stringify(revision));
  }
  assert.deepEqual(saved().ticks, { a: true });
});

test("a file damaged after the page loaded is reported, not overwritten", async (t) => {
  const { file } = useRoot(t);
  const { revision } = await (await GET()).json();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ broken");
  const page = createPrepProgress({ fetcher: async (url, init) => (init ? route(url, init) : Response.json({ ticks: {}, tasks: {}, revision })), onChange() {}, onSave: (error) => { page.error = error; } });
  await page.load();
  assert.equal(await page.mutate(tick("a")), false);
  assert.match(page.error, /Fix or delete it/, "the page can say what to do");
  const res = await put({ ticks: { a: true }, tasks: {}, revision });
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /Fix or delete it/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ broken");
});
