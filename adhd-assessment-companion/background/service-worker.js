async function configureSidePanel() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (error) {
    console.error('Calm Companion: could not set side panel behaviour', error);
  }
}

async function storeSelection(text) {
  const clean = String(text || '').slice(0, 4000);
  await chrome.storage.session.set({
    pendingSelection: clean,
    pendingSelectionAt: Date.now()
  });
  await chrome.action.setBadgeText({ text: '✓' });
  await chrome.action.setBadgeBackgroundColor({ color: '#0f766e' });
}

async function notify(title, message) {
  await chrome.notifications.create(`calm-companion-${Date.now()}`, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
    title,
    message
  });
}

async function openPanelForTab(tab) {
  if (!tab) return;
  try {
    if (typeof tab.id === 'number') {
      await chrome.sidePanel.open({ tabId: tab.id });
    } else if (typeof tab.windowId === 'number') {
      await chrome.sidePanel.open({ windowId: tab.windowId });
    }
  } catch (error) {
    console.error('Calm Companion: could not open side panel', error);
  }
}

async function selectionFromTab(tabId) {
  const readSelection = () => {
    const selection = window.getSelection();
    return selection ? selection.toString() : '';
  };
  const collect = (results) => {
    const parts = [];
    for (const result of results || []) {
      const value = typeof result.result === 'string' ? result.result.trim() : '';
      if (value) parts.push(value);
    }
    return parts.join('\n').slice(0, 4000);
  };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: readSelection
    });
    const combined = collect(results);
    if (combined) return combined;
  } catch (error) {
    console.error('Calm Companion: all-frames selection read failed, trying top frame', error);
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: readSelection
    });
    return collect(results);
  } catch (error) {
    console.error('Calm Companion: selection read needs site permission for this tab', error);
    return '';
  }
}

async function handleGrabCommand(tab) {
  if (!tab || typeof tab.id !== 'number') return;
  const text = await selectionFromTab(tab.id);
  if (text) {
    await storeSelection(text);
  } else {
    // No readable selection yet (nothing selected, or this site has not
    // granted scripting access). Ask the panel to retry when it opens —
    // it will succeed silently once permission exists, otherwise it
    // prompts the user to click Grab.
    await chrome.storage.session.set({
      pendingGrab: { tabId: tab.id, at: Date.now() }
    });
  }
  await openPanelForTab(tab);
}

chrome.runtime.onInstalled.addListener(async () => {
  await configureSidePanel();
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: 'send-selection-to-companion',
    title: 'Send selection to Calm Companion',
    contexts: ['selection']
  });
});

chrome.runtime.onStartup.addListener(async () => {
  await configureSidePanel();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'send-selection-to-companion') return;
  if (!info.selectionText) return;
  await storeSelection(info.selectionText);
  await openPanelForTab(tab);
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === 'open-companion-panel') {
    await openPanelForTab(tab);
  } else if (command === 'grab-selection-to-companion') {
    await handleGrabCommand(tab);
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const stored = await chrome.storage.session.get(['ccTabTools', 'pendingGrab']);
  const tools = stored.ccTabTools || {};
  if (tools[tabId]) delete tools[tabId];
  const payload = { ccTabTools: tools };
  if (stored.pendingGrab && stored.pendingGrab.tabId === tabId) {
    payload.pendingGrab = null;
  }
  await chrome.storage.session.set(payload);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== 'break-nudge') return;
  const stored = await chrome.storage.session.get('ccTimer');
  const timer = stored.ccTimer;
  if (!timer || timer.status !== 'running') return;
  await notify('Calm Companion: break time', 'A short break can help. Stretch, water, look away for a minute.');
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      if (message && message.type === 'STORE_SELECTION' && typeof message.text === 'string') {
        await storeSelection(message.text);
        sendResponse({ ok: true });
        return;
      }
      if (message && message.type === 'BREAK_NUDGE') {
        const title = typeof message.title === 'string' ? message.title : 'Calm Companion';
        const text = typeof message.message === 'string'
          ? message.message
          : 'Time check from Calm Companion.';
        await notify(title, text);
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false, error: 'unknown message' });
    } catch (error) {
      console.error('Calm Companion: message handling failed', error);
      sendResponse({ ok: false, error: String(error) });
    }
  })();
  return true;
});
