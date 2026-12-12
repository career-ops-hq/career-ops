import { breakdownText, keyTermsOf } from './lib/breakdown.js';
import { JobTracker } from './lib/jobs.js';
import { streamChat } from './lib/minimax.js';
import { splitSentences } from './lib/speech-chunks.js';
import { canStartEnable, nextTabToolState, TAB_TOOL_STATES } from './lib/tab-state.js';
import { formatClock, paceMessageText, timerNumbers } from './lib/timer-utils.js';
import {
  buildExplanationMessages,
  buildTutorMessages,
  detectAssessmentContext,
  parseExplanationReply,
  parseTutorReply,
  splitQuestionAndOptions,
  TUTOR_MODES
} from './lib/tutor.js';
import {
  buildPracticeSetPrompt,
  parsePracticeSet,
  scorePractice,
  summariseRun,
  testTypeById,
  TEST_TYPES
} from './lib/practice.js';
import {
  answerCurrent,
  createRun,
  currentQuestion,
  finishRun,
  isOutOfTime,
  paceAdvice,
  remainingMs,
  runProgress,
  skipCurrent
} from './lib/practice-run.js';

const $ = (id) => document.getElementById(id);

const els = {
  statusPill: $('statusPill'),
  globalStatus: $('globalStatus'),
  enableBtn: $('enableBtn'),
  disableBtn: $('disableBtn'),
  readabilityToggle: $('readabilityToggle'),
  rulerToggle: $('rulerToggle'),
  totalMinutesInput: $('totalMinutesInput'),
  totalQuestionsInput: $('totalQuestionsInput'),
  currentQuestionInput: $('currentQuestionInput'),
  breakEverySelect: $('breakEverySelect'),
  timerDisplay: $('timerDisplay'),
  elapsedDisplay: $('elapsedDisplay'),
  paceMessage: $('paceMessage'),
  startPauseBtn: $('startPauseBtn'),
  resetTimerBtn: $('resetTimerBtn'),
  breakBox: $('breakBox'),
  tookBreakBtn: $('tookBreakBtn'),
  grabSelectionBtn: $('grabSelectionBtn'),
  readAloudBtn: $('readAloudBtn'),
  pauseReadingBtn: $('pauseReadingBtn'),
  stopReadingBtn: $('stopReadingBtn'),
  focusTextDisplay: $('focusTextDisplay'),
  breakdownBox: $('breakdownBox'),
  breakdownList: $('breakdownList'),
  tutorCoachBtn: $('tutorCoachBtn'),
  tutorAnswerBtn: $('tutorAnswerBtn'),
  tutorDrillBtn: $('tutorDrillBtn'),
  tutorContextInput: $('tutorContextInput'),
  tutorPracticeInput: $('tutorPracticeInput'),
  tutorOutputBox: $('tutorOutputBox'),
  tutorOutputTitle: $('tutorOutputTitle'),
  tutorAnswerText: $('tutorAnswerText'),
  tutorReasoningList: $('tutorReasoningList'),
  tutorKeyIdea: $('tutorKeyIdea'),
  tutorCaveat: $('tutorCaveat'),
  tutorConfidence: $('tutorConfidence'),
  tutorStatus: $('tutorStatus'),
  tutorWarningBox: $('tutorWarningBox'),
  tutorApiKeyInput: $('tutorApiKeyInput'),
  tutorSaveKeyBtn: $('tutorSaveKeyBtn'),
  tutorForgetKeyBtn: $('tutorForgetKeyBtn'),
  tutorKeyStatus: $('tutorKeyStatus'),
  practiceTypeSelect: $('practiceTypeSelect'),
  practiceTypeBlurb: $('practiceTypeBlurb'),
  practiceStartBtn: $('practiceStartBtn'),
  practiceStatus: $('practiceStatus'),
  practiceRunBox: $('practiceRunBox'),
  practiceProgressLabel: $('practiceProgressLabel'),
  practiceClock: $('practiceClock'),
  practicePace: $('practicePace'),
  practiceStem: $('practiceStem'),
  practiceOptions: $('practiceOptions'),
  practiceResultsBox: $('practiceResultsBox'),
  practiceSummary: $('practiceSummary'),
  practiceWeakList: $('practiceWeakList'),
  practiceReviewList: $('practiceReviewList'),
  stuckBtn: $('stuckBtn'),
  stuckPanel: $('stuckPanel'),
  breatheFromStuckBtn: $('breatheFromStuckBtn'),
  restateInput: $('restateInput'),
  keyWordsInput: $('keyWordsInput'),
  makePlanBtn: $('makePlanBtn'),
  stuckPlanOutput: $('stuckPlanOutput'),
  breathCircle: $('breathCircle'),
  breathPhase: $('breathPhase'),
  breathCycles: $('breathCycles'),
  breathBtn: $('breathBtn'),
  scratchpad: $('scratchpad'),
  dictateBtn: $('dictateBtn'),
  clearScratchBtn: $('clearScratchBtn')
};

const MAX_SELECTION_CHARS = 4000;

// Latest-wins tokens: a newer grab/read-aloud supersedes older async work.
const selectionJobs = new JobTracker();
const speechJobs = new JobTracker();

async function getTabToolStates() {
  const stored = await chrome.storage.session.get('ccTabTools');
  return stored.ccTabTools && typeof stored.ccTabTools === 'object' ? stored.ccTabTools : {};
}

async function setTabToolState(tabId, event) {
  const tools = await getTabToolStates();
  const entry = tools[String(tabId)] || { state: 'off', updatedAt: 0 };
  tools[String(tabId)] = {
    state: nextTabToolState(entry.state, event),
    updatedAt: Date.now()
  };
  await chrome.storage.session.set({ ccTabTools: tools });
  return tools[String(tabId)].state;
}

async function getTabToolState(tabId) {
  const tools = await getTabToolStates();
  const entry = tools[String(tabId)];
  return entry && TAB_TOOL_STATES.includes(entry.state) ? entry.state : 'off';
}

function originPatternForTab(tab) {
  if (!tab || typeof tab.url !== 'string') return null;
  try {
    const url = new URL(tab.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return `${url.origin}/*`;
  } catch (error) {
    console.error('Calm Companion: could not parse tab URL', error);
    return null;
  }
}

async function ensureSitePermission(tab) {
  const pattern = originPatternForTab(tab);
  if (!pattern) {
    throw new Error('Chrome blocks extensions on system pages like chrome:// — try this on a normal http/https test or study page.');
  }
  const has = await chrome.permissions.contains({ permissions: ['scripting'], origins: [pattern] });
  if (has) return pattern;
  let granted = false;
  try {
    granted = await chrome.permissions.request({ permissions: ['scripting'], origins: [pattern] });
  } catch (error) {
    console.error('Calm Companion: site permission request failed', error);
    throw new Error('Site access is not granted yet for this site. Click “Turn on on this tab” (or “Grab my selection”) so Chrome can ask you to allow access for this exact site.');
  }
  if (!granted) {
    throw new Error('Site access was declined. Calm Companion only asks for access on the exact site you click, to show its toolbar and read text you select. Allow it and try again.');
  }
  return pattern;
}

function showStatus(message, kind) {
  els.globalStatus.textContent = message || '';
  els.globalStatus.dataset.kind = kind || '';
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs.length > 0 ? tabs[0] : null;
}

function setPageStatus(isOn) {
  els.statusPill.dataset.state = isOn ? 'on' : 'off';
  els.statusPill.textContent = isOn ? 'Tools on — on this tab' : 'Tools off on this page';
}

async function updatePageStatus() {
  const tab = await getActiveTab();
  if (!tab || typeof tab.id !== 'number') {
    setPageStatus(false);
    return;
  }
  let present = false;
  try {
    const response = await chrome.tabs.sendMessage(tab.id, { type: 'CALM_PING' });
    present = Boolean(response && response.present);
  } catch (error) {
    present = false;
  }
  setPageStatus(present);
  // Keep the persisted per-tab state in step, without ever disturbing a
  // tab that is mid-enable ('starting' is preserved by the state machine).
  try {
    await setTabToolState(tab.id, present ? 'ping-present' : 'ping-absent');
  } catch (error) {
    console.error('Calm Companion: could not sync tab tool state', error);
  }
}

async function sendToPage(message) {
  const tab = await getActiveTab();
  if (!tab || typeof tab.id !== 'number') {
    throw new Error('No active tab found. Click the test or study page first, then open this panel again.');
  }
  return chrome.tabs.sendMessage(tab.id, message);
}

async function enableOnPage() {
  const tab = await getActiveTab();
  if (!tab || typeof tab.id !== 'number') {
    throw new Error('No active tab found. Click the test or study page first, then open this panel again.');
  }
  const current = await getTabToolState(tab.id);
  if (!canStartEnable(current)) {
    showStatus('Tools are already turning on for this tab — give it a second.');
    return;
  }
  await setTabToolState(tab.id, 'enable-start');
  try {
    await ensureSitePermission(tab);
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content/content.js']
    });
    await sendToPage({ type: 'CALM_TOGGLE_READABILITY', enabled: els.readabilityToggle.checked });
    await sendToPage({ type: 'CALM_TOGGLE_RULER', enabled: els.rulerToggle.checked });
    await setTabToolState(tab.id, 'enable-success');
  } catch (error) {
    await setTabToolState(tab.id, 'enable-failure');
    throw error;
  }
  setPageStatus(true);
  showStatus('On-page tools are on for this tab. A small toolbar sits at the bottom-right of the page.');
}

async function disableOnPage() {
  try {
    await sendToPage({ type: 'CALM_DISABLE' });
  } catch (error) {
    console.error('Calm Companion: page tools were not responsive when disabling', error);
  }
  const tab = await getActiveTab();
  if (tab && typeof tab.id === 'number') {
    try {
      await setTabToolState(tab.id, 'disable');
    } catch (error) {
      console.error('Calm Companion: could not record tab disable', error);
    }
  }
  setPageStatus(false);
  showStatus('On-page tools are off for this tab.');
}

function renderFocusText(clean) {
  els.focusTextDisplay.textContent = clean;

  const steps = breakdownText(clean);
  els.breakdownList.replaceChildren();
  for (const step of steps) {
    const item = document.createElement('li');
    item.textContent = step;
    els.breakdownList.appendChild(item);
  }
  els.breakdownBox.hidden = steps.length === 0;

  const terms = keyTermsOf(clean.replace(/\s+/g, ' '));
  if (terms.length > 0 && !els.keyWordsInput.value.trim()) {
    els.keyWordsInput.value = terms.join(', ');
  }
}

function setFocusText(text) {
  // Any async grab already in flight is now stale and must not overwrite
  // this newer selection when it resolves.
  selectionJobs.begin();
  const clean = String(text || '').trim().slice(0, MAX_SELECTION_CHARS);
  if (!clean) return;
  renderFocusText(clean);
}

async function grabSelectionFromPage() {
  const tab = await getActiveTab();
  if (!tab || typeof tab.id !== 'number') {
    throw new Error('No active tab found. Click the test or study page first, then try again.');
  }
  const job = selectionJobs.begin();
  await ensureSitePermission(tab);
  if (!selectionJobs.isLatest(job)) return;

  const readSelection = () => {
    const selection = window.getSelection();
    return selection ? selection.toString() : '';
  };
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: readSelection
    });
  } catch (error) {
    console.error('Calm Companion: all-frames selection read failed, trying top frame only', error);
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: readSelection
    });
  }
  if (!selectionJobs.isLatest(job)) return;

  const parts = [];
  for (const result of results || []) {
    const value = typeof result.result === 'string' ? result.result.trim() : '';
    if (value) parts.push(value);
  }
  const combined = parts.join('\n').slice(0, MAX_SELECTION_CHARS);
  if (!combined) {
    showStatus('No selection found yet. Highlight a question or instruction on the page, then grab it again.', 'error');
    return;
  }
  renderFocusText(combined);
  if (!selectionJobs.isLatest(job)) return;
  await chrome.storage.session.set({ lastFocusText: combined, ccFocusSourceUrl: tab.url || '' });
  if (!selectionJobs.isLatest(job)) return;
  showStatus('Selection grabbed. It is shown big below, with a plain-steps breakdown.');
}

async function consumePendingGrab(grabHint) {
  let grab = grabHint || null;
  if (!grab) {
    const stored = await chrome.storage.session.get('pendingGrab');
    grab = stored.pendingGrab || null;
  }
  if (!grab) return;
  await chrome.storage.session.set({ pendingGrab: null });
  const active = await getActiveTab();
  if (active && typeof grab.tabId === 'number' && grab.tabId !== active.id) return;
  try {
    await grabSelectionFromPage();
  } catch (error) {
    console.error('Calm Companion: shortcut grab retry failed', error);
    showStatus(error && error.message ? error.message : 'Press “Grab my selection” to allow access for this site, then try the shortcut again.', 'error');
  }
}

let speechChunks = [];
let speechIndex = 0;
let speechPaused = false;

function renderSpeechControls() {
  const speaking = speechChunks.length > 0 && speechIndex < speechChunks.length;
  els.pauseReadingBtn.disabled = !speaking;
  els.pauseReadingBtn.textContent = speechPaused ? 'Resume reading' : 'Pause reading';
}

function finishSpeech(message) {
  speechChunks = [];
  speechIndex = 0;
  speechPaused = false;
  renderSpeechControls();
  if (message) showStatus(message);
}

function speakNextChunk(job) {
  if (!speechJobs.isLatest(job)) return;
  if (speechIndex >= speechChunks.length) {
    finishSpeech('Finished reading.');
    return;
  }
  const utterance = new SpeechSynthesisUtterance(speechChunks[speechIndex]);
  utterance.rate = 0.95;
  utterance.lang = 'en-US';
  utterance.onend = () => {
    if (!speechJobs.isLatest(job)) return;
    speechIndex += 1;
    speakNextChunk(job);
  };
  utterance.onerror = (event) => {
    if (!speechJobs.isLatest(job)) return;
    if (event.error === 'interrupted' || event.error === 'canceled') {
      finishSpeech('Reading stopped.');
      return;
    }
    speechIndex += 1;
    speakNextChunk(job);
  };
  window.speechSynthesis.speak(utterance);
  renderSpeechControls();
}

function readAloud(text) {
  if (!('speechSynthesis' in window)) {
    showStatus('Read-aloud is not available in this browser.', 'error');
    return;
  }
  const clean = String(text || '').trim();
  if (!clean) {
    showStatus('Select some text first, then choose Read aloud.', 'error');
    return;
  }
  const job = speechJobs.begin();
  window.speechSynthesis.cancel();
  speechChunks = splitSentences(clean.slice(0, 3000));
  speechIndex = 0;
  speechPaused = false;
  if (speechChunks.length === 0) {
    finishSpeech('Nothing to read yet.');
    return;
  }
  speakNextChunk(job);
  const partsLabel = speechChunks.length === 1 ? '1 part' : `${speechChunks.length} parts`;
  showStatus(`Reading aloud (${partsLabel}). Pause, resume, or stop any time.`);
}

function stopReadAloud() {
  speechJobs.invalidate();
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  finishSpeech('Reading stopped.');
}

function toggleSpeechPause() {
  if (speechChunks.length === 0 || speechIndex >= speechChunks.length) return;
  if (!('speechSynthesis' in window)) return;
  if (speechPaused) {
    window.speechSynthesis.resume();
    speechPaused = false;
    showStatus('Reading resumed.');
  } else {
    window.speechSynthesis.pause();
    speechPaused = true;
    showStatus('Reading paused.');
  }
  renderSpeechControls();
}

/* ---------- Brain-dump dictation (study aid, click-to-start) ---------- */

let recognition = null;
let dictating = false;

async function saveScratchpad() {
  await chrome.storage.local.set({ ccScratchpad: els.scratchpad.value });
}

function setDictateButton() {
  els.dictateBtn.textContent = dictating ? 'Stop dictating' : 'Dictate into brain dump';
  els.dictateBtn.setAttribute('aria-pressed', String(dictating));
  els.dictateBtn.classList.toggle('primary', dictating);
}

function toggleDictation() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    showStatus('Dictation is not available in this browser. Chrome speech recognition needs the SpeechRecognition API.', 'error');
    return;
  }
  if (dictating) {
    dictating = false;
    try {
      if (recognition) recognition.stop();
    } catch (error) {
      console.error('Calm Companion: could not stop dictation', error);
    }
    setDictateButton();
    showStatus('Dictation stopped.');
    return;
  }
  try {
    recognition = new SpeechRecognition();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.continuous = true;
    recognition.onresult = async (event) => {
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result.isFinal) finalText += `${result[0].transcript} `;
      }
      const addition = finalText.trim();
      if (!addition) return;
      const current = els.scratchpad.value.trim();
      els.scratchpad.value = current ? `${current} ${addition}` : addition;
      await saveScratchpad();
    };
    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        dictating = false;
        setDictateButton();
        showStatus('Microphone access was declined, so dictation did not start.', 'error');
      }
    };
    recognition.onend = () => {
      if (!dictating || !recognition) return;
      try {
        recognition.start();
      } catch (error) {
        console.error('Calm Companion: dictation restart failed', error);
        dictating = false;
        setDictateButton();
      }
    };
    dictating = true;
    recognition.start();
    setDictateButton();
    showStatus('Dictating into the brain dump. Chrome speech recognition may send audio to Google to transcribe — click Stop dictating when done.');
  } catch (error) {
    console.error('Calm Companion: dictation failed to start', error);
    dictating = false;
    setDictateButton();
    showStatus('Could not start dictation. Check microphone permission for this extension, or type instead.', 'error');
  }
}

async function loadSettings() {
  const stored = await chrome.storage.local.get(['ccSettings', 'ccScratchpad']);
  const settings = stored.ccSettings || {};
  els.readabilityToggle.checked = Boolean(settings.readability);
  els.rulerToggle.checked = Boolean(settings.ruler);
  if (typeof settings.totalMinutes === 'number') els.totalMinutesInput.value = String(settings.totalMinutes);
  if (typeof settings.totalQuestions === 'string') els.totalQuestionsInput.value = settings.totalQuestions;
  if (typeof settings.breakEvery === 'string') els.breakEverySelect.value = settings.breakEvery;
  els.scratchpad.value = typeof stored.ccScratchpad === 'string' ? stored.ccScratchpad : '';

  const session = await chrome.storage.session.get(['lastFocusText', 'pendingSelection']);
  const initialText = session.pendingSelection || session.lastFocusText || '';
  if (initialText) setFocusText(initialText);
  await chrome.action.setBadgeText({ text: '' });
}

async function saveSettings() {
  await chrome.storage.local.set({
    ccSettings: {
      readability: els.readabilityToggle.checked,
      ruler: els.rulerToggle.checked,
      totalMinutes: Number(els.totalMinutesInput.value) || 30,
      totalQuestions: els.totalQuestionsInput.value,
      breakEvery: els.breakEverySelect.value
    }
  });
}

/* ---------- Timer & pacing ---------- */

let timerIntervalId = null;
let timerState = null;

function defaultTimerState() {
  const minutes = Number(els.totalMinutesInput.value) || 30;
  return {
    status: 'idle',
    totalMs: minutes * 60000,
    remainingMs: minutes * 60000,
    endsAt: null,
    startedAt: null,
    lastBreakAt: null
  };
}

async function saveTimerState() {
  await chrome.storage.session.set({ ccTimer: timerState });
}

function currentTimerNumbers() {
  return timerNumbers(timerState, Date.now());
}

function updatePaceMessage() {
  const { elapsedMs } = currentTimerNumbers();
  els.paceMessage.textContent = paceMessageText({
    status: timerState ? timerState.status : null,
    totalMs: timerState ? timerState.totalMs : 0,
    elapsedMs,
    totalQuestions: Number(els.totalQuestionsInput.value) || 0,
    currentQuestion: Number(els.currentQuestionInput.value) || 0
  });
}

function renderTimer() {
  const { remainingMs, elapsedMs } = currentTimerNumbers();
  els.timerDisplay.textContent = formatClock(remainingMs);
  els.elapsedDisplay.textContent = formatClock(elapsedMs);
  const isRunning = timerState && timerState.status === 'running';
  els.startPauseBtn.textContent = isRunning ? 'Pause timer' : (timerState && timerState.status === 'paused' ? 'Resume timer' : 'Start timer');
  updatePaceMessage();

  const breakEveryMinutes = Number(els.breakEverySelect.value) || 0;
  if (isRunning && breakEveryMinutes > 0 && timerState.lastBreakAt) {
    const sinceBreak = Date.now() - timerState.lastBreakAt;
    els.breakBox.hidden = sinceBreak < breakEveryMinutes * 60000;
  } else {
    els.breakBox.hidden = true;
  }
}

async function finishTimer() {
  timerState.status = 'finished';
  timerState.remainingMs = 0;
  timerState.endsAt = null;
  await saveTimerState();
  await chrome.alarms.clear('break-nudge');
  if (timerIntervalId !== null) {
    window.clearInterval(timerIntervalId);
    timerIntervalId = null;
  }
  renderTimer();
  showStatus('Time is up for this timer. This companion does not submit anything — check the test page for its own controls.');
  await chrome.runtime.sendMessage({
    type: 'BREAK_NUDGE',
    title: 'Calm Companion: timer finished',
    message: 'Your timer finished. Check the test page when you are ready.'
  });
}

async function tickTimer() {
  if (!timerState || timerState.status !== 'running') return;
  const { remainingMs } = currentTimerNumbers();
  if (remainingMs <= 0) {
    await finishTimer();
    return;
  }
  renderTimer();
}

function startTicking() {
  if (timerIntervalId !== null) return;
  timerIntervalId = window.setInterval(async () => {
    await tickTimer();
  }, 250);
}

async function scheduleBreakAlarm() {
  await chrome.alarms.clear('break-nudge');
  const breakEveryMinutes = Number(els.breakEverySelect.value) || 0;
  if (breakEveryMinutes > 0) {
    await chrome.alarms.create('break-nudge', {
      delayInMinutes: breakEveryMinutes,
      periodInMinutes: breakEveryMinutes
    });
  }
}

async function toggleTimer() {
  if (!timerState) timerState = defaultTimerState();
  await saveSettings();

  if (timerState.status === 'running') {
    const { remainingMs } = currentTimerNumbers();
    timerState.remainingMs = remainingMs;
    timerState.endsAt = null;
    timerState.status = 'paused';
    await saveTimerState();
    await chrome.alarms.clear('break-nudge');
    if (timerIntervalId !== null) {
      window.clearInterval(timerIntervalId);
      timerIntervalId = null;
    }
    renderTimer();
    showStatus('Timer paused. Nothing is submitted by this companion.');
    return;
  }

  if (timerState.status === 'paused') {
    timerState.endsAt = Date.now() + timerState.remainingMs;
    timerState.status = 'running';
  } else {
    timerState = defaultTimerState();
    timerState.status = 'running';
    timerState.endsAt = Date.now() + timerState.remainingMs;
    timerState.startedAt = Date.now();
    timerState.lastBreakAt = Date.now();
  }
  await saveTimerState();
  await scheduleBreakAlarm();
  startTicking();
  renderTimer();
  showStatus('Timer running. Adjust “I am on question” any time for a pace check.');
}

async function resetTimer() {
  timerState = defaultTimerState();
  await saveTimerState();
  await chrome.alarms.clear('break-nudge');
  if (timerIntervalId !== null) {
    window.clearInterval(timerIntervalId);
    timerIntervalId = null;
  }
  renderTimer();
  showStatus('Timer reset.');
}

async function loadTimerState() {
  const stored = await chrome.storage.session.get('ccTimer');
  timerState = stored.ccTimer && typeof stored.ccTimer === 'object' ? stored.ccTimer : defaultTimerState();
  if (!timerState.totalMs) timerState = defaultTimerState();
  if (timerState.status === 'running') {
    startTicking();
  }
  renderTimer();
}

/* ---------- Breathing ---------- */

let breathingIntervalId = null;
let breathingStartedAt = 0;
const BREATH_PHASES = [
  { label: 'Breathe in', seconds: 4 },
  { label: 'Hold', seconds: 4 },
  { label: 'Breathe out', seconds: 4 },
  { label: 'Hold', seconds: 4 }
];

function easeInOut(progress) {
  return progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
}

function renderBreathing() {
  const totalCycle = BREATH_PHASES.reduce((sum, phase) => sum + phase.seconds, 0);
  const elapsed = (Date.now() - breathingStartedAt) / 1000;
  const inCycle = elapsed % totalCycle;
  const cycles = Math.floor(elapsed / totalCycle);

  let offset = 0;
  let phase = BREATH_PHASES[0];
  let phaseElapsed = 0;
  for (const candidate of BREATH_PHASES) {
    if (inCycle < offset + candidate.seconds) {
      phase = candidate;
      phaseElapsed = inCycle - offset;
      break;
    }
    offset += candidate.seconds;
  }
  const progress = Math.min(1, Math.max(0, phaseElapsed / phase.seconds));
  const eased = easeInOut(progress);
  let scale = 1.2;
  if (phase.label === 'Breathe in') scale = 0.78 + 0.42 * eased;
  if (phase.label === 'Breathe out') scale = 1.2 - 0.42 * eased;
  if (phase.label === 'Hold') scale = inCycle < 4 ? 1.2 : 0.78;

  els.breathCircle.style.transform = `scale(${scale.toFixed(3)})`;
  els.breathPhase.textContent = phase.label;
  els.breathCycles.textContent = `Cycles: ${cycles}`;
}

function stopBreathing() {
  if (breathingIntervalId !== null) {
    window.clearInterval(breathingIntervalId);
    breathingIntervalId = null;
  }
  els.breathCircle.style.transform = 'scale(1)';
  els.breathPhase.textContent = 'Ready';
  els.breathBtn.textContent = 'Start box breathing';
}

function toggleBreathing() {
  if (breathingIntervalId !== null) {
    stopBreathing();
    showStatus('Breathing stopped. Well done for taking a pause.');
    return;
  }
  breathingStartedAt = Date.now();
  els.breathBtn.textContent = 'Stop breathing exercise';
  renderBreathing();
  breathingIntervalId = window.setInterval(renderBreathing, 100);
  showStatus('Follow the circle: in for 4, hold for 4, out for 4, hold for 4.');
}

/* ---------- Study tutor ---------- */

// The tutor is study material only. It reads text the user selected or
// pasted, sends it to the MiniMax API, and shows the reply in the panel.
// It never reads the page on its own, never touches an answer input, and
// never types or submits anything.
const tutorJobs = new JobTracker();

function showTutorStatus(message, kind) {
  els.tutorStatus.textContent = message || '';
  els.tutorStatus.dataset.kind = kind || '';
}

function renderTutorReply(reply, mode) {
  els.tutorOutputBox.hidden = false;
  els.tutorOutputTitle.textContent = mode === TUTOR_MODES.COACH ? 'Your next hint' : 'Answer';

  const headline = mode === TUTOR_MODES.COACH ? reply.nextStep : reply.answer;
  els.tutorAnswerText.textContent = headline || reply.raw || '(no reply)';

  els.tutorReasoningList.replaceChildren();
  for (const step of reply.reasoning) {
    const item = document.createElement('li');
    item.textContent = step;
    els.tutorReasoningList.appendChild(item);
  }

  els.tutorKeyIdea.textContent = reply.keyIdea ? `Key idea: ${reply.keyIdea}` : '';
  els.tutorCaveat.textContent = reply.caveat ? `Caveat: ${reply.caveat}` : '';
  els.tutorConfidence.textContent = reply.confidence ? `Confidence: ${reply.confidence}` : '';
}

async function getTutorApiKey() {
  const stored = await chrome.storage.local.get('ccMiniMaxKey');
  return typeof stored.ccMiniMaxKey === 'string' ? stored.ccMiniMaxKey.trim() : '';
}

// The URL the current focus text came from. The panel is not a tab, so the
// active tab is the right source most of the time — but when a selection was
// grabbed earlier, that page is the real origin of the question.
async function getFocusSourceUrl() {
  const stored = await chrome.storage.session.get('ccFocusSourceUrl');
  return typeof stored.ccFocusSourceUrl === 'string' ? stored.ccFocusSourceUrl : '';
}

async function runTutor(mode) {
  // Invalidate any in-flight request first: an older reply must never
  // overwrite the status of what the user just asked for.
  tutorJobs.begin();

  const apiKey = await getTutorApiKey();
  if (!apiKey) {
    showTutorStatus('Add your MiniMax API key below first.', 'error');
    els.tutorApiKeyInput.focus();
    return;
  }

  const practice = els.tutorPracticeInput.value.trim();
  const selection = els.focusTextDisplay.textContent.trim();
  const source = practice || selection;
  if (!source || source.startsWith('Nothing selected yet')) {
    showTutorStatus('Select a question on the page and grab it, or paste a practice question above.', 'error');
    return;
  }

  // A live, monitored assessment is not study material, so say so once and
  // clearly — but do not block. You decide what to use and where.
  const tab = await getActiveTab();
  const sourceUrl = await getFocusSourceUrl();
  let context = detectAssessmentContext(tab && tab.url);
  if (!context.isLiveAssessment && sourceUrl) {
    context = detectAssessmentContext(sourceUrl);
  }
  if (context.isLiveAssessment) {
    els.tutorWarningBox.hidden = false;
    els.tutorWarningBox.textContent =
      `Heads up: this looks like a live ${context.kind} assessment. Their rules ban AI tools and they log window switches, full-screen exits and devtools, ` +
      'so using a tutor here can void your result. You can still answer below — that risk is yours to take.';
  } else {
    els.tutorWarningBox.hidden = true;
  }

  const { question, options } = splitQuestionAndOptions(source);
  const messages = buildTutorMessages({
    question,
    options,
    mode,
    context: els.tutorContextInput.value.trim()
  });

  const job = tutorJobs.begin();
  els.tutorOutputBox.hidden = false;
  els.tutorAnswerText.textContent = '';
  els.tutorReasoningList.replaceChildren();
  els.tutorKeyIdea.textContent = '';
  els.tutorCaveat.textContent = '';
  els.tutorConfidence.textContent = '';
  els.tutorOutputTitle.textContent = mode === TUTOR_MODES.COACH ? 'Your next hint' : 'Answer';
  showTutorStatus(mode === TUTOR_MODES.COACH ? 'Thinking about your hint…' : 'Working on the answer…');
  try {
    const full = await streamChat({
      apiKey,
      messages,
      onDelta: () => {
        if (!tutorJobs.isLatest(job)) return;
        showTutorStatus(mode === TUTOR_MODES.COACH ? 'Thinking…' : 'Working…');
      }
    });
    if (!tutorJobs.isLatest(job)) return;
    const reply = parseTutorReply(full);
    renderTutorReply(reply, mode);
    showTutorStatus(
      mode === TUTOR_MODES.COACH
        ? 'Hint ready. Try it yourself first, then ask again if you are stuck.'
        : 'Answer ready. Read the reasoning, then close this and do the next one yourself.'
    );
  } catch (error) {
    if (!tutorJobs.isLatest(job)) return;
    console.error('Calm Companion: tutor request failed', error);
    showTutorStatus(
      error && error.message
        ? `Tutor request failed: ${error.message}`
        : 'Tutor request failed. Check the API key and try again.',
      'error'
    );
  }
}

async function runTutorDrill() {
  const apiKey = await getTutorApiKey();
  if (!apiKey) {
    showTutorStatus('Add your MiniMax API key below first.', 'error');
    els.tutorApiKeyInput.focus();
    return;
  }

  const topic = els.tutorContextInput.value.trim() || els.tutorPracticeInput.value.trim();
  if (!topic) {
    showTutorStatus('Tell me what you are studying first, in the “What are you studying?” box.', 'error');
    return;
  }

  const job = tutorJobs.begin();
  els.tutorOutputBox.hidden = false;
  els.tutorAnswerText.textContent = '';
  els.tutorReasoningList.replaceChildren();
  els.tutorKeyIdea.textContent = '';
  els.tutorCaveat.textContent = '';
  els.tutorConfidence.textContent = '';
  els.tutorOutputTitle.textContent = 'Practice question';
  showTutorStatus('Writing a practice question…');

  const messages = [
    {
      role: 'system',
      content:
        'You write short practice questions for an adult with ADHD preparing for a timed assessment. ' +
        'Write ONE multiple-choice question with 4 options labelled A, B, C, D. ' +
        'Put the question first, then the options on separate lines. ' +
        'Then one line "ANSWER: <letter>" and one line "WHY: <short reason>". No other commentary.'
    },
    {
      role: 'user',
      content: `Topic: ${topic}. Make it the same difficulty and style as a typical timed aptitude test question.`
    }
  ];

  try {
    const full = await streamChat({
      apiKey,
      messages,
      onDelta: () => {
        if (!tutorJobs.isLatest(job)) return;
        showTutorStatus('Writing a practice question…');
      }
    });
    if (!tutorJobs.isLatest(job)) return;
    els.tutorAnswerText.textContent = full.trim();
    showTutorStatus('Practice question ready. Answer it yourself, then paste it back above to check it.');
  } catch (error) {
    if (!tutorJobs.isLatest(job)) return;
    console.error('Calm Companion: drill request failed', error);
    showTutorStatus(error && error.message ? `Could not write a question: ${error.message}` : 'Could not write a question.', 'error');
  }
}

async function saveTutorApiKey() {
  const key = els.tutorApiKeyInput.value.trim();
  if (!key) {
    els.tutorKeyStatus.textContent = 'Paste your API key first.';
    els.tutorKeyStatus.dataset.kind = 'error';
    return;
  }
  await chrome.storage.local.set({ ccMiniMaxKey: key });
  els.tutorApiKeyInput.value = '';
  els.tutorKeyStatus.textContent = 'Key saved in this browser only.';
  els.tutorKeyStatus.dataset.kind = '';
  showTutorStatus('API key saved.');
}

async function forgetTutorApiKey() {
  await chrome.storage.local.remove('ccMiniMaxKey');
  els.tutorApiKeyInput.value = '';
  els.tutorKeyStatus.textContent = 'Key removed.';
  els.tutorKeyStatus.dataset.kind = '';
  showTutorStatus('API key removed.');
}

/* ---------- Practice test ---------- */

// A practice run mirrors the real assessment: the set is generated up front
// (so the user never waits mid-run), then run offline with one clock for the
// whole set, one question per screen, and no going back.
const practiceJobs = new JobTracker();
let practiceRun = null;
let practiceTickId = null;

function showPracticeStatus(message, kind) {
  els.practiceStatus.textContent = message || '';
  els.practiceStatus.dataset.kind = kind || '';
}

function populatePracticeTypes() {
  els.practiceTypeSelect.replaceChildren();
  for (const type of TEST_TYPES) {
    const option = document.createElement('option');
    option.value = type.id;
    option.textContent = `${type.name} — ${type.minutes} min, ${type.count} questions`;
    els.practiceTypeSelect.appendChild(option);
  }
  updatePracticeTypeBlurb();
}

function updatePracticeTypeBlurb() {
  const type = testTypeById(els.practiceTypeSelect.value);
  if (!type) return;
  const perQuestion = Math.round((type.minutes * 60) / type.count);
  els.practiceTypeBlurb.textContent =
    `${type.blurb} ${type.minutes} minutes for ${type.count} questions — about ${perQuestion} seconds each.`;
}

function renderPracticeQuestion() {
  const question = currentQuestion(practiceRun);
  if (!question) {
    endPracticeRun();
    return;
  }
  const progress = runProgress(practiceRun);
  const clockText = formatClock(remainingMs(practiceRun));

  els.practiceProgressLabel.textContent = `Question ${progress.index + 1} of ${progress.total}`;
  els.practiceClock.textContent = clockText;
  els.practiceClock.dataset.urgent = progress.urgent ? 'true' : 'false';
  els.practicePace.textContent = paceAdvice(progress, clockText);
  els.practiceStem.textContent = question.stem;

  els.practiceOptions.replaceChildren();
  const shownNumber = question.number;
  for (const label of ['A', 'B', 'C', 'D']) {
    const option = question.options[label];
    if (!option) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'practice-option';
    button.textContent = `${label}) ${option}`;
    // The question number is passed along so a stale click (double-click on
    // a button that has already been replaced) cannot answer the next one.
    button.addEventListener('click', () => answerPracticeQuestion(label, shownNumber));
    els.practiceOptions.appendChild(button);
  }
}

function answerPracticeQuestion(label, questionNumber) {
  if (!practiceRun) return;
  practiceRun = answerCurrent(practiceRun, label, questionNumber);
  if (practiceRun.status !== 'running') {
    endPracticeRun();
    return;
  }
  renderPracticeQuestion();
}

function tickPracticeClock() {
  if (!practiceRun) return;
  if (isOutOfTime(practiceRun)) {
    practiceRun = finishRun(practiceRun);
    endPracticeRun('Time is up. The rest count as wrong.');
    return;
  }
  const progress = runProgress(practiceRun);
  const clockText = formatClock(remainingMs(practiceRun));
  els.practiceClock.textContent = clockText;
  els.practiceClock.dataset.urgent = progress.urgent ? 'true' : 'false';
  els.practicePace.textContent = paceAdvice(progress, clockText);
}

function endPracticeRun(message) {
  if (practiceTickId !== null) {
    clearInterval(practiceTickId);
    practiceTickId = null;
  }
  if (!practiceRun) return;
  const type = testTypeById(practiceRun.typeId);
  const score = scorePractice(practiceRun.questions, practiceRun.answers);

  els.practiceRunBox.hidden = true;
  els.practiceResultsBox.hidden = false;
  els.practiceSummary.textContent = summariseRun(score, type);

  els.practiceWeakList.replaceChildren();
  for (const area of score.weakAreas) {
    const item = document.createElement('li');
    item.textContent = `${area.skill} — ${area.correct}/${area.total} correct (${area.percent}%)`;
    els.practiceWeakList.appendChild(item);
  }

  els.practiceReviewList.replaceChildren();
  for (const result of score.results) {
    const block = document.createElement('div');
    block.className = 'practice-review-item';
    block.dataset.correct = result.correct ? 'true' : 'false';

    const head = document.createElement('p');
    head.className = 'practice-review-head';
    head.textContent = result.correct
      ? `Q${result.number} — correct`
      : `Q${result.number} — you said ${result.skipped ? 'nothing' : result.userAnswer}, it was ${result.correctAnswer}`;
    block.appendChild(head);

    const stem = document.createElement('p');
    stem.className = 'practice-review-stem';
    stem.textContent = result.stem;
    block.appendChild(stem);

    if (result.why) {
      const why = document.createElement('p');
      why.className = 'practice-review-why';
      why.textContent = result.why;
      block.appendChild(why);
    }

    if (!result.correct) {
      const explainBtn = document.createElement('button');
      explainBtn.type = 'button';
      explainBtn.className = 'practice-explain-btn';
      explainBtn.textContent = 'Explain this one';
      const explainOut = document.createElement('div');
      explainOut.className = 'practice-explain-out';
      explainBtn.addEventListener('click', async () => {
        explainBtn.disabled = true;
        explainOut.textContent = 'Explaining…';
        await explainPracticeQuestion(result, explainOut);
        explainBtn.disabled = false;
      });
      block.appendChild(explainBtn);
      block.appendChild(explainOut);
    }

    els.practiceReviewList.appendChild(block);
  }

  showPracticeStatus(message || 'Run finished. Here is where to focus next.');
}

async function explainPracticeQuestion(result, output) {
  const apiKey = await getTutorApiKey();
  if (!apiKey) {
    output.textContent = 'Add your MiniMax API key first.';
    return;
  }
  const question = result.stem;
  const messages = buildExplanationMessages({
    question,
    options: result.options,
    userAnswer: result.userAnswer,
    correctAnswer: result.correctAnswer,
    skill: result.skill,
    context: els.tutorContextInput.value.trim()
  });
  try {
    const full = await streamChat({ apiKey, messages });
    const parsed = parseExplanationReply(full);
    const lines = [];
    if (parsed.answer) lines.push(parsed.answer);
    for (const step of parsed.reasoning) lines.push(`• ${step}`);
    if (parsed.keyIdea) lines.push(`Key idea: ${parsed.keyIdea}`);
    if (parsed.nextTime) lines.push(`Next time: ${parsed.nextTime}`);
    output.textContent = lines.join('\n');
  } catch (error) {
    console.error('Calm Companion: explanation request failed', error);
    output.textContent = error && error.message ? `Could not explain: ${error.message}` : 'Could not explain that one.';
  }
}

async function startPracticeRun() {
  const apiKey = await getTutorApiKey();
  if (!apiKey) {
    showPracticeStatus('Add your MiniMax API key in the Study tutor section first.', 'error');
    return;
  }

  const type = testTypeById(els.practiceTypeSelect.value);
  if (!type) {
    showPracticeStatus('Pick a test type first.', 'error');
    return;
  }

  practiceJobs.begin();
  els.practiceStartBtn.disabled = true;
  els.practiceResultsBox.hidden = true;
  els.practiceRunBox.hidden = true;
  showPracticeStatus(`Writing ${type.count} ${type.name} questions…`);

  const messages = buildPracticeSetPrompt({ testType: type.id, count: type.count });

  try {
    // Generated up front on purpose: streaming during the run would train
    // the user to wait, which is the reflex that loses points.
    //
    // The token budget has to cover the model's reasoning draft as well as
    // the questions themselves, or the reply gets cut off mid-set.
    const full = await streamChat({ apiKey, messages, temperature: 0.7, maxTokens: 12000 });
    const { questions, errors } = parsePracticeSet(full, type.count);
    if (!questions.length) {
      showPracticeStatus(
        `Could not build a usable set (${errors[0] || 'unknown problem'}). Try again.`,
        'error'
      );
      return;
    }

    practiceRun = createRun({ questions, minutes: type.minutes });
    practiceRun.typeId = type.id;
    els.practiceRunBox.hidden = false;
    renderPracticeQuestion();
    showPracticeStatus(
      errors.length
        ? `Started with ${questions.length} questions (${errors[0]}).`
        : `Started: ${questions.length} questions, ${type.minutes} minutes, one clock.`
    );
    if (practiceTickId !== null) clearInterval(practiceTickId);
    practiceTickId = setInterval(tickPracticeClock, 1000);
  } catch (error) {
    console.error('Calm Companion: practice set generation failed', error);
    showPracticeStatus(
      error && error.message ? `Could not build the set: ${error.message}` : 'Could not build the set.',
      'error'
    );
  } finally {
    els.practiceStartBtn.disabled = false;
  }
}

/* ---------- Wiring ---------- */

function wireEvents() {
  els.enableBtn.addEventListener('click', async () => {
    try {
      await enableOnPage();
    } catch (error) {
      console.error('Calm Companion: could not turn tools on', error);
      showStatus(error && error.message ? error.message : 'Could not turn tools on here. Chrome blocks extensions on system pages, and some test pages restrict add-ons. Check the test rules before retrying.', 'error');
    }
  });

  els.disableBtn.addEventListener('click', async () => {
    await disableOnPage();
  });

  els.readabilityToggle.addEventListener('change', async () => {
    await saveSettings();
    try {
      await sendToPage({ type: 'CALM_TOGGLE_READABILITY', enabled: els.readabilityToggle.checked });
    } catch (error) {
      console.error('Calm Companion: readability toggle could not reach the page', error);
    }
  });

  els.rulerToggle.addEventListener('change', async () => {
    await saveSettings();
    try {
      await sendToPage({ type: 'CALM_TOGGLE_RULER', enabled: els.rulerToggle.checked });
    } catch (error) {
      console.error('Calm Companion: ruler toggle could not reach the page', error);
    }
  });

  els.startPauseBtn.addEventListener('click', async () => {
    try {
      await toggleTimer();
    } catch (error) {
      console.error('Calm Companion: timer failed', error);
      showStatus('Timer hit a problem. Try resetting it.', 'error');
    }
  });

  els.resetTimerBtn.addEventListener('click', async () => {
    await resetTimer();
  });

  els.tookBreakBtn.addEventListener('click', async () => {
    if (timerState) {
      timerState.lastBreakAt = Date.now();
      await saveTimerState();
    }
    renderTimer();
    showStatus('Break logged. Back when you are ready — one question at a time.');
  });

  els.totalMinutesInput.addEventListener('change', async () => {
    await saveSettings();
    if (!timerState || timerState.status === 'idle' || timerState.status === 'finished') {
      timerState = defaultTimerState();
      await saveTimerState();
      renderTimer();
    }
  });

  els.totalQuestionsInput.addEventListener('input', async () => {
    await saveSettings();
    updatePaceMessage();
  });

  els.currentQuestionInput.addEventListener('input', async () => {
    updatePaceMessage();
  });

  els.breakEverySelect.addEventListener('change', async () => {
    await saveSettings();
    if (timerState && timerState.status === 'running') {
      await scheduleBreakAlarm();
      if (timerState.lastBreakAt === null) {
        timerState.lastBreakAt = Date.now();
        await saveTimerState();
      }
    }
    renderTimer();
  });

  els.grabSelectionBtn.addEventListener('click', async () => {
    try {
      await grabSelectionFromPage();
    } catch (error) {
      console.error('Calm Companion: grabbing the selection failed', error);
      showStatus(error && error.message ? error.message : 'Could not grab the selection on this page. Some pages block extensions — check the test rules, or paste the text into the brain dump below.', 'error');
    }
  });

  els.tutorCoachBtn.addEventListener('click', async () => {
    await runTutor(TUTOR_MODES.COACH);
  });

  els.tutorAnswerBtn.addEventListener('click', async () => {
    await runTutor(TUTOR_MODES.ANSWER);
  });

  els.tutorDrillBtn.addEventListener('click', async () => {
    await runTutorDrill();
  });

  els.tutorSaveKeyBtn.addEventListener('click', async () => {
    await saveTutorApiKey();
  });

  els.tutorForgetKeyBtn.addEventListener('click', async () => {
    await forgetTutorApiKey();
  });

  els.practiceStartBtn.addEventListener('click', async () => {
    await startPracticeRun();
  });

  els.practiceTypeSelect.addEventListener('change', () => {
    updatePracticeTypeBlurb();
  });

  els.readAloudBtn.addEventListener('click', () => {
    readAloud(els.focusTextDisplay.textContent);
  });

  els.pauseReadingBtn.addEventListener('click', () => {
    toggleSpeechPause();
  });

  els.stopReadingBtn.addEventListener('click', () => {
    stopReadAloud();
  });

  els.stuckBtn.addEventListener('click', () => {
    const opening = els.stuckPanel.hidden;
    els.stuckPanel.hidden = !opening;
    els.stuckBtn.setAttribute('aria-expanded', String(opening));
    if (opening) showStatus('Okay. One tiny step is enough right now.');
  });

  els.breatheFromStuckBtn.addEventListener('click', () => {
    if (breathingIntervalId === null) toggleBreathing();
    els.breathCircle.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  els.makePlanBtn.addEventListener('click', () => {
    const checked = document.querySelector('input[name="nextStep"]:checked');
    const nextStep = checked ? checked.value : 'Try for just 2 minutes, then re-check my pacing';
    const restate = els.restateInput.value.trim() || '(add your own words in step 2)';
    const keys = els.keyWordsInput.value.trim() || '(none yet — that is fine)';
    els.stuckPlanOutput.textContent =
      `Your plan: 1) Breathe out slowly once. 2) This asks: ${restate} 3) Key words: ${keys}. 4) Next tiny step: ${nextStep}. Do only that step, then re-check.`;
    showStatus('Plan made. Just that one tiny step is the whole job right now.');
  });

  els.breathBtn.addEventListener('click', toggleBreathing);

  let scratchTimeoutId = null;
  els.scratchpad.addEventListener('input', () => {
    if (scratchTimeoutId !== null) window.clearTimeout(scratchTimeoutId);
    scratchTimeoutId = window.setTimeout(async () => {
      await chrome.storage.local.set({ ccScratchpad: els.scratchpad.value });
    }, 300);
  });

  els.dictateBtn.addEventListener('click', () => {
    toggleDictation();
  });

  els.clearScratchBtn.addEventListener('click', async () => {
    els.scratchpad.value = '';
    await chrome.storage.local.set({ ccScratchpad: '' });
    showStatus('Scratchpad cleared.');
  });

  chrome.tabs.onActivated.addListener(async () => {
    await updatePageStatus();
  });

  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete' || !tab.active) return;
    await updatePageStatus();
  });

  chrome.storage.session.onChanged.addListener(async (changes) => {
    if (changes.pendingSelection && changes.pendingSelection.newValue) {
      setFocusText(changes.pendingSelection.newValue);
      showStatus('Selection received from the page. It is shown big below, with a plain-steps breakdown.');
    }
    if (changes.pendingGrab && changes.pendingGrab.newValue) {
      await consumePendingGrab(changes.pendingGrab.newValue);
    }
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === 'STORE_SELECTION' && typeof message.text === 'string') {
      setFocusText(message.text);
      showStatus('Selection received from the on-page toolbar.');
    }
    return false;
  });
}

(async function init() {
  wireEvents();
  renderSpeechControls();
  setDictateButton();
  populatePracticeTypes();
  await loadSettings();
  await loadTimerState();
  await updatePageStatus();
  await consumePendingGrab();
})();
