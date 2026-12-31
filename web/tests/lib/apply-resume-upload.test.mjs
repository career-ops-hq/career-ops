import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { toolRequired } from "../../../tests/required-tools.mjs";

// Node strips types, but the session's imports use Next aliases and omit .ts.
const src = join(dirname(fileURLToPath(import.meta.url)), "../../src");
register(`data:text/javascript,${encodeURIComponent(`
  import { existsSync } from 'node:fs';
  import { pathToFileURL, fileURLToPath } from 'node:url';
  import path from 'node:path';
  export async function resolve(specifier, context, nextResolve) {
    const base = specifier.startsWith('@/')
      ? path.join(${JSON.stringify(src)}, specifier.slice(2))
      : specifier.startsWith('.') ? fileURLToPath(new URL(specifier, context.parentURL)) : null;
    if (base) {
      for (const ext of ['', '.ts', '.mjs', '.js']) {
        if (existsSync(base + ext)) return { url: pathToFileURL(base + ext).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  }
`)}`, pathToFileURL(src + "/"));

const { fillSession } = await import("../../src/lib/apply/session.ts");
const resume = { id: "resume", type: "file", label: "Resume", required: true };
const cover = { id: "cover", type: "file", label: "Cover letter", required: false };

/** What the stand-in form holds: every box the page reader tagged, and no password box. */
const onForm = (selector) => (selector.startsWith("[data-co-field=") ? 1 : 0);

async function withSession(frame, page, fn) {
  const id = `fixture-${crypto.randomUUID()}`;
  globalThis.__coApplySessions.set(id, { id, frame, page });
  try {
    return await fn(id);
  } finally {
    globalThis.__coApplySessions.delete(id);
  }
}

for (const exactFails of [false, true]) {
  test(`CV upload ${exactFails ? "failure never targets another file field" : "uses the tagged resume input"}`, async () => {
    const uploads = [];
    const frame = {
      url: () => "about:blank",
      locator: (selector) => ({
        count: async () => onForm(selector),
        first: () => ({ setInputFiles: async (file) => {
          if (exactFails && selector === '[data-co-field="resume"]') throw new Error("tagged input replaced");
          uploads.push({ selector, file });
        } }),
      }),
      evaluate: async () => ({ mismatches: [], requiredEmpty: [], valErrors: [] }),
    };
    const page = { on() {}, off() {}, screenshot: async () => Buffer.from("fixture"), frames: () => [frame] };
    const result = await withSession(frame, page, (id) => fillSession(id, {}, [cover, resume], "/fixture/cv.pdf"));
    assert.deepEqual(uploads, exactFails ? [] : [{ selector: '[data-co-field="resume"]', file: "/fixture/cv.pdf" }]);
    assert.equal(result.steps.length, 1);
    assert.equal(result.steps[0].fieldId, "resume");
    assert.equal(result.steps[0].ok, !exactFails);
  });
}

test("a resume box that is gone is reported at once, without trying the upload", async () => {
  let tried = 0;
  const frame = {
    url: () => "about:blank",
    // Playwright waits for a missing box until its timeout: 8 s in the app.
    locator: () => ({ count: async () => 0, first: () => ({ setInputFiles: async () => { tried++; throw new Error("Timeout 8000ms exceeded."); } }) }),
    evaluate: async () => ({ mismatches: [], requiredEmpty: [], valErrors: [] }),
  };
  const page = { on() {}, off() {}, screenshot: async () => Buffer.from("fixture"), frames: () => [frame] };
  const { steps } = await withSession(frame, page, (id) => fillSession(id, {}, [resume], "/fixture/cv.pdf"));
  assert.equal(tried, 0);
  assert.deepEqual(steps.map((step) => [step.fieldId, step.ok]), [["resume", false]]);
});

// #6399: the employer sees the uploaded file's name, so the CV goes up as
// First-Last-Role-CV.pdf while the file on disk keeps the name the manifest
// and matchers depend on.
test("CV upload carries the display name and leaves the file on disk as it was", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "apply-upload-name-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const onDisk = join(root, "cv-jane-doe-002-acme-2026-11-01.pdf");
  const bytes = "%PDF-1.4\nfictional fixture\n";
  writeFileSync(onDisk, bytes);
  const uploads = [];
  const frame = {
    url: () => "about:blank",
    locator: (selector) => ({
      count: async () => onForm(selector),
      first: () => ({ setInputFiles: async (file) => { uploads.push({ selector, file }); } }),
    }),
    evaluate: async () => ({ mismatches: [], requiredEmpty: [], valErrors: [] }),
  };
  const page = { on() {}, off() {}, screenshot: async () => Buffer.from("fixture"), frames: () => [frame] };
  const result = await withSession(frame, page, (id) => fillSession(id, {}, [resume], onDisk, "Jane-Doe-Data-Engineer-CV.pdf"));
  assert.equal(result.steps[0].ok, true);
  assert.equal(uploads.length, 1);
  const { file } = uploads[0];
  assert.equal(file.name, "Jane-Doe-Data-Engineer-CV.pdf");
  assert.equal(file.mimeType, "application/pdf");
  assert.equal(file.buffer.toString(), bytes);
  assert.deepEqual(readdirSync(root), ["cv-jane-doe-002-acme-2026-11-01.pdf"]);
  assert.equal(readFileSync(onDisk, "utf8"), bytes);
});

test("CV upload without a display name still sends the path", async () => {
  const uploads = [];
  const frame = {
    url: () => "about:blank",
    locator: (selector) => ({
      count: async () => onForm(selector),
      first: () => ({ setInputFiles: async (file) => { uploads.push(file); } }),
    }),
    evaluate: async () => ({ mismatches: [], requiredEmpty: [], valErrors: [] }),
  };
  const page = { on() {}, off() {}, screenshot: async () => Buffer.from("fixture"), frames: () => [frame] };
  await withSession(frame, page, (id) => fillSession(id, {}, [resume], "/fixture/cv.pdf"));
  assert.deepEqual(uploads, ["/fixture/cv.pdf"]);
});

/** A form whose resume input holds what was last set on it, unless it is `stuck`. */
function liveResume({ stuck = false, replaced = false, swappedFor = null } = {}) {
  const live = { files: [], unreadable: false };
  const asFile = (file) => ({ name: typeof file === "string" ? file.split(/[/\\]/).pop() : file.name, size: 25, lastModified: 1 });
  const input = {
    setInputFiles: async (file) => {
      const next = Array.isArray(file) ? file.map(asFile) : [asFile(file)];
      if (!next.length && stuck) throw new Error("input is locked");
      const { failure } = live;
      live.failure = undefined;
      if (failure) {
        live.land = () => { live.files = next; };
        throw failure;
      }
      live.files = next.length && swappedFor ? [swappedFor] : next;
    },
    evaluate: async (read, arg) => {
      if (replaced || live.unreadable) throw new Error("input was replaced");
      return read({
        get files() { return live.files; },
        set value(_empty) { if (!stuck) live.files = []; },
        dispatchEvent: () => true,
      }, arg);
    },
  };
  const frame = {
    url: () => "about:blank",
    isDetached: () => false,
    locator: (selector) => ({ count: async () => (selector?.includes("data-co-field") ? 1 : 0), first: () => input }),
    evaluate: async () => ({ mismatches: [], requiredEmpty: [], valErrors: [], unverified: [] }),
  };
  return { live, frame, page: { on() {}, off() {}, screenshot: async () => Buffer.from("fixture"), frames: () => [frame] } };
}
const codes = (result) => result.issues.map((issue) => issue.code);
const namesOn = (live) => live.files.map((file) => file.name);

// A retry can refuse to choose a CV after an earlier try attached one. The app
// then says none is attached, so the earlier file must not stay on the form.
test("a retry with no CV takes the earlier one off the form and says so once", async () => {
  const { live, frame, page } = liveResume();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [cover, resume], "/fixture/cv.pdf");
    assert.deepEqual(namesOn(live), ["cv.pdf"]);
    assert.deepEqual(codes(await fillSession(id, {}, [cover, resume])), ["cv-removed"]);
    assert.deepEqual(live.files, []);
    assert.deepEqual(codes(await fillSession(id, {}, [cover, resume])), []);
  });
});

test("a file the user put on the form is left alone, even under the same name", async () => {
  for (const chosen of [
    { name: "my-own-choice.pdf", size: 25, lastModified: 1 },
    { name: "cv.pdf", size: 40, lastModified: 1 },
    { name: "cv.pdf", size: 25, lastModified: 2 },
  ]) {
    const { live, frame, page } = liveResume();
    await withSession(frame, page, async (id) => {
      assert.deepEqual(codes(await fillSession(id, {}, [resume])), []);
      await fillSession(id, {}, [resume], "/fixture/cv.pdf");
      live.files = [chosen];
      assert.deepEqual(codes(await fillSession(id, {}, [resume])), []);
      assert.deepEqual(live.files, [chosen]);
    });
  }
});

test("an upload that could not be read back is still reported when the field reads again", async () => {
  const { live, frame, page } = liveResume();
  await withSession(frame, page, async (id) => {
    live.unreadable = true;
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    live.unreadable = false;
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
    assert.deepEqual(namesOn(live), ["cv.pdf"]);
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
  });
});

test("a later upload does not settle one that could not be read back", async () => {
  const { live, frame, page } = liveResume();
  await withSession(frame, page, async (id) => {
    live.unreadable = true;
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    live.unreadable = false;
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
    assert.deepEqual(namesOn(live), []);
  });
});

test("a file read back under another name is not taken for the upload", async () => {
  const { live, frame, page } = liveResume({ swappedFor: { name: "my-own-choice.pdf", size: 40, lastModified: 2 } });
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
    assert.deepEqual(namesOn(live), ["my-own-choice.pdf"]);
  });
});

test("a field that also holds a file the user added is not cleared, and is reported", async () => {
  const { live, frame, page } = liveResume();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    live.files = [...live.files, { name: "portfolio.pdf", size: 9, lastModified: 3 }];
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
    assert.deepEqual(namesOn(live), ["cv.pdf", "portfolio.pdf"]);
  });
});

for (const state of ["stuck", "replaced"]) {
  test(`an earlier CV that cannot be taken off (${state} input) is reported`, async () => {
    const { frame, page } = liveResume({ [state]: true });
    await withSession(frame, page, async (id) => {
      await fillSession(id, {}, [resume], "/fixture/cv.pdf");
      assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
      assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
    });
  });
}

test("an earlier CV is reported when the form no longer lists a resume field", async () => {
  const { frame, page } = liveResume();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [cover])), ["cv-may-remain"]);
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-removed"]);
  });
});

test("a retry that stops at a sign-in box says that the earlier CV may remain, until it is taken off", async () => {
  const { live, frame, page } = liveResume();
  let signIn = false;
  const fields = frame.locator;
  frame.locator = (selector) => (selector.includes("password") ? { count: async () => (signIn ? 1 : 0) } : fields(selector));
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    signIn = true;
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["login-wall", "cv-may-remain"]);
    assert.deepEqual(namesOn(live), ["cv.pdf"]);
    assert.deepEqual(codes(await fillSession(id, {}, [resume], "/fixture/cv.pdf")), ["login-wall"]);
    signIn = false;
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-removed"]);
    assert.deepEqual(live.files, []);
    signIn = true;
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["login-wall"]);
  });
});

test("a retry on a page that an earlier fill left blocked says that the earlier CV may remain", async () => {
  const { live, frame, page } = liveResume();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    // The page kept trying to submit, so its block stayed on, and it no longer answers.
    globalThis.__coApplyDrives.set(page, { ended: false, held: true, frames: new Set([frame]), acting: Promise.resolve() });
    frame.isDetached = page.isClosed = () => false;
    frame.evaluate = async () => { throw new Error("no answer"); };
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["submit-held", "cv-may-remain"]);
    assert.deepEqual(namesOn(live), ["cv.pdf"]);
  });
});

/** A form with two resume inputs, each holding what was last set on it. */
function twoResumes() {
  const one = liveResume();
  const two = liveResume();
  const frame = { ...one.frame, locator: (selector) => (selector.includes('"resume-2"') ? two : one).frame.locator(selector) };
  return { one: one.live, two: two.live, frame, page: { ...one.page, frames: () => [frame] } };
}
const resume2 = { ...resume, id: "resume-2" };

test("a CV on a second resume field that is no longer listed is reported, not forgotten", async () => {
  const { one, two, frame, page } = twoResumes();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume, resume2], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
    assert.deepEqual([namesOn(one), namesOn(two)], [[], ["cv.pdf"]]);
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
    assert.deepEqual(codes(await fillSession(id, {}, [resume2])), ["cv-removed"]);
    assert.deepEqual(namesOn(two), []);
  });
});

test("the same CV on two resume fields comes off both, also after it was sent twice", async () => {
  const { one, two, frame, page } = twoResumes();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume, resume2], "/fixture/cv.pdf");
    await fillSession(id, {}, [resume, resume2], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [resume, resume2])), ["cv-removed"]);
    assert.deepEqual([one.files, two.files], [[], []]);
  });
});

test("a CV sent twice to two fields is reported when one is no longer listed", async () => {
  const { one, two, frame, page } = twoResumes();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume, resume2], "/fixture/cv.pdf");
    await fillSession(id, {}, [resume, resume2], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [resume2])), ["cv-may-remain"]);
    assert.deepEqual([namesOn(one), namesOn(two)], [["cv.pdf"], []]);
  });
});

test("sending a CV to one field again does not forget the other field's copy", async () => {
  const { one, two, frame, page } = twoResumes();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume, resume2], "/fixture/cv.pdf");
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
    assert.deepEqual([namesOn(one), namesOn(two)], [[], ["cv.pdf"]]);
  });
});

// Nothing tells a field that got another id from a second field with a copy of
// the file, so the CV comes off and the user is still told to look.
test("a CV whose field came back under another id comes off, and is reported", async () => {
  const { live, frame, page } = liveResume();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [resume2])), ["cv-may-remain"]);
    assert.deepEqual(live.files, []);
  });
});

test("a CV that the form copied into another field is not forgotten when the copy goes", async () => {
  for (const replacedFirst of [true, false]) {
    const { one, two, frame, page } = twoResumes();
    await withSession(frame, page, async (id) => {
      await fillSession(id, {}, [resume], "/fixture/cv.pdf");
      two.files = [...one.files];
      if (replacedFirst) await fillSession(id, {}, [resume2], "/fixture/other-cv.pdf");
      assert.deepEqual(codes(await fillSession(id, {}, [resume2])), ["cv-may-remain"]);
      assert.deepEqual([namesOn(one), namesOn(two)], [["cv.pdf"], []]);
      assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-removed"]);
      assert.deepEqual(one.files, []);
    });
  }
});

// The form can be on the page twice, once per frame, and its questions keep their ids.
test("a CV sent to a second copy of the form does not forget the first copy's", async () => {
  const [first, second] = [liveResume(), liveResume()];
  const page = { ...first.page, frames: () => [first.frame, second.frame] };
  await withSession(first.frame, page, async (id) => {
    const goTo = (copy) => { globalThis.__coApplySessions.get(id).frame = copy.frame; };
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    goTo(second);
    second.live.files = [{ name: "chosen-by-the-user.pdf", size: 9, lastModified: 2 }];
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
    assert.deepEqual([namesOn(first.live), namesOn(second.live)], [["cv.pdf"], []]);
    // The user's own copy of that CV is not the one sent to the other frame.
    second.live.files = [...first.live.files];
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-may-remain"]);
    assert.deepEqual([namesOn(first.live), namesOn(second.live)], [["cv.pdf"], ["cv.pdf"]]);
    goTo(first);
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-removed"]);
    assert.deepEqual(first.live.files, []);
  });
});

test("attaching a CV reports another CV on a second copy of the form", async () => {
  for (const [name, next, change, expected] of [
    ["another CV", "/fixture/other-cv.pdf", () => {}, ["cv-may-remain"]],
    ["the same CV", "/fixture/cv.pdf", () => {}, []],
    ["that copy is gone", "/fixture/other-cv.pdf", (first) => { first.frame.isDetached = () => true; first.live.unreadable = true; }, []],
  ]) {
    const [first, second] = [liveResume(), liveResume()];
    await withSession(first.frame, { ...first.page, frames: () => [first.frame, second.frame] }, async (id) => {
      await fillSession(id, {}, [resume], "/fixture/cv.pdf");
      change(first);
      globalThis.__coApplySessions.get(id).frame = second.frame;
      assert.deepEqual(codes(await fillSession(id, {}, [resume], next)), expected, name);
    });
  }
  // One copy: an ordinary retry replaces the CV and has nothing to report.
  const { frame, page } = liveResume();
  await withSession(frame, page, async (id) => {
    for (const cv of ["cv", "cv", "other-cv"]) assert.deepEqual(codes(await fillSession(id, {}, [resume], `/fixture/${cv}.pdf`)), []);
  });
});

test("attaching a CV reports another CV that a field of the same form still holds", async () => {
  const { one, two, frame, page } = twoResumes();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume, resume2], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [resume], "/fixture/cv.pdf")), [], "the same CV");
    assert.deepEqual(codes(await fillSession(id, {}, [resume], "/fixture/other-cv.pdf")), ["cv-may-remain"], "a field no longer listed");
    assert.deepEqual([namesOn(one), namesOn(two)], [["other-cv.pdf"], ["cv.pdf"]]);
    two.unreadable = true;
    assert.deepEqual(codes(await fillSession(id, {}, [resume], "/fixture/other-cv.pdf")), ["cv-may-remain"], "that field cannot be read");
    two.unreadable = false;
    assert.deepEqual(codes(await fillSession(id, {}, [resume, resume2], "/fixture/other-cv.pdf")), []);
    two.failure = new Error("not attached");
    assert.deepEqual(codes(await fillSession(id, {}, [resume, resume2], "/fixture/cv.pdf")), ["cv-may-remain"], "the upload failed");
    assert.deepEqual([namesOn(one), namesOn(two)], [["cv.pdf"], ["other-cv.pdf"]]);
  });
  // That CV can also have landed after its upload call gave up, in either copy.
  for (const sameFrame of [true, false]) {
    const [form, other] = [twoResumes(), liveResume()];
    await withSession(form.frame, form.page, async (id) => {
      form.two.failure = Object.assign(new Error("Timeout 8000ms exceeded."), { name: "TimeoutError" });
      form.two.unreadable = !sameFrame;
      await fillSession(id, {}, [resume2], "/fixture/cv.pdf");
      form.two.land();
      form.two.unreadable = false;
      if (!sameFrame) globalThis.__coApplySessions.get(id).frame = other.frame;
      assert.deepEqual(codes(await fillSession(id, {}, [resume], "/fixture/other-cv.pdf")), ["cv-may-remain"], `same frame: ${sameFrame}`);
    });
  }
});

// A failed upload call says nothing about the file: a page that hangs can still take it.
test("a CV whose upload call failed is on record when it landed, or still can", async () => {
  const timedOut = Object.assign(new Error("Timeout 8000ms exceeded."), { name: "TimeoutError" });
  const refused = new Error("not a file input");
  for (const [name, failure, after, retry, left] of [
    ["landed before the call failed", timedOut, "land", ["cv-removed"], []],
    ["landed after the field was read", timedOut, "later", ["cv-may-remain"], ["cv.pdf"]],
    ["the field cannot be read", refused, "unreadable", ["cv-may-remain"], []],
    ["refused", refused, "", [], []],
  ]) {
    const { live, frame, page } = liveResume();
    await withSession(frame, page, async (id) => {
      live.failure = failure;
      if (after === "land") Object.defineProperty(live, "land", { set: (land) => land() });
      live.unreadable = after === "unreadable";
      const first = await fillSession(id, {}, [resume], "/fixture/cv.pdf");
      assert.equal(first.steps[0].ok, false, name);
      if (after === "later") live.land();
      live.unreadable = false;
      assert.deepEqual(codes(await fillSession(id, {}, [resume])), retry, name);
      assert.deepEqual(namesOn(live), left, name);
    });
  }
});

test("a CV sent over the user's own file is the only one left to take off", async () => {
  const { live, frame, page } = liveResume();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    live.files = [{ name: "my-own-choice.pdf", size: 40, lastModified: 2 }];
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    assert.deepEqual(codes(await fillSession(id, {}, [resume])), ["cv-removed"]);
    assert.deepEqual(live.files, []);
  });
});

test("a file the user picks while the earlier CV is being taken off is kept", async () => {
  const { live, frame, page } = liveResume();
  const chosen = { name: "my-own-choice.pdf", size: 40, lastModified: 2 };
  const input = frame.locator().first();
  const evaluate = input.evaluate;
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    let first = true;
    input.evaluate = async (read, arg) => {
      const result = await evaluate(read, arg);
      if (first) live.files = [chosen]; // right after the first look at the input
      first = false;
      return result;
    };
    await fillSession(id, {}, [resume]);
    assert.deepEqual(live.files, [chosen]);
  });
});

/** Start `second` when the page is next asked about this input, without waiting
 *  for it, and give it every chance to run before the page answers. */
function overlap(input, second, readFails = false) {
  const evaluate = input.evaluate;
  const started = {};
  input.evaluate = async (read, arg) => {
    input.evaluate = evaluate;
    const result = readFails ? null : await evaluate(read, arg);
    started.second = second();
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (readFails) throw new Error("input was replaced");
    return result;
  };
  return started;
}

// Two fills of one form can overlap when the connection drops during the first.
for (const readFails of [false, true]) {
  test(`a CV sent while an earlier one is being taken off stays on record (${readFails ? "failed" : "good"} read)`, async () => {
    const { one, two, frame, page } = twoResumes();
    await withSession(frame, page, async (id) => {
      await fillSession(id, {}, [resume], "/fixture/cv.pdf");
      const started = overlap(frame.locator('"resume"').first(), () => fillSession(id, {}, [resume2], "/fixture/other-cv.pdf"), readFails);
      assert.deepEqual(codes(await fillSession(id, {}, [resume])), [readFails ? "cv-may-remain" : "cv-removed", "fill-ended"]);
      await started.second;
      assert.deepEqual(namesOn(two), ["other-cv.pdf"]);
      assert.deepEqual(codes(await fillSession(id, {}, [resume, resume2])), ["cv-removed"]);
      assert.deepEqual([one.files, two.files], [[], []]);
    });
  });
}

test("a clean-up during an upload does not forget the CV on another field", async () => {
  const { one, two, frame, page } = twoResumes();
  await withSession(frame, page, async (id) => {
    await fillSession(id, {}, [resume, resume2], "/fixture/cv.pdf");
    const input = frame.locator('"resume"').first();
    const setInputFiles = input.setInputFiles;
    let cleanup;
    input.setInputFiles = async (file) => {
      input.setInputFiles = setInputFiles;
      await setInputFiles(file);
      cleanup = fillSession(id, {}, [resume]); // the new file is on the form, not on record
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    await fillSession(id, {}, [resume], "/fixture/other-cv.pdf");
    assert.deepEqual(codes(await cleanup), ["cv-may-remain"]);
    assert.deepEqual([namesOn(one), namesOn(two)], [[], ["cv.pdf"]]);
    assert.deepEqual(codes(await fillSession(id, {}, [resume2])), ["cv-removed"]);
    assert.deepEqual(two.files, []);
  });
});

test("a CV step that fails does not hold up the next one", async () => {
  const { live, frame, page } = liveResume();
  await withSession(frame, page, async (id) => {
    await assert.rejects(fillSession(id, {}, [resume], "/no-such-folder/cv.pdf", "Jane-Doe-CV.pdf"));
    await fillSession(id, {}, [resume], "/fixture/cv.pdf");
    assert.deepEqual(namesOn(live), ["cv.pdf"]);
  });
});

// Browser proof: only local DOM and disposable documents; no ATS or CLI.
test("a re-rendered resume field never receives its CV through the cover input", async (t) => {
  const { chromium } = await import("playwright-core");
  const { extractForm } = await import("../../src/lib/apply/extract.ts");
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
  } catch (err) {
    if (toolRequired("browser")) throw err;
    t.skip(`system Chrome did not launch (${err instanceof Error ? err.message : err})`);
    return;
  }
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<label for="cover">Cover letter</label><input id="cover" type="file"><label for="resume">Resume</label><input id="resume" type="file">');
  const form = await extractForm(page.mainFrame());
  assert.equal(form.fields.length, 2);
  const root = mkdtempSync(join(tmpdir(), "apply-upload-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pdf = join(root, "cv-fixture.pdf");
  writeFileSync(pdf, "%PDF-1.4\nfictional fixture\n");

  // Valid extracted controls still receive the CV only in the resume field.
  const good = await withSession(page.mainFrame(), page, (id) => fillSession(id, {}, form.fields, pdf));
  assert.equal(good.steps[0].ok, true);
  assert.equal(await page.locator("#resume").evaluate((el) => el.files.length), 1);
  const named = await withSession(page.mainFrame(), page, (id) => fillSession(id, {}, form.fields, pdf, "Jane-Doe-Analyst-CV.pdf"));
  assert.equal(named.steps[0].ok, true);
  assert.equal(await page.locator("#resume").evaluate((el) => el.files[0].name), "Jane-Doe-Analyst-CV.pdf");
  assert.equal(await page.locator("#cover").evaluate((el) => el.files.length), 0);

  // The user swaps in another file with the same name: a retry with no CV keeps
  // it. A CV this session attached is taken off.
  await withSession(page.mainFrame(), page, async (id) => {
    await fillSession(id, {}, form.fields, pdf, "Jane-Doe-Analyst-CV.pdf");
    await page.locator("#resume").setInputFiles({ name: "Jane-Doe-Analyst-CV.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nchosen by the user\n") });
    await fillSession(id, {}, form.fields);
    assert.equal(await page.locator("#resume").evaluate((el) => el.files.length), 1);
    await fillSession(id, {}, form.fields, pdf, "Jane-Doe-Analyst-CV.pdf");
    // The form's own code must hear that the file is gone.
    await page.locator("#resume").evaluate((el) => {
      window.heard = [];
      for (const type of ["input", "change"]) document.addEventListener(type, () => window.heard.push(`${type}:${el.files.length}`));
    });
    assert.deepEqual(codes(await fillSession(id, {}, form.fields)).filter((code) => code.startsWith("cv-")), ["cv-removed"]);
    assert.equal(await page.locator("#resume").evaluate((el) => el.files.length), 0);
    assert.deepEqual(await page.evaluate(() => window.heard), ["input:0", "change:0"]);
  });

  // The page hangs as it takes the CV, for longer than the upload call waits.
  await withSession(page.mainFrame(), page, async (id) => {
    await page.locator("#resume").setInputFiles([]);
    await page.locator("#resume").evaluate((el) => el.addEventListener("change", () => {
      for (const end = Date.now() + 2500; Date.now() < end;);
    }, { once: true }));
    page.setDefaultTimeout(1000);
    const hung = await fillSession(id, {}, form.fields, pdf);
    page.setDefaultTimeout(30_000);
    assert.equal(hung.steps[0].ok, false);
    assert.equal(await page.locator("#resume").evaluate((el) => el.files.length), 1);
    assert.deepEqual(codes(await fillSession(id, {}, form.fields)).filter((code) => code.startsWith("cv-")), ["cv-removed"]);
    assert.equal(await page.locator("#resume").evaluate((el) => el.files.length), 0);
  });

  // ATS hydration replaces an input after extraction, losing data-co-field.
  await page.locator("#resume").evaluate((el) => el.outerHTML = '<input id="resume" type="file">');
  const failed = await withSession(page.mainFrame(), page, (id) => fillSession(id, {}, form.fields, pdf));
  assert.equal(await page.locator("#cover").evaluate((el) => el.files.length), 0, "the CV must not land in the cover-letter field");
  assert.equal(await page.locator("#resume").evaluate((el) => el.files.length), 0);
  assert.equal(failed.steps[0].ok, false);
});

test("an earlier CV on the first copy of a form is reported once an AI fill has moved to the second", async (t) => {
  const { chromium } = await import("playwright-core");
  const { extractForm } = await import("../../src/lib/apply/extract.ts");
  const { finalizeDrivenSession } = await import("../../src/lib/apply/session.ts");
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
  } catch (err) {
    if (toolRequired("browser")) throw err;
    t.skip(`system Chrome did not launch (${err instanceof Error ? err.message : err})`);
    return;
  }
  t.after(() => browser.close());
  const root = mkdtempSync(join(tmpdir(), "apply-upload-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pdf = join(root, "cv-fixture.pdf");
  writeFileSync(pdf, "%PDF-1.4\nfictional fixture\n");
  const page = await browser.newPage();
  const url = "http://127.0.0.1/apply";
  const copy = '<form><label for="n">Full name</label><input id="n" name="n"><label for="e">Email</label><input id="e" name="e" type="email"><label for="r">Resume</label><input id="r" name="r" type="file"><button>Submit application</button></form>';
  // Answered here, so nothing leaves the test.
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: route.request().url() === url ? '<iframe src="/one"></iframe><iframe src="/two"></iframe>' : copy }));
  await page.goto(url);
  const [one, two] = ["/one", "/two"].map((end) => page.frames().find((frame) => frame.url().endsWith(end)));
  const names = (frame) => frame.locator("#r").evaluate((el) => [...el.files].map((file) => file.name));
  const form = await extractForm(one);
  await withSession(one, page, async (id) => {
    const session = globalThis.__coApplySessions.get(id);
    Object.assign(session, { url, title: "Job", fields: form.fields, asked: form.asked });
    await fillSession(id, {}, form.fields, pdf);
    await two.locator("#r").setInputFiles({ name: "chosen-by-the-user.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nchosen by the user\n") });
    // The second copy now asks more, so it is the one read as the form.
    await two.evaluate(() => document.querySelector("form").insertAdjacentHTML("afterbegin", '<label for="p">Phone</label><input id="p" name="p"><label for="c">City</label><input id="c" name="c">'));
    await finalizeDrivenSession(id);
    assert.equal(session.frame, two);
    const resumeId = (fields) => fields.find((field) => field.type === "file").id;
    assert.equal(resumeId(session.fields), resumeId(form.fields), "the same question keeps its id");
    const retry = codes(await fillSession(id, {}, session.fields)).filter((code) => code.startsWith("cv-"));
    assert.deepEqual([await names(one), await names(two)], [["cv-fixture.pdf"], ["chosen-by-the-user.pdf"]]);
    assert.deepEqual(retry, ["cv-may-remain"]);

    // The first copy moves on to another page and the user picks a file there. Going
    // back can bring the earlier page's file back, so that CV is not forgotten either.
    await one.goto(url.replace("apply", "one?next"));
    await one.locator("#r").setInputFiles({ name: "chosen-by-the-user.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nchosen by the user\n") });
    session.frame = one;
    const next = await extractForm(one, { known: session.asked });
    assert.equal(resumeId(next.fields), resumeId(form.fields));
    const moved = codes(await fillSession(id, {}, next.fields)).filter((code) => code.startsWith("cv-"));
    assert.deepEqual(await names(one), ["chosen-by-the-user.pdf"]);
    assert.deepEqual(moved, ["cv-may-remain"]);
  });
});
