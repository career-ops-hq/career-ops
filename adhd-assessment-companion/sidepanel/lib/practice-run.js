// Pure run-state logic for a practice test.
//
// A practice run must behave like the real assessment: one question per
// screen, a single clock for the whole set, no going back, and a skipped
// question scored as wrong. All of that is state, so it lives here where it
// can be unit-tested without a DOM.

export const RUN_STATUS = { EMPTY: 'empty', RUNNING: 'running', FINISHED: 'finished' };

/**
 * Start a run. One clock covers the whole set, and it is absolute (endsAt)
 * so closing and reopening the panel does not buy extra time.
 */
export function createRun({ questions, minutes, now = Date.now() }) {
  const list = Array.isArray(questions) ? questions : [];
  const totalMs = Math.max(0, Number(minutes) || 0) * 60000;
  if (!list.length) {
    return {
      questions: [],
      index: 0,
      answers: {},
      status: RUN_STATUS.EMPTY,
      startedAt: now,
      endsAt: now,
      totalMs: 0
    };
  }
  return {
    questions: list,
    index: 0,
    answers: {},
    status: RUN_STATUS.RUNNING,
    startedAt: now,
    endsAt: now + totalMs,
    totalMs
  };
}

/** The question currently on screen, or null when the run is over. */
export function currentQuestion(state) {
  if (!state || !state.questions.length) return null;
  return state.questions[state.index] || null;
}

/**
 * Answer a question and move on. There is no going back.
 *
 * `questionNumber` is the question the caller believes is on screen. It is
 * checked against the run so a stale click (a double-click on a button that
 * has already been replaced) cannot answer the next question by accident.
 *
 * An empty label is a skip, which scores as wrong.
 */
export function answerCurrent(state, label, questionNumber) {
  if (!state || state.status !== RUN_STATUS.RUNNING) return state;
  const question = currentQuestion(state);
  if (!question) return { ...state, status: RUN_STATUS.FINISHED };

  // A stale click from a question that has already been submitted.
  if (questionNumber !== undefined && Number(questionNumber) !== question.number) {
    return state;
  }

  // If this question already has an answer, it is already submitted and
  // cannot be changed — there is no going back.
  if (Object.prototype.hasOwnProperty.call(state.answers, String(question.number))) {
    return state;
  }

  const answers = { ...state.answers };
  const key = String(question.number);
  answers[key] = label ? String(label).toUpperCase() : '';

  const nextIndex = state.index + 1;
  const done = nextIndex >= state.questions.length;
  return {
    ...state,
    answers,
    index: nextIndex,
    status: done ? RUN_STATUS.FINISHED : RUN_STATUS.RUNNING
  };
}

/** Skip the current question. Counts as wrong, like the real thing. */
export function skipCurrent(state) {
  return answerCurrent(state, '');
}

/** Force the run to end (clock ran out, or the user stopped). */
export function finishRun(state) {
  if (!state) return state;
  return { ...state, status: RUN_STATUS.FINISHED };
}

/** Milliseconds left on the single set-wide clock. */
export function remainingMs(state, now = Date.now()) {
  if (!state) return 0;
  return Math.max(0, state.endsAt - now);
}

/** True when the clock has run out. */
export function isOutOfTime(state, now = Date.now()) {
  return remainingMs(state, now) <= 0;
}

/**
 * Progress snapshot for the UI: which question, how many done, time left,
 * and the pace the user must hold to finish.
 */
export function runProgress(state, now = Date.now()) {
  if (!state) {
    return { index: 0, total: 0, answered: 0, remaining: 0, remainingMs: 0, perQuestionMs: 0, urgent: false };
  }
  const total = state.questions.length;
  const answered = Object.keys(state.answers).length;
  const remaining = Math.max(0, total - state.index);
  const left = remainingMs(state, now);
  // Pace is always time-left over questions-left. Deriving it from the
  // average so far instead would hide urgency on a slow start.
  const perQuestionMs = remaining > 0 ? left / remaining : 0;
  return {
    index: state.index,
    total,
    answered,
    remaining,
    remainingMs: left,
    perQuestionMs,
    // Under 20 seconds per remaining question is the point of no return.
    urgent: remaining > 0 && perQuestionMs < 20000
  };
}

/**
 * One sentence of advice for right now. Kept short and non-judgmental.
 */
export function paceAdvice(progress, clockText) {
  if (!progress.total) return 'No questions in this run.';
  if (progress.remaining === 0) return 'That is every question. Let us score it.';
  if (progress.urgent) {
    return `Speed up: about ${Math.max(5, Math.round(progress.perQuestionMs / 1000))} seconds left per question and ${clockText} on the clock. Always pick something — a blank is a wrong answer.`;
  }
  return `${clockText} left for ${progress.remaining} question${progress.remaining === 1 ? '' : 's'}. That is about ${Math.max(5, Math.round(progress.perQuestionMs / 1000))} seconds each.`;
}
