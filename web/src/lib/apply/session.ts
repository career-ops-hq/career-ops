import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page, type Frame, type Locator, type Response } from "playwright-core";
import { resolveCodeRoot, resolveRootScript } from "@/lib/core/code-root.mjs";
import { extractForm, type ApplyField, type Asked, type ExtractedForm } from "./extract";
import { restoreAgentTags } from "./agent-interpret";
import { parseGreenhouse, fetchGreenhouseSchema } from "./greenhouse";
import { statusBlock, dismissConsent, tryApplyTrigger, blockedAfterAction, waitForBlankPopup, dropNewTabs, classifyEmpty, captchaWarning, multiStepInfo, verifyFill, LOGIN_WALL_MESSAGE, type ApplyIssue } from "./diagnose";
import { interpretFormWithAgent, type AgentInterpretation } from "./agent-interpret";
import { armSubmitBlock, endDrive, handOver, stillHeld, takeDrive, watchFrame } from "./drive-action.mjs";
import { fillIssue } from "./handoff-gate.mjs";
import { pickComboboxOption } from "./option-match.mjs";
import { checkboxOptionWanted, checkboxSelections, confirmCheckbox } from "./checkbox-options.mjs";
import { isResumeLabel } from "./resume-label.mjs";
import { isConsentLabel } from "./sensitive-questions.mjs";
import { cvUploadFile } from "./upload-name.mjs";
import { resolveCli } from "../clis";
import { fencingReport } from "../cli-fencing.mjs";
import { CAPS } from "../worker-capabilities.mjs";
import { assertSafeApplyUrl, installApplyEgressGuard, isUnsafeApplyUrlError, isBlockedNavigation, UnsafeApplyUrlError } from "./url-guard.mjs";
import { unsupportedAtsMessage, unsupportedInAppAts } from "./unsupported-ats.mjs";
import { readHandoffHosts } from "./handoff-hosts.mjs";

type ApplyLaunch = { headless?: boolean; channel?: string; args?: string[] };

/** A core script (`apply-scope`, `lib/egress-proxy`) by its root-relative name. */
function rootScriptFile(name: string): string {
  const explicit = (process.env.CAREER_OPS_CODE_ROOT || "").trim();
  if (explicit) return resolveRootScript(resolveCodeRoot(process.cwd(), process.env), name);
  // resolveCodeRoot assumes cwd is <checkout>/web. node --test from the
  // checkout walks up to the parent and misses the script.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolveRootScript(resolveCodeRoot(process.cwd(), process.env), name),
    resolveRootScript(path.resolve(process.cwd()), name),
    resolveRootScript(path.resolve(here, "../../../.."), name),
  ];
  return candidates.find((file) => existsSync(file)) || candidates[0];
}

async function applyLaunch(): Promise<{ HEADED_APPLY_LAUNCH: ApplyLaunch; BUNDLED_HEADED_LAUNCH: ApplyLaunch }> {
  const file = rootScriptFile("apply-scope");
  return import(/* webpackIgnore: true */ pathToFileURL(file).href) as Promise<{ HEADED_APPLY_LAUNCH: ApplyLaunch; BUNDLED_HEADED_LAUNCH: ApplyLaunch }>;
}

type EgressLaunch = ApplyLaunch & { proxy?: { server: string; bypass?: string } };

/** The launch options with the core egress filter (lib/egress-proxy.mjs) as the
 *  browser's proxy. installApplyEgressGuard's route() sees only the first URL of
 *  a redirected request, so a page that redirected into private space was
 *  loaded (GHSA-wwfx); the filter sees every connection, redirect hops included,
 *  and checks the address it dials. */
async function withEgressFilter(options: ApplyLaunch): Promise<EgressLaunch> {
  const file = rootScriptFile("lib/egress-proxy");
  const { egressLaunchOptions } = (await import(/* webpackIgnore: true */ pathToFileURL(file).href)) as {
    egressLaunchOptions: (o: ApplyLaunch) => Promise<EgressLaunch>;
  };
  return egressLaunchOptions(options);
}

/** The frame with the most interactive controls — where the agentic interpreter
 *  should look when deterministic extraction found nothing usable. */
async function richestControlFrame(page: Page): Promise<Frame> {
  let best = page.mainFrame();
  let bestN = -1;
  for (const fr of page.frames()) {
    const n = await fr.evaluate(() => document.querySelectorAll('input, textarea, select, [role="combobox"], [contenteditable="true"]').length).catch(() => 0);
    if (n > bestN) {
      bestN = n;
      best = fr;
    }
  }
  return best;
}

/** Escape a value for use inside a double-quoted CSS attribute selector.
 *  Backslash FIRST, then quote — escaping only the quote would let a trailing
 *  backslash neutralize the closing quote (CodeQL js/incomplete-sanitization). */
function cssAttr(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Navigate resiliently: a transient nav error / slow ATS shouldn't fail the
 *  whole apply. Up to 3 attempts with backoff; returns the navigation Response
 *  (status/headers feed the cheap status-block check). A blocked/private hop
 *  is not retried — it is the same SSRF miss as a first-hop-only check. */
async function gotoResilient(page: Page, url: string): Promise<Response | null> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await assertSafeApplyUrl(page.url());
      await page.waitForLoadState("load", { timeout: 8_000 }).catch(() => {});
      await assertSafeApplyUrl(page.url());
      return resp;
    } catch (e) {
      if (isUnsafeApplyUrlError(e)) throw e;
      if (isBlockedNavigation(e)) throw new UnsafeApplyUrlError();
      lastErr = e;
      await page.waitForTimeout(800 * (attempt + 1));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("could not open the page");
}

/** Distinguish a real APPLICATION form from a careers-listing / job-search form
 *  (a closed Greenhouse posting redirects to the board, whose keyword/department
 *  filters would otherwise look like a fillable form). */
/** A password box is a sign-in or account page, even when it also asks for an email. */
function formHasPassword(form: ExtractedForm): boolean {
  return form.fields.some((f) => f.type === "password" || /\bpassword\b/i.test(f.label || ""));
}

// fieldsMeta is the extract snapshot. A sign-in dialog that opens later is on
// the live page and missing from that snapshot, so the fill would still upload
// and type. Count password inputs in every frame before either of those.
async function pageHasPassword(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    const count = await frame.locator('input[type="password"]').count().catch(() => 0);
    if (count > 0) return true;
  }
  return false;
}

function looksLikeApplicationForm(form: ExtractedForm): boolean {
  if (formHasPassword(form)) return false;
  const fs = form.fields;
  if (fs.length === 0) return false;
  const lab = (f: ApplyField) => (f.label || "").toLowerCase();
  const hasFile = fs.some((f) => f.type === "file");
  const hasEmail = fs.some((f) => f.type === "email" || /e-?mail/.test(lab(f)));
  const hasAppish = fs.some((f) => /first name|last name|full name|resume|résumé|\bcv\b|cover letter|phone|linkedin|github|why |portfolio|sponsorship|relocat/.test(lab(f)));
  if (hasFile || hasEmail || hasAppish) return true; // clearly an application
  const allSearch = fs.every(
    (f) => /search|buscar|filtr|keyword|palabra|department|departa|office|oficina|location|ubicaci|remote|category|categor/.test(lab(f)) || /filter|search|keyword/.test((f.nativeId || "").toLowerCase()),
  );
  if (allSearch) return false; // a job-board search/filter form
  if (fs.length <= 3 && fs.every((f) => !f.required)) return false; // too sparse + all optional = not an app form
  return true;
}

/** ATS forms are often embedded in an <iframe> on a company career site
 *  (greenhouse/lever/smartrecruiters embeds), sometimes cross-origin — the main
 *  frame then has 0 fields. Extract from EVERY frame and keep the richest one.
 *  The options are extractForm's, but it only looks unless `tag` is set. */
async function pickFormFrame(page: Page, options: Parameters<typeof extractForm>[1] = {}): Promise<{ frame: Frame; form: ExtractedForm }> {
  let best: { frame: Frame; form: ExtractedForm } = {
    frame: page.mainFrame(),
    form: { title: "", url: page.url(), fields: [] },
  };
  for (const fr of page.frames()) {
    try {
      const form = await extractForm(fr, { tag: false, ...options });
      if (form.fields.length > best.form.fields.length) best = { frame: fr, form };
    } catch {
      /* detached / cross-origin restriction → skip */
    }
  }
  // Prefer the main frame's title (the posting title) when an iframe won the form.
  if (best.frame !== page.mainFrame() && !best.form.title) best.form.title = await page.title().catch(() => best.form.title);
  return best;
}

/** Enrich generically-extracted fields with an ATS's published schema (clean
 *  labels, correct types, real options) — Greenhouse renders react-select
 *  widgets whose options aren't in the DOM. Matched by native id/name, then label. */
async function enrichFromAts(url: string, fields: ApplyField[]): Promise<void> {
  const gh = parseGreenhouse(url);
  if (!gh) return;
  const schema = await fetchGreenhouseSchema(gh.token, gh.jobId);
  if (!schema) return;
  for (const f of fields) {
    const hit =
      (f.nativeName && schema.get(f.nativeName)) ||
      (f.nativeId && schema.get(f.nativeId)) ||
      (f.label && schema.get(`label:${f.label.toLowerCase()}`));
    if (!hit) continue;
    if (hit.label) f.label = hit.label;
    if (hit.type) f.type = hit.type as ApplyField["type"];
    if (hit.options.length) f.options = hit.options;
    if (hit.required) f.required = true;
    // Do not mark a native select or a yes/no as a menu. A combobox keeps the
    // flag the reader already set. Typing into a menu is only for that flag.
  }
}

/** One CV upload: the frame, document and field it went to, and the file that field then
 *  showed. A form can be on the page twice, in two frames, under the same field ids. A
 *  frame can also move on to another document, and going back brings the file back.
 *  `cv` tells one CV from another, whatever name it was sent under. */
type SentCv = { frame: Frame; doc: number; field: string; file: string; cv: string };

/** The files a file input holds, and the document it is in (when that one was opened). */
type Held = { doc: number; files: string[] };

// handoffHosts: the apply.handoff_hosts list read when the session opened, kept
// so the streamed drive refuses those hosts with the same list (refusedDestination).
type Session = { id: string; url: string; title: string; fields: ApplyField[]; context: BrowserContext; page: Page; frame: Frame; createdAt: number; formShot?: string; written?: Map<string, string>; cvFiles?: SentCv[]; moved?: boolean; handoffHosts?: string[] };

// Which question each field id stands for (askedAs), kept as long as the session:
// the page may still hold the fields of an earlier read. One list per reader.
type ReadAs = { asked?: Asked[]; agentAsked?: Asked[] };

declare global {
  // eslint-disable-next-line no-var
  var __coApplySessions: Map<string, Session & ReadAs> | undefined;
  // eslint-disable-next-line no-var
  var __coHeadedBrowser: Browser | undefined;
  // eslint-disable-next-line no-var
  var __coIdleTimer: ReturnType<typeof setTimeout> | undefined;
}
const SESSIONS: Map<string, Session & ReadAs> = (globalThis.__coApplySessions ??= new Map());

async function headedBrowser(): Promise<Browser> {
  const b = globalThis.__coHeadedBrowser;
  if (b && b.isConnected()) return b;
  const { HEADED_APPLY_LAUNCH, BUNDLED_HEADED_LAUNCH } = await applyLaunch();
  let nb: Browser;
  try {
    nb = await chromium.launch(await withEgressFilter(HEADED_APPLY_LAUNCH));
  } catch {
    // No system Google Chrome → fall back to Playwright's bundled Chromium if
    // present; otherwise a clear, actionable error.
    try {
      nb = await chromium.launch(await withEgressFilter(BUNDLED_HEADED_LAUNCH));
    } catch {
      throw new Error("The apply feature needs Google Chrome. Install Chrome (or run: npx playwright install chromium) and try again.");
    }
  }
  globalThis.__coHeadedBrowser = nb;
  return nb;
}

/** Close the headed Chrome once no sessions have been active for a while, so we
 *  don't leak a browser process. Re-armed on every prune/close; cancelled on open. */
function scheduleIdleClose() {
  if (globalThis.__coIdleTimer) clearTimeout(globalThis.__coIdleTimer);
  globalThis.__coIdleTimer = setTimeout(() => {
    if (SESSIONS.size === 0) {
      const b = globalThis.__coHeadedBrowser;
      globalThis.__coHeadedBrowser = undefined;
      void b?.close().catch(() => {});
    }
  }, 5 * 60_000);
}

function prune() {
  const now = Date.now();
  for (const [id, s] of SESSIONS) if (now - s.createdAt > 15 * 60_000) void closeSession(id);
}

/** Bounded scroll pass to trigger lazy/virtualized forms that only render their
 *  fields once scrolled into view, then return to the top. */
async function nudgeScroll(page: Page): Promise<void> {
  for (let i = 1; i <= 3; i++) {
    await page.evaluate((y) => window.scrollTo(0, y), i * 1200).catch(() => {});
    await page.waitForTimeout(250);
  }
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
}

type OpenedApplySession = { id: string; title: string; fields: ApplyField[]; shots: string[]; issues: ApplyIssue[]; needsDrive?: boolean };
type UnsupportedApplySession = { unsupported: { vendor: string; label: string; postingUrl: string }; message: string };

export async function openSession(url: string, cliId?: string, forceAgent?: boolean, noApplyBtn?: boolean): Promise<OpenedApplySession | UnsupportedApplySession> {
  // Workday, iCIMS, and UKG have no in-app fill. Refuse before Chrome starts.
  // apply.handoff_hosts is read once, before any window opens: a broken profile
  // throws here with nothing to clean up, and every later check in this session
  // (landed URL, Apply trigger, empty-page diagnosis) reuses the same list
  // instead of re-reading a file that could fail after the context exists.
  const handoffHosts = readHandoffHosts();
  const blockedAts = await unsupportedInAppAts(url, { handoffHosts });
  if (blockedAts) return { unsupported: blockedAts, message: unsupportedAtsMessage(blockedAts) };
  // Refuse before launching any navigation, so an obviously-internal target
  // never reaches Playwright at all.
  await assertSafeApplyUrl(url);
  prune();
  if (globalThis.__coIdleTimer) clearTimeout(globalThis.__coIdleTimer); // someone's active
  const browser = await headedBrowser();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await installApplyEgressGuard(context);
  context.setDefaultTimeout(8000); // no single action hangs the whole open/fill
  const page = await context.newPage();
  const abort = async (msg: string): Promise<never> => {
    await context.close().catch(() => {});
    if (SESSIONS.size === 0) scheduleIdleClose();
    throw new Error(msg);
  };
  // The first of these URLs that is a refused host (Workday, iCIMS, UKG or
  // apply.handoff_hosts) closes this window and becomes the refusal panel.
  // Used once the page or a frame of it may have moved since navigation.
  const refuseAt = async (...hrefs: string[]): Promise<UnsupportedApplySession | null> => {
    for (const href of hrefs) {
      const hit = await unsupportedInAppAts(href, { handoffHosts });
      if (!hit) continue;
      await context.close().catch(() => {});
      if (SESSIONS.size === 0) scheduleIdleClose();
      return { unsupported: hit, message: unsupportedAtsMessage(hit, true) };
    }
    return null;
  };
  // Capture the real form as we read it → a "behind the scenes" progress strip
  // that proves we genuinely opened + parsed THEIR form (not magic). The last
  // shot doubles as a subtle blurred backdrop behind the clean proxy.
  const shots: string[] = [];
  const snap = async () => {
    try {
      const b = await page.screenshot({ type: "jpeg", quality: 42 });
      shots.push(`data:image/jpeg;base64,${b.toString("base64")}`);
    } catch {
      /* ignore */
    }
  };
  // 1) Navigate (resilient) → cheapest hard-block check on the Response status.
  let resp: Response | null;
  try {
    resp = await gotoResilient(page, url);
  } catch (e) {
    await context.close().catch(() => {});
    if (SESSIONS.size === 0) scheduleIdleClose();
    throw e;
  }
  // A career page can redirect onto a blocked portal. Close before scroll,
  // screenshots, or the Apply click that opens a second window.
  const landedAts = await unsupportedInAppAts(page.url(), { handoffHosts });
  if (landedAts) {
    await context.close().catch(() => {});
    if (SESSIONS.size === 0) scheduleIdleClose();
    return { unsupported: landedAts, message: unsupportedAtsMessage(landedAts, true) };
  }
  await snap(); // first paint
  const sBlock = statusBlock(resp?.status(), resp ? resp.headers() : {});
  if (sBlock) return abort(sBlock.message);

  // 2) Clear any cookie/consent overlay that hides the form (never a hard block).
  const consentIssues = await dismissConsent(page);

  // 3) Wait for real form controls to render (SPA hydrate) in ANY frame (embedded
  //    forms), then settle. More reliable than a fixed sleep.
  const formSel = 'form input, form textarea, input[type=file], [role=combobox], [class*="application-form" i], #application_form';
  await Promise.race(page.frames().map((f) => f.waitForSelector(formSel, { timeout: 12_000 }).catch(() => null))).catch(() => {});
  await page.waitForTimeout(1200);
  await dropNewTabs(page); // make any "Apply" link/popup navigate in OUR tab
  const settledAts = await unsupportedInAppAts(page.url(), { handoffHosts });
  if (settledAts) {
    await context.close().catch(() => {});
    if (SESSIONS.size === 0) scheduleIdleClose();
    return { unsupported: settledAts, message: unsupportedAtsMessage(settledAts, true) };
  }
  await snap(); // settled

  // 4) Extract from the richest frame; if nothing yet, try (a) a scroll pass to
  //    trigger lazy/virtualized fields, then (b) clicking an "Apply" button (SPA;
  //    never a submit) — re-settling and re-extracting after each.
  let { frame, form } = await pickFormFrame(page, { tag: true });
  // A form embedded from a refused host gets the refusal panel, even when it
  // is a sign-in form (checked first, so it is not reported as a login wall).
  const embeddedAts = await refuseAt(frame.url());
  if (embeddedAts) return embeddedAts;
  // A password box is a login wall. Stop before scroll, Apply clicks, or the
  // agent, so nothing is typed into the password field.
  if (formHasPassword(form)) return abort(LOGIN_WALL_MESSAGE);
  // "no usable form yet" = 0 fields OR only non-application fields (e.g. a search
  // box on a job-description page) — both should trigger the recovery, not just 0.
  if (!looksLikeApplicationForm(form)) {
    await nudgeScroll(page);
    await page.waitForTimeout(400);
    ({ frame, form } = await pickFormFrame(page, { tag: true }));
    // The scroll can move the page. A refused host gets its own panel, not
    // the login-wall message its password field would otherwise trigger.
    const moved = await refuseAt(page.url(), frame.url());
    if (moved) return moved;
    if (formHasPassword(form)) return abort(LOGIN_WALL_MESSAGE);
  }
  if (!noApplyBtn && !looksLikeApplicationForm(form)) {
    const trigger = await tryApplyTrigger(page, handoffHosts);
    // The Apply control points at Workday, iCIMS, or UKG. Close this window
    // instead of following it or handing the page to the drive agent.
    if (trigger && typeof trigger === "object" && "blocked" in trigger) {
      const hit = await unsupportedInAppAts(trigger.blocked, { handoffHosts });
      await context.close().catch(() => {});
      if (SESSIONS.size === 0) scheduleIdleClose();
      if (hit) return { unsupported: hit, message: unsupportedAtsMessage(hit, true) };
    } else if (trigger && typeof trigger === "object" && "followed" in trigger) {
      await Promise.race(page.frames().map((f) => f.waitForSelector(formSel, { timeout: 6_000 }).catch(() => null))).catch(() => {});
      await page.waitForTimeout(800);
      await dropNewTabs(page);
      await waitForBlankPopup(page, trigger.followed);
      const lateUrl = await blockedAfterAction(page, trigger.followed, false, handoffHosts);
      const lateAts = lateUrl ? await unsupportedInAppAts(lateUrl, { handoffHosts }) : null;
      if (lateAts) {
        await context.close().catch(() => {});
        if (SESSIONS.size === 0) scheduleIdleClose();
        return { unsupported: lateAts, message: unsupportedAtsMessage(lateAts, true) };
      }
      ({ frame, form } = await pickFormFrame(page, { tag: true }));
      const followedAts = await refuseAt(page.url(), frame.url());
      if (followedAts) return followedAts;
      if (formHasPassword(form)) return abort(LOGIN_WALL_MESSAGE);
      await snap();
    }
  }
  // Recovering the form above (scroll, a second pickFormFrame) gives the page
  // time to move on its own. Check where it is now, with the same list, before
  // a usable form there is enriched, interpreted or registered: a refused host
  // must not slip through just because it showed a form. The form's own frame
  // is checked too: an unlisted page can embed a listed host's form, while an
  // embedded form on an unlisted host stays supported.
  const finalAts = await refuseAt(page.url(), frame.url());
  if (finalAts) return finalAts;
  await enrichFromAts(url, form.fields); // clean labels + real options for known ATS (Greenhouse)
  await snap();

  let agentAsked: Asked[] | undefined;
  let aiInterpreted = false;
  // Whether the user's CLI was actually LAUNCHED over the form, as reported by
  // the interpreter. Kept apart from aiInterpreted: a launched agent can come
  // back empty, and the fencing notice below is about the launch, not about the
  // result. A missing CLI, an empty form or a fencing refusal never launched
  // anything, so no notice is owed; a refusal carries its own reason instead.
  let agentSpawned = false;
  let agentRefused: string | undefined;
  // Opt-in: ALWAYS interpret with AI (max robustness, ignores the deterministic
  // result) — for users who'd rather pay tokens than risk a heuristic miss.
  if (forceAgent && cliId) {
    const aiFrame = await richestControlFrame(page);
    // The agent reads this frame's controls, which may not be the form's frame.
    const aiAts = await refuseAt(aiFrame.url());
    if (aiAts) return aiAts;
    const ai: AgentInterpretation = await interpretFormWithAgent(aiFrame, cliId, form.title || (await page.title().catch(() => ""))).catch(() => ({ fields: [] as ApplyField[], spawned: false }));
    agentSpawned = ai.spawned;
    agentRefused = ai.refused;
    const aiFields = ai.fields;
    if (aiFields.length) {
      frame = aiFrame;
      form = { ...form, fields: aiFields };
      agentAsked = ai.asked;
      aiInterpreted = true;
      await snap();
    }
  }

  // 5) Deterministic extraction found no usable APPLICATION form. Classify WHY
  //    first — then run the AGENTIC FALLBACK only for the genuinely AMBIGUOUS
  //    "no-form" case (controls are present but our heuristics produced nothing).
  //    A challenge/login/listing/expired/Workday page has no form to interpret,
  //    so we abort directly with the right message (no wasted AI run).
  if (!aiInterpreted && !looksLikeApplicationForm(form)) {
    const why = await classifyEmpty(page, url, handoffHosts);
    // Driveable (controls present, not a hard block) + we have an agent → KEEP the
    // session open and hand off to the STREAMED drive route, so the user watches
    // the agent reach the form live (/api/apply/drive). Otherwise abort.
    if (cliId && why.code === "no-form") {
      const id = `apply-${crypto.randomUUID()}`;
      const title = form.title || (await page.title().catch(() => "")) || "Application";
      SESSIONS.set(id, { id, url, title, fields: [], context, page, frame, createdAt: Date.now(), formShot: shots[shots.length - 1], handoffHosts, asked: [] });
      return { id, title, fields: [], shots, issues: [], needsDrive: true };
    }
    return abort(why.message);
  }

  // 6) Soft issues the user should know about — surfaced, never silent.
  const [cap, multi] = await Promise.all([captchaWarning(page), multiStepInfo(page)]);
  const unlabeled = form.fields.filter((f) => !(f.label || "").trim()).length;
  const issues: ApplyIssue[] = [...consentIssues];
  if (cap) issues.push(cap);
  if (multi) issues.push(multi);
  if (aiInterpreted) issues.push({ level: "info", code: "ai-interpreted", message: "This form had an uncommon layout, so AI read its fields live — give them an extra check before submitting." });
  // interpretFormWithAgent just ran the user's chosen CLI over this form. If that
  // runtime has no verified fencing mechanism it read the page with its default
  // access, and the user should know — agent-interpret.ts has no stream of its
  // own, so the notice belongs here, where its callers already surface soft
  // issues (#2507). warn, not info: this is "proceeded, but look". Keyed on the
  // LAUNCH the interpreter reports, not on aiInterpreted: an empty
  // interpretation still ran the agent, and an interpreter that never launched
  // it (no CLI, no controls, refused argv) owes no warning.
  const interpretFencing = agentSpawned && cliId ? fencingReport({ cliId, cliName: resolveCli(cliId)?.spec.name ?? cliId, capabilities: CAPS.localReadOnly }) : null;
  if (interpretFencing?.notice) issues.push({ level: "warn", code: "cli-unfenced", message: interpretFencing.notice });
  // The fencing check refused to start the interpreter (#2507). Say why rather
  // than leave the user with fields the fallback never got to read.
  if (agentRefused) issues.push({ level: "warn", code: "ai-interpret-refused", message: `AI couldn't read this form's fields: ${agentRefused}` });
  if (unlabeled > 0) issues.push({ level: "warn", code: "unlabeled-fields", message: `${unlabeled} field${unlabeled > 1 ? "s" : ""} couldn't be labelled cleanly — double-check ${unlabeled > 1 ? "them" : "it"} before submitting.` });

  const id = `apply-${crypto.randomUUID()}`;
  SESSIONS.set(id, { id, url, title: form.title, fields: form.fields, context, page, frame, createdAt: Date.now(), formShot: shots[shots.length - 1], handoffHosts, asked: form.asked, agentAsked });
  return { id, title: form.title, fields: form.fields, shots, issues };
}

export function getSession(id: string): Session | undefined {
  return SESSIONS.get(id);
}

/** Put the ids of these fields on the controls that ask their questions now. The
 *  page may have changed since they were read: reloaded, a question more, or
 *  another question in the same box. A field whose question is gone finds no
 *  control, and is reported as not filled. Check refusedDestination after this:
 *  it can put an id on a page that was not there before. */
export async function restoreTags(id: string, fields: ApplyField[]): Promise<void> {
  const s = SESSIONS.get(id);
  if (!s) return;
  const byAgent = s.agentAsked && fields.some((f) => f.id.startsWith("ai"));
  try {
    if (byAgent) s.agentAsked = await restoreAgentTags(s.frame, s.agentAsked!);
    else s.asked = (await extractForm(s.frame, { known: s.asked })).asked;
  } catch {
    /* the page is moving on: the fill finds no controls and says so */
  }
}

/** Extract+enrich the current page (the drive loop asks whether it is a form yet). */
export async function extractCurrent(page: Page, url: string): Promise<{ frame: Frame; form: ExtractedForm }> {
  const r = await pickFormFrame(page);
  await enrichFromAts(url, r.form.fields);
  return r;
}

export function isApplicationFormFn(form: ExtractedForm): boolean {
  return looksLikeApplicationForm(form);
}

/** After the streamed drive loop reaches a form, extract+enrich it (Tier-3
 *  interpret as a last resort), UPDATE the open session, and return the fields +
 *  issues. Returns null if no real application form materialised. */
/** Whether an open session's page has moved onto a refused host (Workday,
 *  iCIMS, UKG or the apply.handoff_hosts read when it opened): the page itself,
 *  or the frame its form would be read from. A hit closes the session's window,
 *  as the checks in openSession do. The streamed drive calls this before its
 *  first step and between steps, so a listed site is never driven. */
export async function refusedDestination(id: string): Promise<UnsupportedApplySession["unsupported"] | null> {
  const s = SESSIONS.get(id);
  if (!s) return null;
  const { frame } = await pickFormFrame(s.page);
  // The frame that was filled may have moved to a page with no fields yet.
  return refuseSessionAt(id, s, [s.page.url(), frame.url(), s.frame.url()]);
}

// The first of these URLs that is a refused host closes the session's window
// and is returned; otherwise null.
async function refuseSessionAt(id: string, s: Session, hrefs: string[]): Promise<UnsupportedApplySession["unsupported"] | null> {
  for (const href of hrefs) {
    const hit = await unsupportedInAppAts(href, { handoffHosts: s.handoffHosts });
    if (!hit) continue;
    await closeSession(id);
    return hit;
  }
  return null;
}

export async function finalizeDrivenSession(id: string, cliId?: string): Promise<{ title: string; fields: ApplyField[]; issues: ApplyIssue[] } | { unsupported: UnsupportedApplySession["unsupported"] } | null> {
  const s = SESSIONS.get(id);
  if (!s) return null;
  let { frame, form } = await pickFormFrame(s.page, { tag: true, known: s.asked });
  // Kept even when this turns out to be no form: the tags are on the page now.
  s.asked = form.asked ?? s.asked;
  // A drive that ended on a refused host must not leave a form to fill there.
  // The frame checked is the one this form was read from, so nothing loaded
  // after the check can supply the form.
  const refused = await refuseSessionAt(id, s, [s.page.url(), frame.url()]);
  if (refused) return { unsupported: refused };
  await enrichFromAts(s.url, form.fields);
  if (formHasPassword(form)) return null;
  let aiInterpreted = false;
  let agentSpawned = false; // see openSession: launch, not result
  let agentRefused: string | undefined;
  if (!looksLikeApplicationForm(form) && cliId) {
    const aiFrame = await richestControlFrame(s.page);
    const aiHit = await refuseSessionAt(id, s, [aiFrame.url()]);
    if (aiHit) return { unsupported: aiHit };
    const ai: AgentInterpretation = await interpretFormWithAgent(aiFrame, cliId, form.title || s.title, s.agentAsked).catch(() => ({ fields: [] as ApplyField[], spawned: false }));
    agentSpawned = ai.spawned;
    agentRefused = ai.refused;
    const aiFields = ai.fields;
    if (aiFields.length && looksLikeApplicationForm({ title: form.title, url: form.url, fields: aiFields })) {
      frame = aiFrame;
      form = { ...form, fields: aiFields };
      s.agentAsked = ai.asked;
      aiInterpreted = true;
    }
  }
  if (!looksLikeApplicationForm(form)) return null;
  s.frame = frame;
  s.fields = form.fields;
  if (form.title) s.title = form.title;
  const issues: ApplyIssue[] = [{ level: "info", code: "ai-navigated", message: "AI navigated to reach this application form on your machine — review the fields before submitting." }];
  if (aiInterpreted) issues.push({ level: "info", code: "ai-interpreted", message: "AI also read the fields live (uncommon layout) — give them an extra check." });
  // interpretFormWithAgent just ran the user's chosen CLI over this form. If that
  // runtime has no verified fencing mechanism it read the page with its default
  // access, and the user should know — agent-interpret.ts has no stream of its
  // own, so the notice belongs here, where its callers already surface soft
  // issues (#2507). warn, not info: this is "proceeded, but look". Keyed on the
  // LAUNCH the interpreter reports, not on aiInterpreted: an empty
  // interpretation still ran the agent, and an interpreter that never launched
  // it (no CLI, no controls, refused argv) owes no warning.
  const interpretFencing = agentSpawned && cliId ? fencingReport({ cliId, cliName: resolveCli(cliId)?.spec.name ?? cliId, capabilities: CAPS.localReadOnly }) : null;
  if (interpretFencing?.notice) issues.push({ level: "warn", code: "cli-unfenced", message: interpretFencing.notice });
  // The fencing check refused to start the interpreter (#2507). Say why rather
  // than leave the user with fields the fallback never got to read.
  if (agentRefused) issues.push({ level: "warn", code: "ai-interpret-refused", message: `AI couldn't read this form's fields: ${agentRefused}` });
  const cap = await captchaWarning(s.page);
  if (cap) issues.push(cap);
  return { title: s.title, fields: s.fields, issues };
}

export async function closeSession(id: string): Promise<void> {
  const s = SESSIONS.get(id);
  SESSIONS.delete(id);
  await s?.context.close().catch(() => {});
  if (SESSIONS.size === 0) scheduleIdleClose();
}

export type FillStep = { fieldId: string; label: string; ok: boolean; thumb?: string };

/** True for a file field that wants the candidate's résumé/CV (vs. cover letter,
 *  portfolio, or a generic attachment we leave for the user). */
function isResumeField(f: ApplyField): boolean {
  return f.type === "file" && isResumeLabel(f.label);
}

/** The files a file input holds: name, size and time, so a file the user picked
 *  under the same name still reads as another one. */
async function filesOn(input: Locator): Promise<Held> {
  return input.evaluate(
    (el) => ({ doc: performance.timeOrigin, files: Array.from((el as HTMLInputElement).files ?? [], (file) => `${file.name}|${file.size}|${file.lastModified}`) }),
    undefined,
    { timeout: 3000 },
  );
}

/** Empty a file input when every file it holds is one of `ours`, and return what
 *  it held. One step in the page, so a file the user picks meanwhile is never the
 *  one taken off. */
async function clearIfOurs(input: Locator, ours: string[]): Promise<Held> {
  return input.evaluate(
    (node, known) => {
      const el = node as HTMLInputElement;
      const held = Array.from(el.files ?? [], (file) => `${file.name}|${file.size}|${file.lastModified}`);
      if (held.length && held.every((file) => known.includes(file))) {
        el.value = "";
        el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return { doc: performance.timeOrigin, files: held };
    },
    ours,
    { timeout: 3000 },
  );
}

/** Strike off the upload that a field showed, now that it is cleared or replaced.
 *  `held` is what the field held: that upload, or a file that had taken its place.
 *  Only this field's own records in this document count. Another field can show the same
 *  file, as a form that copies one field into the next does, and still hold it. */
function settleUpload(sent: SentCv[], frame: Frame, field: string, { doc, files }: Held): void {
  if (!files.length) return;
  const own = (cv: SentCv) => cv.frame === frame && cv.doc === doc && cv.field === field;
  const shown = sent.findLastIndex((cv) => own(cv) && files.includes(cv.file));
  const at = shown >= 0 ? shown : sent.findLastIndex((cv) => own(cv) && !!cv.file);
  if (at >= 0) sent.splice(at, 1);
}

/** The warning for a CV of an earlier try that may still be on the form, if there is one. */
export function earlierCvLeft(id: string): ApplyIssue[] {
  return SESSIONS.get(id)?.cvFiles?.length
    ? [{ level: "warn", code: "cv-may-remain", message: "career-ops added a CV to this form on an earlier try and could not confirm that it is gone. Check the résumé field on the real form before you submit." }]
    : [];
}

function cvIdentity(cvPath: string): string {
  try {
    return createHash("sha256").update(readFileSync(cvPath)).digest("hex");
  } catch {
    return cvPath;
  }
}

/** Whether a CV other than `cv` is still on the form: in a field of this frame that holds
 *  it, or in another copy of the form whose frame still shows the page that got it. */
async function anotherCvLeft(s: Session, frame: Frame, cv: string): Promise<boolean> {
  for (const sent of s.cvFiles ?? []) {
    if (sent.cv === cv || sent.frame.isDetached()) continue;
    if (sent.frame === frame) {
      const box = frame.locator(`[data-co-field="${cssAttr(sent.field)}"]`);
      if (!(await box.count().catch(() => 1))) continue;
      const held = await filesOn(box.first()).catch(() => null);
      // An upload that was never read back is any file there that is not this CV's.
      const isThisCv = (file: string) => s.cvFiles?.some((own) => own.cv === cv && own.frame === frame && own.field === sent.field && own.file === file);
      // A field that cannot be read may still have it.
      if (!held || held.files.some((file) => (sent.file ? file === sent.file : !isThisCv(file)))) return true;
      continue;
    }
    const doc = await sent.frame.locator(":root").first().evaluate(() => performance.timeOrigin, undefined, { timeout: 3000 }).catch(() => null);
    // A page that does not answer may still have it, and so may one that never did.
    if (doc === null ? !sent.frame.isDetached() : !sent.doc || doc === sent.doc) return true;
  }
  return false;
}

/** Take a CV this session attached on an earlier try off the form, for a try
 *  that attaches none. Otherwise the app says no CV is attached while the form
 *  still holds one. The file itself is matched, so a file the user chose stays.
 *  An employer's form can also take the upload and swap the input, or stop
 *  listing a field, so unless every upload is accounted for in the field it went
 *  to, the user is told to look. That includes one in another frame, which is not
 *  touched, and one in a page this frame has left. */
async function removeEarlierCv(s: Session, frame: Frame, fieldsMeta: ApplyField[], mayFill: () => Promise<boolean>): Promise<ApplyIssue[]> {
  if (!s.cvFiles?.length) return [];
  const ours = s.cvFiles.filter((cv) => cv.frame === frame).map((cv) => cv.file);
  let removed = false;
  for (const meta of fieldsMeta) {
    if (!isResumeField(meta)) continue;
    const input = frame.locator(`[data-co-field="${cssAttr(meta.id)}"]`).first();
    try {
      if (!(await mayFill())) break;
      const before = await clearIfOurs(input, ours);
      if (!before.files.some((file) => ours.includes(file))) {
        // Empty says nothing. A file here is the user's own, in place of ours.
        settleUpload(s.cvFiles, frame, meta.id, before);
      } else if (before.files.every((file) => ours.includes(file)) && !(await filesOn(input)).files.length) {
        // Clearing takes every file off, so a field with the user's file stays.
        settleUpload(s.cvFiles, frame, meta.id, before);
        removed = true;
      }
    } catch {
      /* not read or not cleared: its upload stays on the list */
    }
  }
  // An upload that was never read back ("") is never settled either.
  if (s.cvFiles.length) return earlierCvLeft(s.id);
  return removed
    ? [{ level: "warn", code: "cv-removed", message: "career-ops took off the CV it added to this form on an earlier try. Attach the right one yourself before you submit." }]
    : [];
}

/** The fields themselves, and what became of an earlier CV. `mayFill` is asked before
 *  each one: false leaves it to the human. */
async function fillFields(
  s: Session,
  frame: Frame,
  answers: Record<string, string>,
  fieldsMeta: ApplyField[],
  mayFill: () => Promise<boolean>,
  cvPath?: string,
  cvUploadName?: string,
): Promise<{ steps: FillStep[]; cvIssues: ApplyIssue[] }> {
  const byId = new Map(fieldsMeta.map((f) => [f.id, f]));
  const steps: FillStep[] = [];
  const shoot = async () => {
    try {
      const buf = await s.page.screenshot({ type: "jpeg", quality: 38 });
      return `data:image/jpeg;base64,${buf.toString("base64")}`;
    } catch {
      return undefined;
    }
  };

  // 1) Attach the tailored CV to every résumé/CV file field (even with no text
  //    answer). The real <input type=file> was tagged data-co-field at extract
  //    time; setInputFiles works even when the ATS visually hides it behind a
  //    dropzone. Other file fields (cover letter, portfolio) are left to the user.
  let cvIssues: ApplyIssue[] = [];
  if (cvPath) {
    // The employer sees the uploaded file's name, so send cvUploadName when
    // given; the file on disk keeps its own name (#6399).
    const cvFile = cvUploadFile(cvPath, cvUploadName);
    const cv = cvIdentity(cvPath);
    for (const meta of fieldsMeta) {
      if (!isResumeField(meta)) continue;
      let ok = false;
      try {
        if (!(await mayFill())) throw new Error("not filled");
        const box = frame.locator(`[data-co-field="${cssAttr(meta.id)}"]`);
        // Nothing on the page is this box any more (restoreTags): nothing to wait for.
        if (await box.count()) {
          const input = box.first();
          const unread: Held = { doc: 0, files: [] };
          const replaced = await filesOn(input).catch(() => unread);
          const failure: unknown = await input.setInputFiles(cvFile).then(() => null, (error: unknown) => error ?? new Error("not attached"));
          ok = !failure;
          // "" records an upload the input does not show. A file under another
          // name is not the one sent here.
          const sent = typeof cvFile === "string" ? path.basename(cvFile) : cvFile.name;
          const now = await filesOn(input).catch(() => unread);
          const onForm = now.files.filter((file) => file.startsWith(`${sent}|`) && (ok || !replaced.files.includes(file)));
          // A call that failed may have attached the file all the same, and one that
          // timed out may still do so after this look.
          const landed = ok || onForm.length > 0;
          if (landed || now === unread || (failure as Error).name === "TimeoutError") {
            // The label may now become this name (askedAs).
            const { asked = [], agentAsked = [] } = SESSIONS.get(s.id) ?? {};
            for (const q of [...asked, ...agentAsked]) if (q.id === meta.id) q.file = cvUploadName || path.basename(cvPath);
            const uploads = (s.cvFiles ??= []);
            if (landed) settleUpload(uploads, frame, meta.id, replaced); // what the field held before is gone
            for (const file of onForm.length ? onForm : [""]) uploads.push({ frame, doc: now.doc || replaced.doc, field: meta.id, file, cv });
          }
        }
      } catch {
        // A replaced/missing resume control does not identify another upload.
        // The first file input may be a cover letter or portfolio: leave it for
        // the user rather than attach the CV to an unrelated field.
        ok = false;
      }
      steps.push({ fieldId: meta.id, label: `${meta.label || "Resume"} (CV attached)`, ok, thumb: await shoot() });
    }
    if (await anotherCvLeft(s, frame, cv)) cvIssues = earlierCvLeft(s.id);
  } else {
    cvIssues = await removeEarlierCv(s, frame, fieldsMeta, mayFill);
  }

  for (const [fid, raw] of Object.entries(answers)) {
    const meta = byId.get(fid);
    const value = (raw ?? "").toString();
    if (!meta || value === "") continue;
    if (meta.type === "file") continue; // handled above (CV) — never auto-fill other uploads
    // Defense-in-depth: NEVER auto-tick a legal consent/agreement checkbox — the
    // human must affirmatively accept. (The planner already flags these
    // needs_confirmation; this guarantees it even if it slips.)
    if (meta.type === "checkbox" && isConsentLabel(meta.label)) {
      steps.push({ fieldId: fid, label: `${meta.label} — you confirm`, ok: false, thumb: undefined });
      continue;
    }
    // Nothing on the page asks this any more (restoreTags): nothing to wait for. Only
    // asked while the page may be filled: one that has moved on may never answer.
    if (!(await mayFill()) || !(await frame.locator(`[data-co-field="${cssAttr(fid)}"]`).count().catch(() => 0))) {
      steps.push({ fieldId: fid, label: meta.label, ok: false, thumb: undefined });
      continue;
    }
    let ok = false;
    let gaveUp = false;
    try {
      const loc = frame.locator(`[data-co-field="${cssAttr(fid)}"]`).first();
      if (meta.combobox) {
        // react-select: open, type to filter, CLICK the matching option. We never
        // press Enter — in a form, Enter can submit. Clicking an option can't.
        await loc.scrollIntoViewIfNeeded().catch(() => {});
        await loc.click();
        await s.page.waitForTimeout(150);
        // No line breaks reach the keyboard: an Enter in a form can submit it.
        const typed = String(value).replace(/[\r\n]+/g, " ");
        await loc.pressSequentially(typed, { delay: 15 }).catch(async () => {
          await s.page.keyboard.insertText(typed);
        });
        await s.page.waitForTimeout(300);
        const menu = '.select__menu .select__option, .select__menu-list [role="option"], [class*="menu" i] [role="option"]';
        const options = frame.locator(menu);
        const pick = pickComboboxOption(await options.allInnerTexts(), value);
        if (pick >= 0) {
          await options.nth(pick).click();
        } else {
          // No exact or single whole-word option: Escape closes the menu and the
          // field is left for the person. Never Enter, never submit.
          await s.page.keyboard.press("Escape").catch(() => {});
          gaveUp = true;
        }
      } else if (meta.type === "select") {
        await loc.selectOption({ label: value }).catch(async () => {
          await loc.selectOption(value);
        });
      } else if (meta.type === "checkbox" && meta.options?.length) {
        const wanted = checkboxSelections(value, meta.options);
        const boxes = frame.locator(`[data-co-field="${cssAttr(fid)}"]`);
        const count = await boxes.count();
        let checked = 0;
        let missed = 0;
        for (let i = 0; i < count; i++) {
          const box = boxes.nth(i);
          const opt = (await box.getAttribute("data-co-option")) || "";
          // A consent option keeps its own words, or the mark set when a shared
          // consent label was replaced by the control's value. The group title
          // does not make the whole group consent. Leave the box untouched.
          if (isConsentLabel(opt) || (await box.getAttribute("data-co-consent")) === "1") continue;
          const want = checkboxOptionWanted(wanted, opt);
          const did = await confirmCheckbox(
            (state, opts) => box.setChecked(state, opts),
            (opts) => box.isChecked(opts),
            want,
          );
          if (!did) missed += 1;
          else if (want) checked += 1;
        }
        const actionable = wanted.filter((opt) => !isConsentLabel(opt));
        gaveUp = missed > 0 || checked !== actionable.length || actionable.length !== wanted.length;
      } else if (meta.type === "checkbox") {
        const want = ["true", "1", "yes", "on", "checked"].includes(value.toLowerCase());
        let done = false;
        try {
          await loc.setChecked(want, { timeout: 3000 });
          done = true;
        } catch {
          // custom-styled checkbox with a hidden real <input> → click its label
          // (native toggle + React onChange) or force as a last resort.
          if ((await loc.isChecked().catch(() => false)) === want) {
            done = true;
          } else {
            const cid = await loc.getAttribute("id").catch(() => null);
            const lab = cid ? frame.locator(`label[for="${cssAttr(cid)}"]`).first() : null;
            if (lab && (await lab.count())) {
              await lab.click().catch(() => {});
              done = true;
            } else {
              try {
                await loc.check({ force: true });
                done = true;
              } catch {
                /* leave for the user */
              }
            }
          }
        }
        gaveUp = !done;
      } else if (meta.type === "radio") {
        const r = frame.locator(`[data-co-field="${cssAttr(fid)}"][data-co-option="${cssAttr(value)}"]`).first();
        await r.check({ timeout: 3000 }).catch(async () => {
          await r.check({ force: true }).catch(async () => {
            const rid = await r.getAttribute("id").catch(() => null);
            if (rid) await frame.locator(`label[for="${cssAttr(rid)}"]`).first().click().catch(() => { gaveUp = true; });
            else gaveUp = true;
          });
        });
      } else {
        const liveType = ((await loc.getAttribute("type").catch(() => "")) || "").toLowerCase();
        if (liveType === "password") continue;
        const current = (await loc.inputValue().catch(() => "")).trim();
        // Remember only values this session wrote, without surrounding spaces.
        // The live value is trimmed too, so a padded answer still matches on
        // the next run and a dashboard correction can replace it. A different
        // value already on the form was typed there, so a later run leaves it.
        const answer = value.trim();
        const remembered = s.written?.get(fid);
        if (answer && (!current || current === remembered)) {
          if (current !== answer) await loc.fill(answer);
          (s.written ??= new Map()).set(fid, answer);
        }
      }
      ok = !gaveUp;
    } catch {
      ok = false;
    }
    steps.push({ fieldId: fid, label: meta.label, ok, thumb: await shoot() });
  }
  return { steps, cvIssues };
}

/** `takenOver` says whether another fill has started on the page since. */
type FillResult = { steps: FillStep[]; navigated: boolean; movedNow: boolean; issues: ApplyIssue[]; takenOver?: () => boolean };

/** The answer to a fill of a page that an earlier one left blocked, and that does not
 *  answer. Null when the page can be filled. */
export async function heldFill(id: string): Promise<FillResult | null> {
  const s = SESSIONS.get(id);
  if (!s || !(await stillHeld(s.page))) return null;
  return { steps: [], navigated: !!s.moved, movedNow: false, issues: [...(s.moved ? [fillIssue("page-moved")] : []), fillIssue("submit-held")] };
}

/** Fill the real form with verified answers, screenshotting after each field.
 *  Attaches the tailored CV PDF to résumé/CV file fields (cvPath). NEVER clicks a
 *  submit/apply control — only fills/selects/checks/attaches. A form can submit
 *  itself once it has its answers, so the page's own submission is blocked from
 *  before the first field until the page is quiet again (armSubmitBlock lists what
 *  that leaves). */
export async function fillSession(
  id: string,
  answers: Record<string, string>,
  fieldsMeta: ApplyField[],
  cvPath?: string,
  cvUploadName?: string,
  /** Answers to compare at read-back. Defaults to the map this call typed. */
  readbackAnswers?: Record<string, string>,
  /** Run once this fill has the page, right before its first field. False: the page is
   *  not to be filled. */
  prepare?: () => Promise<boolean>,
): Promise<FillResult> {
  const s = SESSIONS.get(id);
  if (!s) throw new Error("apply session not found (it may have expired)");
  // Said on every way out before the clean-up: the page drops the warning it showed.
  const aboutEarlierCv = () => (cvPath ? [] : earlierCvLeft(id));
  const aboutMove = () => (s.moved ? [fillIssue("page-moved")] : []);
  // One fill or drive at a time on this page: the first to finish would take the
  // block off under the other.
  // An AI drive that is just ending can find the form in another frame. This fill keeps
  // to its own, and stops then.
  const { frame } = s;
  const run = await takeDrive(s.page, frame);
  // The earlier one may have left a page that no longer answers.
  const held = await heldFill(id);
  if (held) return { ...held, issues: [...held.issues, ...aboutEarlierCv()] };
  let ready = run.ended;
  const wall: ApplyIssue[] = [];
  try {
    if (!ready && (!prepare || await prepare())) {
      // Closed meanwhile, by the refusal of an earlier fill or because it expired.
      if (SESSIONS.get(id) !== s) throw new Error("apply session not found (it may have expired)");
      ready = !formHasPassword({ title: s.title, url: s.url, fields: fieldsMeta }) && !(await pageHasPassword(s.page));
      if (!ready) wall.push({ level: "block", code: "login-wall", message: LOGIN_WALL_MESSAGE });
    }
  } finally {
    if (!ready) await endDrive(s.page, run);
  }
  if (!ready) return { steps: [], navigated: !!s.moved, movedNow: false, issues: [...wall, ...aboutEarlierCv(), ...aboutMove()] };
  // Belt-and-suspenders: if the page moves on during the fill, something may have
  // been submitted after all. The URL path shows it, or the document, which is a
  // new one even when the form posts back to its own address. We report it so the
  // caller can flag it instead of silently "succeeding". `moved` keeps it for
  // every later fill, by the AI too: the application may still have been sent.
  // `navigated` is that memory, `movedNow` is about this fill alone.
  const watch = watchFrame(s.page, frame);
  let finished = () => {};
  run.acting = new Promise<void>((resolve) => { finished = resolve; });
  let blockable = true;
  // Before every field: a page that rewrites itself with document.open() loses the
  // block's listeners. False leaves the rest of the form alone. A new document has
  // none of these fields, and each would wait out its timeout.
  const mayFill = async () => {
    if (run.ended || !blockable || watch.replaced || s.frame !== frame) return false;
    blockable = await frame.evaluate(armSubmitBlock, null).then(() => true, () => false);
    return blockable && !run.ended && !watch.replaced && s.frame === frame;
  };
  let steps: FillStep[];
  let cvIssues: ApplyIssue[];
  let late = 0;
  let readback: ApplyIssue[] = [];
  try {
    try {
      ({ steps, cvIssues } = await fillFields(s, frame, answers, fieldsMeta, mayFill, cvPath, cvUploadName));
      // The settling time runs from the end of the last field, not from its start.
      if (steps.length || cvIssues.length) await mayFill();
    } finally {
      // The human submits from this page next, so the block never outlives the fill,
      // unless the page is still trying to submit.
      finished();
      late = await endDrive(s.page, run);
    }
    // Read the real form back: did every answer actually land? any validation
    // error? — so we warn the user about silent divergence before the handoff.
    // A page that is still blocked is not opened, and it may never answer.
    if (!run.ended && !run.held && !watch.replaced) {
      readback = await verifyFill(frame, fieldsMeta, readbackAnswers ?? answers).catch(() => [
        { level: "warn" as const, code: "fill-unverified", message: "Couldn't read the form back, so it is not counted as pre-filled." },
      ] as ApplyIssue[]);
    }
  } finally {
    watch.stop();
  }
  // Only now: the page can also move while it is read.
  const movedNow = watch.moved;
  const navigated = (s.moved ||= movedNow);
  // A new document has none of the fields that were filled.
  const issues: ApplyIssue[] = [...cvIssues, ...(watch.replaced ? [] : readback), ...aboutMove()];
  // A page that moved could not be blocked because it was on its way out.
  if (!blockable && !movedNow) issues.push(fillIssue("submit-unblockable"));
  // Another fill started, perhaps only while this one read the form back: handing the
  // page over would end that one.
  const takenOver = () => run.ended || s.frame !== frame;
  if (takenOver()) issues.push(fillIssue("fill-ended"));
  if (run.held) issues.push(fillIssue("submit-held"));
  else if (late && !movedNow) issues.push(fillIssue("submit-stopped"));
  return { steps, navigated, movedNow, issues, takenOver };
}

/** Hand the real (now pre-filled) form to the HUMAN to review + submit. The
 *  window was kept OFF-SCREEN during fill, so bringToFront alone wouldn't make it
 *  visible — we reposition it on-screen via CDP first. We never submit. False when
 *  the form keeps trying to submit itself: it stays blocked, and off-screen. */
export async function handoffSession(id: string): Promise<boolean> {
  const s = SESSIONS.get(id);
  if (!s) throw new Error("apply session not found (it may have expired)");
  // A drive that is still running would act on the human's page and stop their
  // submit. A client that lost its stream can get here through a plain fill.
  return await handOver(s.page, async () => {
    try {
      const cdp = await s.context.newCDPSession(s.page);
      const { windowId } = (await cdp.send("Browser.getWindowForTarget")) as { windowId: number };
      await cdp.send("Browser.setWindowBounds", {
        windowId,
        bounds: { left: 80, top: 60, width: 1280, height: 920, windowState: "normal" },
      });
      await cdp.detach().catch(() => {});
    } catch {
      /* CDP unavailable → bringToFront still raises it */
    }
    await s.page.bringToFront().catch(() => {});
  });
}
