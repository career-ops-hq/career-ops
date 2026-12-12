(() => {
  if (window.__calmCompanionLoaded) return;
  window.__calmCompanionLoaded = true;

  const STYLE_ID = 'calm-companion-style';
  const PILL_ID = 'calm-companion-pill';
  const RULER_ID = 'calm-companion-ruler';
  const READABILITY_CLASS = 'calm-companion-readability';

  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    html.${READABILITY_CLASS} body {
      line-height: 1.7 !important;
      letter-spacing: 0.02em !important;
    }
    html.${READABILITY_CLASS} p,
    html.${READABILITY_CLASS} li,
    html.${READABILITY_CLASS} td,
    html.${READABILITY_CLASS} th,
    html.${READABILITY_CLASS} label,
    html.${READABILITY_CLASS} button,
    html.${READABILITY_CLASS} input,
    html.${READABILITY_CLASS} select,
    html.${READABILITY_CLASS} textarea {
      line-height: 1.65 !important;
    }
    html.${READABILITY_CLASS} h1,
    html.${READABILITY_CLASS} h2,
    html.${READABILITY_CLASS} h3,
    html.${READABILITY_CLASS} h4 {
      line-height: 1.3 !important;
    }
    #${RULER_ID} {
      position: fixed;
      left: 0;
      right: 0;
      top: 0;
      height: 44px;
      z-index: 2147483646;
      pointer-events: none;
      background: rgba(255, 213, 79, 0.28);
      border-top: 2px solid rgba(180, 83, 9, 0.55);
      border-bottom: 2px solid rgba(180, 83, 9, 0.55);
      display: none;
    }
    #${PILL_ID} {
      position: fixed;
      right: 14px;
      bottom: 14px;
      z-index: 2147483647;
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      max-width: min(92vw, 420px);
      padding: 8px;
      border-radius: 999px;
      background: rgba(31, 36, 48, 0.94);
      color: #ffffff;
      font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
      font-size: 13px;
      line-height: 1.3;
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
    }
    #${PILL_ID} button {
      border: 0;
      border-radius: 999px;
      padding: 8px 11px;
      min-height: 36px;
      cursor: pointer;
      font: inherit;
      font-weight: 600;
      background: #f7f5f0;
      color: #1f2430;
    }
    #${PILL_ID} button[aria-pressed="true"] {
      background: #fbbf24;
      color: #1f2430;
    }
    #${PILL_ID} button:focus-visible {
      outline: 3px solid #5eead4;
      outline-offset: 2px;
    }
  `;
  document.documentElement.appendChild(style);

  const ruler = document.createElement('div');
  ruler.id = RULER_ID;
  ruler.setAttribute('aria-hidden', 'true');
  document.documentElement.appendChild(ruler);

  const pill = document.createElement('div');
  pill.id = PILL_ID;
  pill.setAttribute('role', 'toolbar');
  pill.setAttribute('aria-label', 'Calm Companion on-page controls');

  function makeButton(label, ariaLabel) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-label', ariaLabel);
    button.setAttribute('aria-pressed', 'false');
    return button;
  }

  const readButton = makeButton('Read selection', 'Send the selected text to the Calm Companion side panel');
  const rulerButton = makeButton('Reading ruler', 'Toggle the reading ruler that follows your cursor');
  const textButton = makeButton('Bigger text', 'Toggle bigger, roomier text');
  const offButton = makeButton('Off', 'Turn Calm Companion tools off on this page');
  pill.append(readButton, rulerButton, textButton, offButton);
  document.documentElement.appendChild(pill);

  let mouseMoveHandler = null;
  let frameId = null;
  let pendingY = -100;

  function scheduleRulerMove(clientY) {
    pendingY = clientY;
    if (frameId !== null) return;
    frameId = window.requestAnimationFrame(() => {
      frameId = null;
      ruler.style.transform = `translateY(${Math.max(0, pendingY - 22)}px)`;
    });
  }

  function setRulerEnabled(enabled) {
    ruler.style.display = enabled ? 'block' : 'none';
    rulerButton.setAttribute('aria-pressed', String(Boolean(enabled)));
    if (enabled && !mouseMoveHandler) {
      mouseMoveHandler = (event) => scheduleRulerMove(event.clientY);
      window.addEventListener('mousemove', mouseMoveHandler, { passive: true });
    }
    if (!enabled && mouseMoveHandler) {
      window.removeEventListener('mousemove', mouseMoveHandler);
      mouseMoveHandler = null;
    }
  }

  function setReadabilityEnabled(enabled) {
    document.documentElement.classList.toggle(READABILITY_CLASS, Boolean(enabled));
    textButton.setAttribute('aria-pressed', String(Boolean(enabled)));
  }

  function cleanup() {
    if (mouseMoveHandler) {
      window.removeEventListener('mousemove', mouseMoveHandler);
      mouseMoveHandler = null;
    }
    if (frameId !== null) {
      window.cancelAnimationFrame(frameId);
      frameId = null;
    }
    document.documentElement.classList.remove(READABILITY_CLASS);
    pill.remove();
    ruler.remove();
    style.remove();
    delete window.__calmCompanionLoaded;
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch (error) {
      console.error('Calm Companion: could not remove page listener', error);
    }
  }

  readButton.addEventListener('click', async () => {
    const selection = window.getSelection();
    const text = selection ? selection.toString().trim() : '';
    if (!text) {
      const original = readButton.textContent;
      readButton.textContent = 'Select text first';
      window.setTimeout(() => {
        readButton.textContent = original;
      }, 1500);
      return;
    }
    try {
      await chrome.runtime.sendMessage({ type: 'STORE_SELECTION', text });
    } catch (error) {
      console.error('Calm Companion: could not send selection to the side panel', error);
    }
  });

  rulerButton.addEventListener('click', () => {
    setRulerEnabled(ruler.style.display !== 'block');
  });

  textButton.addEventListener('click', () => {
    setReadabilityEnabled(!document.documentElement.classList.contains(READABILITY_CLASS));
  });

  offButton.addEventListener('click', () => {
    cleanup();
  });

  function onRuntimeMessage(message, sender, sendResponse) {
    if (!message || typeof message.type !== 'string') return false;
    if (message.type === 'CALM_PING') {
      sendResponse({ present: true });
      return false;
    }
    if (message.type === 'CALM_TOGGLE_READABILITY') {
      setReadabilityEnabled(Boolean(message.enabled));
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === 'CALM_TOGGLE_RULER') {
      setRulerEnabled(Boolean(message.enabled));
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === 'CALM_DISABLE') {
      cleanup();
      sendResponse({ ok: true });
      return false;
    }
    return false;
  }

  try {
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
  } catch (error) {
    console.error('Calm Companion: page tools loaded without messaging', error);
  }
})();
