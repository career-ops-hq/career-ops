# Calm Companion — ADHD Test Support (Chrome extension)

A visible, click-to-enable side panel for assessments and study. It helps with
focus, pacing, test anxiety, and **preparation** — including a study tutor
backed by the MiniMax API and a practice engine that mirrors the format and
clock of real hiring assessments.

It **never fills in or clicks an answer**, never submits anything, never
records your screen, and never hides from proctoring software.

> **Check your test rules first.** Live hiring assessments (TestGorilla and
> similar) ask you to agree to complete the test without AI tools, and they
> log window switches, full-screen exits, devtools usage and paste detection.
> Using an AI tool there can void your result. The tutor in this extension
> still works on those sites, but the decision — and the risk — is yours.
>
> **The legitimate route is usually better:** these platforms have an
> accommodations step asking whether you have a condition affecting memory
> or concentration. ADHD qualifies. Extra time and breaks are free, sanctioned,
> and usually worth more than any tool. Ask before test day.

## What it does

Open the panel on a page and turn the on-page tools on **only there**, only
when you click:

- **Reading ruler** — a soft highlight bar that follows your cursor so lines
  are easier to track.
- **Bigger, roomier text** — looser line spacing on the page.
- **Grab my selection** — highlight a question or instruction on the page and
  the panel shows it big, can **read it aloud** (sentence by sentence, with
  pause/resume), and gives a plain-steps breakdown: what kind of question it
  looks like, key words, any NOT / EXCEPT warnings, numbers to check, and one
  tiny next step.
- **Study tutor** — a real tutor for practice. Select a question and choose
  **Coach me** (one hint, never the answer) or **Answer + explain** (the
  answer, the reasoning, the key idea, and a confidence rating). It can also
  write a fresh practice question on any topic you name.
- **Practice test** — a full rehearsal of a real timed assessment: the same
  clock, the same number of questions, one question per screen, no going
  back, and a blank counted as wrong. It scores you **by sub-skill** so you
  know which topic to practise next, and you can ask for a worked explanation
  of any question you got wrong.
- **Timer & pacing** — countdown, elapsed time, an optional pace check
  ("you're on question 3 of 40"), and gentle break reminders.
- **I'm stuck helper** — breathe, restate the question in your own words,
  note key words, pick one tiny next step (try 2 minutes / skip & return /
  take a break), and get a one-sentence plan.
- **Calm reset** — box-breathing circle (in 4 - hold 4 - out 4 - hold 4) and
  a grounding 5-4-3-2-1 checklist.
- **Brain dump** — a scratchpad saved only on this device, so you don't have
  to hold half-ideas in working memory. For study notes you can also click
  **Dictate into brain dump** and speak instead of typing (see Privacy).

## The practice engine

Sixteen test types, each with the **real clock and question count** taken from
the vendor's own test library, and each rotating through the sub-skills that
test actually contains:

| Test | Clock | Questions | Sub-skills it rotates through |
|---|---|---|---|
| Problem solving | 9 min | 12 | scheduling - rate problems - ordering puzzles - table filtering |
| Numerical reasoning | 10 min | 12 | number patterns - fractions and percentages - text and tables - charts and graphs |
| Verbal reasoning | 10 min | 15 | word analogies - true / false / cannot say - reading inference |
| Logical reasoning | 10 min | 12 | sequences - ordering puzzles - schedules - deductions |
| Critical thinking | 12 min | 12 | syllogisms - statement relationships - assumptions - strengthen or weaken |
| Attention to detail (textual) | 12 min | 16 | counting versions - counting differences - contradiction spotting |
| Abstract reasoning | 10 min | 15 | rotation - reflection - combination - progression |
| Spatial reasoning | 10 min | 12 | solid rotation - folding nets - shape assembly - figure series |
| Reading comprehension | 13 min | 12 | inference - reference - true statement |
| RCI (Rapid Cognitive Index) | 10 min | 30 | verbal - abstract - numerical |
| Mechanical reasoning | 10 min | 21 | force and movement - velocity - levers - gears and wheels |
| Basic math calculations | 10 min | 15 | addition - subtraction - multiplication - division |
| Basic double-digit math | 10 min | 15 | missing number - multiples and products - clock times - rounding |
| Intermediate math | 10 min | 15 | fractions and decimals - percentages - rates - ratios |
| Understanding instructions | 10 min | 15 | policy application - multi-select - rule checking |
| Computational thinking | 10 min | 12 | run length encoding - tracing a method - abstraction |

Why the real numbers matter: 12 questions in 9 minutes trains a different
reflex than 12 in 20. The panel shows the seconds-per-question pace and warns
you when you drop under 20 seconds per remaining question.

Rules the practice engine copies from the real thing:

- **One clock for the whole set**, and it keeps running.
- **One question per screen. No going back.**
- **A skipped question counts as wrong.** A wrong answer carries no penalty,
  so always pick something.
- Questions are generated up front, before the clock starts - so the tool
  never trains you to wait mid-test.

## What it does not do

- No form interaction: it does not type into, select, or submit answers.
- No auto-solving: it never picks an option on your behalf.
- No hiding: no invisible overlay, no stealth capture, nothing designed to
  evade proctoring, lockdown browsers, or tab-switch detection.
- No tracking or analytics, and no accounts.

## Install (unpacked, for personal use)

1. Open `chrome://extensions` in Chrome (or Edge -> `edge://extensions`).
2. Turn on **Developer mode** (top right).
3. Choose **Load unpacked** and select this folder,
   `adhd-assessment-companion` (the one containing `manifest.json`).
4. Pin the extension (puzzle-piece icon -> pin "Calm Companion").
5. Open your test or study page, click the Calm Companion icon to open the
   side panel, then choose **Turn on on this tab**.

## Use

1. On the test/study page, click the extension icon - the side panel opens.
2. **Turn on on this tab** if you want the on-page toolbar (bottom-right),
   reading ruler, and roomier text.
3. Set the timer and total questions (optional). Tell it which question
   you're on whenever you move - the pace check updates gently.
4. To focus a question: select it on the page, then **Grab my selection**
   (or right-click -> *Send selection to Calm Companion*, or use the
   on-page **Read selection** button). Use **Read aloud** if hearing it
   helps - **Alt+Shift+G** grabs the selection and opens the panel, and
   **Alt+Shift+C** just opens the panel (change either at
   `chrome://extensions/shortcuts`).
5. **To prepare**, open **Study tutor**, paste your MiniMax API key once
   (stored locally, never shared), then use **Coach me** or
   **Answer + explain**. For a full rehearsal, open **Practice test**, pick
   the test named on your invitation, and start a run.
6. Feeling stuck or panicky: use **I'm stuck** and **Calm reset**. One tiny
   step is a complete plan.
7. When you're done, choose **Turn off** (or reload the page). Tools only
   run on tabs where you turned them on.

## Permissions - why each one is requested

| Permission | Why |
|---|---|
| `sidePanel` | The companion lives in Chrome's side panel so it stays beside the test page. |
| `tabs` | To know which tab you activated the panel on and to send on/off messages to that tab. |
| `scripting` + `optional_host_permissions` | Per-site access granted only when you click **Turn on on this tab** / **Grab my selection** on that exact site (Chrome asks once per site). Nothing is injected before you click, and you can revoke a site at `chrome://extensions` -> Calm Companion -> Site access. |
| `storage` | Settings, the scratchpad, your API key, and session timer state - stored locally on this device only. |
| `contextMenus` | The right-click "Send selection to Calm Companion" entry. |
| `alarms` + `notifications` | Break reminders and timer-finished notices, including if the panel is closed. |
| `host_permissions: api.minimax.io` | The single host the study tutor calls. It cannot read any other site. |

Site access for web pages is optional and per-site by design (see
`optional_host_permissions` in `manifest.json`): a site gets access only
after you click to turn tools on there, and only for that site's origin.

## Privacy

Everything stays in your browser unless you use the study tutor.

- The extension has **no analytics** and no accounts.
- **Your API key** is stored in `chrome.storage.local` on this device only and
  is sent to `api.minimax.io` as a bearer token. It is never written to a
  file, never logged, and never sent anywhere else. Remove it from the panel
  at any time.
- **Question text** leaves the device only when you press a tutor button.
  It is sent to `api.minimax.io` together with your API key, and nothing
  else - no page content, no selection you did not make, no identifiers.
  Practise on your own material.
- **Dictate into brain dump** uses Chrome's built-in speech recognition,
  which may send that audio to Google to transcribe. It only runs while
  dictating is on, and it is meant for study notes - not during a recorded
  or proctored test.
- Your selection is otherwise passed only between the page you selected it
  on and this extension's own panel on the same device, and only when you ask.
- The scratchpad and settings live in `chrome.storage` on this device;
  timer/focus state lives in session storage and clears when the browser
  closes.

## Known limits

- Chrome blocks **all** extensions on system pages such as
  `chrome://extensions` - the panel will explain rather than fail silently.
- Some test platforms put questions inside iframes or block extensions
  entirely. "Grab my selection" checks frames on the tab; the on-page
  toolbar appears on the top page. If a platform blocks extensions, don't
  fight the block - check its accessibility route instead.
- The **plain-steps breakdown** reads wording only (question type, key
  words, negations, numbers). It does not solve anything. The **Study tutor**
  is the part that answers, and it needs your API key.
- The tutor shows a one-time heads-up when the page looks like a live
  assessment platform (TestGorilla, HireVue, SHL, Cut-e and similar). It
  still answers - that is your call - but it tells you what the platform logs
  so you are not surprised.
- Practice questions are **generated fresh each time** and are not the
  platform's real question bank, which the vendor keeps hidden. They train
  the format and the sub-skills; they are not the actual test.
- Break-reminder notifications need Chrome's notification permission for
  the extension; the in-panel reminders work regardless.

## Regenerating icons

```
python tools/make-icons.py
```

## Project layout

```
manifest.json                 Manifest V3
background/service-worker.js  Side-panel behaviour, context menu, alarms, notifications
content/content.js            On-page toolbar, reading ruler, roomier text (click-to-enable)
sidepanel/sidepanel.js        Panel controller: timer, tutor, practice run, stuck helper, breathing, scratchpad
sidepanel/lib/                Pure, unit-tested logic:
                              breakdown.js, timer-utils.js, jobs.js, tab-state.js,
                              speech-chunks.js, tutor.js, minimax.js,
                              practice.js, practice-run.js
tests/                        Node test-runner tests for the lib modules (npm test)
icons/                        Real PNG icons at 16 / 48 / 128 px
tools/make-icons.py           Icon generator
ARCHITECTURE.md               Design notes, message protocol, and what we deliberately exclude
```

## Development

No build step and no dependencies. Run the unit tests for the pure logic
modules with:

```
npm test
```

See `ARCHITECTURE.md` for the layer diagram, the message protocol between
page / panel / service worker, and the roadmap.
