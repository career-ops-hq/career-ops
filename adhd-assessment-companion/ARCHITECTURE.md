# Architecture — Calm Companion

This document records what we learned from Cluely-like open-source repos,
what we adopted, what we adapted differently, and what we deliberately
exclude. No code was copied from those projects (several carry restrictive
or unclear licences for that); only architectural patterns were studied.

## Repos examined (shallow clones, read-only, Dec 2026)

| Repo | Stars* | Stack (observed) | Notable structure |
|---|---|---|---|
| `ibttf/interview-coder` | ~4,440 | Electron (original) | Repo now hosts releases only — no source to study. No licence listed. |
| `Prat011/free-cluely` | ~1,729 | Electron + TypeScript + React/Vite | `electron/` helpers: `WindowHelper`, `ScreenshotHelper`, `ProcessingHelper`, `LLMHelper`, `ipcHandlers`, typed `preload.ts` bridge (`ElectronAPI` interface), `shortcuts.ts` |
| `Natively-AI-assistant/natively-cluely-ai-assistant` | ~3,511 | Electron + TypeScript monorepo | Evolved form of the above: `electron/{audio,llm,rag,intelligence,context-intelligence,db,services}`, `SessionTracker`, `SettingsWindowHelper`, worker script, tests + benchmarks |
| `Blueturboguy07/cue` | ~1,580 | Electron (plain JS) | `main.js` coordinator + `src/` pipeline modules: `screen`, `vad`, `utterance-segmenter`, `stt`/`stt-streaming`, local Whisper runtime, context builders (`interview-context`, `profile-context`, `resume-context`), `llm`, `openai-compatible`, `settings-store-core`, `store`; tests via `node --test` |
| `TechyCSR/OpenCluely` | ~1,261 | Tauri v2 (Rust) + Svelte 5 | Rust backend split into `ai/` (provider router with failover), `stt/` (Whisper + VAD turn detection), `platform/` (trait-based capture/OCR/audio per OS), `config/` (settings + secrets), `skills/`, `pipeline.rs` orchestrator, `window_coordinator.rs`; frontend `stores/` + `windows/`; Tauri `capabilities/` permission files; `vitest` |

\* Star counts from GitHub search at time of research; treat as indicative.

Also found via search but not cloned: `iskandaryv/meetingly-ai` (Apache-2.0),
`shubhamshnd/Open-Cluely`. The same skeleton recurs: capture → transcribe /
extract → build context → model call → overlay UI.

## The common pattern in those repos

1. **Capture layer** — screenshots and/or microphone + system audio
   (Electron `desktopCapturer`, OS audio APIs), often continuously.
2. **Perception layer** — OCR (Tesseract / Windows OCR) and speech-to-text
   (Whisper local or cloud STT), with VAD and utterance segmentation so
   only speech turns are sent onward.
3. **Context builders** — profile/resume/meeting memory assembled into a
   prompt; history capped and trimmed.
4. **Model layer** — provider abstraction (their own key / local Ollama /
   cloud), streaming responses, failover between providers, cancellation
   via `AbortController` when a new request supersedes the old one.
5. **Presentation layer** — a separate always-on-top overlay window,
   global hotkeys, and a narrow typed bridge (`preload`) between the
   privileged main process and the renderer UI.
6. **Settings/state** — a settings store core kept separate from any one
   UI, secrets kept out of the renderer where possible.

## What we adopted (and where it lives now)

| Pattern from those repos | Our version |
|---|---|
| Helper/module separation instead of one giant coordinator file (free-cluely `*Helper.ts`, cue `src/*.js`, OpenCluely `pipeline.rs` + traits) | Pure logic extracted to `sidepanel/lib/breakdown.js` and `sidepanel/lib/timer-utils.js`. `sidepanel.js` is now a DOM/storage controller only. |
| Pure "core" modules + unit tests (cue `settings-store-core.js` + `node --test`; OpenCluely `vitest`) | `tests/*.test.mjs` with Node's built-in test runner — no dependencies, no build step. Run: `npm test` (15 tests). |
| Narrow, typed bridge between privileged and UI layers (free-cluely `preload.ts` `ElectronAPI`) | Chrome-equivalent message protocol (below). The service worker stays the only place that creates context menus, alarms, and notifications. |
| Cancellation of superseded work (`ProcessingHelper` AbortControllers) | Read-aloud cancels prior speech before starting; latest selection wins for focus text. (See roadmap for a full job-token.) |
| Least-privilege capability files (OpenCluely Tauri `capabilities/`) | Implemented in v0.2.0: `<all_urls>` replaced by `optional_host_permissions`, granted per-site (exact origin) when the user clicks “Turn on on this tab” / “Grab my selection”, and revocable per site in `chrome://extensions`. |
| Platform trait abstraction (OpenCluely `platform::traits`: capture/OCR/audio behind interfaces) | Capability detection at the edges: feature-check `speechSynthesis`, side-panel availability, and scripting failures surface a human explanation instead of a silent crash. |

## What we adapted differently

- **Capture:** those repos capture the screen/audio continuously. We do
  the opposite: a *selection-first* model. The only page text used is text
  the user explicitly selects (or sends via right-click / on-page button),
  read across all frames of the tab they enabled tools on. Rationale:
  privacy, and the text layer is more reliable than OCR for real
  questions.
- **Model layer:** no LLM at all. The “breakdown” is local rules over
  wording (question type, key words, negations, numbers). If a future
  *study-only* tutor mode is added, it should follow their provider-router
  shape (local-first / bring-your-own-key, failover, capped history) and
  only ever receive text the user selected in study mode.
- **Presentation:** no OS overlay window or global hotkeys. The Chrome
  side panel *is* the presentation layer; on-page tools are a small
  visible toolbar injected per-tab on click.

## What we deliberately exclude

- Stealth/invisible operation, content-protection flags, or anything
  designed to hide from screen sharing or proctoring software.
- Live answer generation during tests, interviews, or meetings.
- Continuous screen capture, OCR of the whole screen, or system-audio /
  other-people recording during an assessment.
- Any interaction with answer inputs (typing, clicking, submitting).

## Current architecture

```
┌────────────────────────────── tab page ──────────────────────────────┐
│ content/content.js  (injected only on user click, per tab)           │
│  visible toolbar · reading ruler · bigger-text class                 │
│  └─ sends selected text ──────────────┐                               │
└───────────────────────────────────────┼───────────────────────────────┘
        tabs.sendMessage ◄──────────────┤  CALM_PING / CALM_TOGGLE_* /
        (side panel → page)             │  CALM_DISABLE
                                        ▼ runtime STORE_SELECTION
┌──────────────────────── side panel (presentation + controller) ──────┐
│ sidepanel/sidepanel.js — DOM wiring, timer state machine, breathing, │
│ stuck-helper flow; reads/writes chrome.storage                       │
│   ├─ lib/breakdown.js   pure: question kind, key terms, negations    │
│   ├─ lib/timer-utils.js pure: clock, remaining/elapsed, pace text    │
│   ├─ lib/jobs.js        latest-wins tokens for async work            │
│   ├─ lib/tab-state.js   per-tab off→starting→on→off state machine    │
│   └─ lib/speech-chunks.js sentence packing for chunked read-aloud    │
└──────┬───────────────────────────────────────────────┬───────────────┘
       │ chrome.alarms (break reminders)               │ chrome.storage
       ▼                                               ▼
┌──────────────────── service worker (coordinator) ────────────────────┐
│ background/service-worker.js                                         │
│  side-panel behaviour · context menu · selection hand-off + badge    │
│  keyboard commands (open / grab) · alarms → notifications            │
│  storage: local = settings + scratchpad                             │
│           session = timer + focus + per-tab tool state + pendingGrab │
└──────────────────────────────────────────────────────────────────────┘
```

### Message protocol

| From → To | Type | Payload | Purpose |
|---|---|---|---|
| Page → SW/panel | `STORE_SELECTION` | `{ text }` | User-selected text goes to focus-text + breakdown |
| Panel → Page | `CALM_PING` | — | Is the on-page toolbar present on this tab? |
| Panel → Page | `CALM_TOGGLE_READABILITY` | `{ enabled }` | Toggle roomier text |
| Panel → Page | `CALM_TOGGLE_RULER` | `{ enabled }` | Toggle reading ruler |
| Panel → Page | `CALM_DISABLE` | — | Remove all on-page tools |
| Panel → SW | `BREAK_NUDGE` | `{ title?, message? }` | Desktop notification (break / timer finished) |
| SW → Panel (session storage) | `pendingGrab` | `{ tabId, at }` | Keyboard grab found no readable selection (e.g. site permission not yet granted); panel retries on open and prompts if needed |
| Keyboard → SW | `commands` | `open-companion-panel` / `grab-selection-to-companion` | Alt+Shift+C opens panel; Alt+Shift+G grabs selection and opens panel |

State rules that matter (from the Chrome extension skill and the studied
repos' cancellation patterns):

- The service worker is ephemeral: **no state in SW globals** — timer and
  selection live in `chrome.storage.session`; settings/scratchpad in
  `chrome.storage.local`.
- On-page tools have a per-tab lifecycle: inject on click → ping to
  confirm → disable removes DOM, listeners, and the loaded-flag.
- Only the side panel (and, for the grab shortcut, the service worker)
  uses `scripting`/`tabs`, and only after the user grants per-site
  optional permission by clicking; the content script never touches
  answer controls.
- Async UI work is latest-wins: grab-selection and read-aloud carry job
  tokens (`lib/jobs.js`); a superseded job returns without rendering,
  speaking, or writing storage.

## Implemented in v0.2.0

1. **Per-site optional permissions** — `<all_urls>` replaced by
   `optional_host_permissions` (`http://*/*`, `https://*/*` templates),
   requested for the active tab's exact origin when the user clicks
   “Turn on on this tab” or “Grab my selection”. Cross-origin iframes
   without their own grant are skipped via a top-frame fallback.
2. **Job tokens for async work** — `lib/jobs.js` `JobTracker` guards
   grab-selection and read-aloud; newer selections/speech supersede older
   in-flight jobs (the Chrome analogue of their `AbortController` pattern).
3. **Per-tab tool state machine** — `lib/tab-state.js`, persisted in
   session storage as `ccTabTools` (`off → starting → on → off`), guards
   double-enable; the service worker cleans entries on tab close.
4. **Sentence-chunked read-aloud** — `lib/speech-chunks.js` packs text
   into ≤240-char sentence chunks spoken one utterance at a time, with
   Pause/Resume/Stop controls.
5. **Keyboard shortcuts** — `commands` API: `Alt+Shift+C` opens the
   panel, `Alt+Shift+G` grabs the current selection and opens the panel
   (both customisable at `chrome://extensions/shortcuts`).
6. **Study dictation (opt-in, click-to-start)** — “Dictate into brain
   dump” uses the Web Speech API in the side panel with a visible
   recording state. Note Chrome may send this audio to Google for
   transcription; it is for study notes and must not be used during a
   recorded/proctored test. (An offscreen-document version with a local
   model remains a possible future replacement.)

## Remaining future ideas

- Per-origin grants for cross-origin assessment iframes (prompt once per
  iframe origin, only in study contexts).
- Voice picker + speaking-rate control for read-aloud, persisted in
  settings.
- A shared message-protocol module if a build step is ever introduced
  (today the small `CALM_*`/`STORE_SELECTION` set is duplicated by design
  between classic scripts).

---

## v0.3.0 — Study tutor and practice engine

Two features were added on top of the v0.2.0 focus/calm tool. Both use the
MiniMax API (`api.minimax.io`, OpenAI-compatible chat completions,
`MiniMax-M3`).

### Layer placement

```
sidepanel/lib/minimax.js       pure: build request, parse SSE, stream
sidepanel/lib/tutor.js         pure: prompts, reply parsing, assessment detection
sidepanel/lib/practice.js      pure: test-type table, set generation prompt, set parsing, scoring
sidepanel/lib/practice-run.js  pure: run state machine, clock, pace advice
sidepanel/sidepanel.js         rendering + network calls only
```

The panel calls the API directly. The service worker holds no state and makes
no network calls — it remains the coordinator for context menus, commands,
alarms and tab cleanup only.

### Why the API key lives in the panel

The key is stored in `chrome.storage.local` and read at call time. It is
never written to disk, never logged, and only ever sent to `api.minimax.io`.
`host_permissions` contains exactly that one host.

### The two tutor modes

| Mode | Behaviour |
|---|---|
| Coach | One next hint. The system prompt forbids stating the answer or naming the winning option. |
| Answer + explain | The answer first, then reasoning steps, a key idea, and a confidence rating. |

Both use a delimited plain-text reply format (`ANSWER:` / `NEXT STEP:` /
`REASONING:` / `KEY IDEA:` / `CONFIDENCE:`) rather than JSON, because a
reasoning model follows a labelled text format far more reliably.

### The practice engine

`practice.js` holds the test-type table as pure data. The clock and question
count per test come from TestGorilla's own cognitive library, and each type
carries the sub-skills that test actually contains. `buildPracticeSetPrompt`
passes the sub-skill list into the prompt and requires the model to tag each
question with one of them, so the generated set rotates the same way the real
test does.

`practice-run.js` is the run state machine:

- one absolute clock (`endsAt`) for the whole set, so closing the panel does
  not buy time;
- one question per screen, `index` only ever moves forward;
- a submitted question is locked — `answerCurrent` refuses a question number
  that is not the one on screen, which also makes a double-click harmless;
- a blank counts as wrong, matching the platform's rule.

Scoring groups by sub-skill so the summary can name the weakest topic rather
than only reporting a total. The tutor layer sits on top: any question the
user got wrong can be explained on demand.

### Generated up front, not during the run

The set is generated before the clock starts. Streaming questions while the
user is on the clock would train them to wait, which is exactly the reflex
that loses points under time pressure.

### Model quirks found while building this

- **The reasoning block contains a draft of the whole answer.** MiniMax-M3
  writes a full draft inside `<think>...</think>` before the real reply, so
  the token budget must cover both. At 4000 tokens a 12-question set was cut
  off mid-draft and parsed to zero questions; 12000 fixed it.
- **An unterminated `<think>` must be stripped to the end.** If the reply is
  truncated inside the reasoning block, the block never closes.
- **Duplicated questions.** The draft and the final reply can both contain the
  same question number. The parser keeps the later version, because that is
  the one the model settled on.
- **A long format spec degrades accuracy.** The tutor's system prompt was
  making the model miss a simple arithmetic question. Measured against a
  known question at four temperatures, the clean short prompt was right every
  time; the verbose one was not.

### The boundary, and why it is a warning rather than a block

The extension does not build detection evasion or answer injection. It does
not type into, select, or submit an answer field, and it never picks an
option on the user's behalf.

On a detected live assessment platform (TestGorilla, HireVue, SHL, Cut-e and
similar) the tutor shows a one-time heads-up naming what the platform logs —
window switches, full-screen exits, devtools usage, paste detection — and
then answers anyway. The user asked for an answering engine; they get one,
with the facts in front of them.

The sanctioned alternative is the accommodations step in the assessment's own
welcome flow, which asks whether the candidate has a condition affecting
memory or concentration. ADHD qualifies, and extended time is worth more
than any tool.
