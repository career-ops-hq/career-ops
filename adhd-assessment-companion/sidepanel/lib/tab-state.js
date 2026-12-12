// Per-tab on-page tool lifecycle: off -> starting -> on -> off.
//
// Persisted in chrome.storage.session under `ccTabTools` keyed by tabId.
// The `starting` state is the double-enable guard: while a tab is starting,
// further enable clicks are ignored instead of racing executeScript calls.
// Ping replies from the content script never disturb a `starting` tab.

export const TAB_TOOL_STATES = ['off', 'starting', 'on'];

export function nextTabToolState(current, event) {
  const state = TAB_TOOL_STATES.includes(current) ? current : 'off';
  switch (event) {
    case 'enable-start':
      return 'starting';
    case 'enable-success':
      return 'on';
    case 'enable-failure':
      return 'off';
    case 'disable':
      return 'off';
    case 'ping-present':
      return state === 'starting' ? 'starting' : 'on';
    case 'ping-absent':
      return state === 'starting' ? 'starting' : 'off';
    default:
      return state;
  }
}

export function canStartEnable(current) {
  return current !== 'starting';
}
