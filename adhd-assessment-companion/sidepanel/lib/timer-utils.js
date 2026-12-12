// Pure timer/pacing helpers: no DOM, no chrome.* — unit-testable in Node.
//
// Timer state shape (owned by the side panel, persisted in session storage):
//   { status: 'idle'|'running'|'paused'|'finished',
//     totalMs, remainingMs, endsAt, startedAt, lastBreakAt }

export function formatClock(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function timerNumbers(state, now = Date.now()) {
  if (!state) return { remainingMs: 0, elapsedMs: 0 };
  let remainingMs = state.remainingMs;
  let elapsedMs = state.totalMs - state.remainingMs;
  if (state.status === 'running' && state.endsAt) {
    remainingMs = Math.max(0, state.endsAt - now);
    elapsedMs = Math.max(0, state.totalMs - remainingMs);
  }
  return { remainingMs, elapsedMs };
}

export function paceMessageText({ status, totalMs, elapsedMs, totalQuestions, currentQuestion }) {
  if (!status || status === 'idle') {
    return 'Set a timer, then tell it which question you are on. No judgement either way — it just helps you pace.';
  }
  if (totalQuestions > 0 && currentQuestion > 0 && totalMs > 0) {
    const expected = totalQuestions * (elapsedMs / totalMs);
    const diff = currentQuestion - expected;
    if (diff >= 1) {
      return `You are on question ${currentQuestion}. That is ahead of a steady pace — nice. Keep going gently, and bank a break if you need one.`;
    }
    if (diff >= -1) {
      return `You are on question ${currentQuestion}, right around a steady pace. One question at a time is exactly right.`;
    }
    return `You are on question ${currentQuestion}. A steady pace would be near question ${Math.max(1, Math.round(expected))}. No panic needed: pick the next one, or skip and return.`;
  }
  return 'Timer is running. Add total questions and your current question above if you would like a pace check.';
}
