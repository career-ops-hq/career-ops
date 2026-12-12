// Pure tutor logic: option splitting, prompt construction, reply parsing,
// and live-assessment detection.
//
// No DOM and no chrome.* dependencies, so it can be unit-tested in Node.
// This module builds STUDY material only — it never reads a live test's
// answer key and never touches an answer input.

export const TUTOR_MODES = { COACH: 'coach', ANSWER: 'answer' };

// Matches a line that starts an option, e.g. "A) text", "(B) text", "c. text".
const OPTION_LINE = /^\s*(?:\(?([A-Ha-h])\)|([A-Ha-h])[.)]|([A-Ha-h])\s*[:\-])\s+(.+)$/;

/**
 * Split a selected block into a question stem and its options.
 * A block with fewer than two option-looking lines is treated as a bare question.
 */
export function splitQuestionAndOptions(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return { question: '', options: [] };

  const lines = text.split(/\r?\n/);
  const options = [];
  let firstOptionIndex = -1;

  lines.forEach((line, index) => {
    const match = line.match(OPTION_LINE);
    if (!match) return;
    const label = (match[1] || match[2] || match[3] || '').toUpperCase();
    const body = (match[4] || '').trim();
    if (!body) return;
    if (firstOptionIndex === -1) firstOptionIndex = index;
    options.push({ label, text: body });
  });

  if (options.length < 2) return { question: text, options: [] };

  const stem = lines.slice(0, firstOptionIndex).join('\n').trim();
  return { question: stem || text, options };
}

/**
 * Parse an "Options" textarea. Accepts "A) text" or bare "text" lines.
 */
export function parseOptionsInput(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return [];
  const options = [];
  text.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const match = trimmed.match(OPTION_LINE);
    if (match) {
      options.push({
        label: (match[1] || match[2] || match[3] || '').toUpperCase(),
        text: (match[4] || '').trim()
      });
      return;
    }
    options.push({ label: String.fromCharCode(65 + options.length), text: trimmed });
  });
  return options.filter((option) => option.text);
}

/**
 * Build the chat messages for the tutor.
 *
 * COACH mode never states the answer — it gives one next hint.
 * ANSWER mode states the answer first, then justifies it.
 */
export function buildTutorMessages({ question, options = [], mode = TUTOR_MODES.ANSWER, context = '' }) {
  const coach = mode === TUTOR_MODES.COACH;

  const system = [
    'You are a calm, precise study tutor. The reader is an adult with ADHD preparing for an exam or assessment.',
    'Write in short plain sentences. No filler, no restating the question back, no emoji.',
    coach
      ? 'COACH MODE: do NOT state the final answer and do NOT name the winning option. Give ONE next smallest useful hint, then stop.'
      : 'ANSWER MODE: state the answer first and clearly, then justify it.',
    'If the question is ambiguous, state the assumption you are making.',
    'For multiple choice, refer to options by their letter.',
    'Reply using exactly these lines and nothing else:',
    coach ? 'NEXT STEP: <one hint>' : 'ANSWER: <the answer, or the option letter plus its text>',
    'REASONING:',
    '- <step>',
    '- <step>',
    'KEY IDEA: <the generalisable lesson>',
    'CONFIDENCE: high | medium | low',
    'CAVEAT: <only if something is genuinely uncertain, otherwise omit this line>'
  ].join('\n');

  const parts = [];
  if (context) parts.push(`Context: ${context}`);
  parts.push(`Question: ${question}`);
  if (options.length) {
    parts.push(`Options:\n${options.map((o) => `${o.label}) ${o.text}`).join('\n')}`);
  }

  return [
    { role: 'system', content: system },
    { role: 'user', content: parts.join('\n\n') }
  ];
}

/**
 * Parse the tutor's reply into structured parts. Tolerant of missing sections.
 */
export function parseTutorReply(raw) {
  // Reasoning models wrap their deliberation in <think>...</think>. Strip it
  // before parsing so it never leaks into the answer the user reads.
  const text = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const result = {
    answer: '',
    nextStep: '',
    reasoning: [],
    keyIdea: '',
    confidence: '',
    caveat: '',
    raw: text
  };
  if (!text) return result;

  const push = (line, section) => {
    const value = line.trim();
    if (!value) return;
    if (section === 'answer') result.answer = result.answer ? `${result.answer}\n${value}` : value;
    else if (section === 'nextStep') result.nextStep = result.nextStep ? `${result.nextStep}\n${value}` : value;
    else if (section === 'reasoning') {
      result.reasoning.push(value.replace(/^[-*•]\s*/, '').replace(/^\d+[.)]\s*/, ''));
    } else if (section === 'keyIdea') result.keyIdea = result.keyIdea ? `${result.keyIdea}\n${value}` : value;
    else if (section === 'confidence') result.confidence = value.toLowerCase();
    else if (section === 'caveat') result.caveat = result.caveat ? `${result.caveat}\n${value}` : value;
    else if (!result.answer && !/^(reasoning|key idea|confidence|caveat|next step)\s*:/i.test(value)) {
      result.answer = value;
    }
  };

  let section = 'top';
  for (const line of text.split(/\r?\n/)) {
    const header = line.match(/^\s*(ANSWER|NEXT STEP|REASONING|KEY IDEA|CONFIDENCE|CAVEAT)\s*:\s*(.*)$/i);
    if (header) {
      const key = header[1].toUpperCase();
      const rest = header[2] || '';
      if (key === 'ANSWER') section = 'answer';
      else if (key === 'NEXT STEP') section = 'nextStep';
      else if (key === 'REASONING') section = 'reasoning';
      else if (key === 'KEY IDEA') section = 'keyIdea';
      else if (key === 'CONFIDENCE') section = 'confidence';
      else if (key === 'CAVEAT') section = 'caveat';
      if (rest) push(rest, section);
      continue;
    }
    push(line, section);
  }

  return result;
}

// Host patterns for platforms that run live, monitored hiring assessments.
// Used only to WARN the user, never to unlock or block behaviour.
const LIVE_ASSESSMENT_HOSTS = [
  { kind: 'TestGorilla', pattern: /(^|\.)testgorilla\.com$/i },
  { kind: 'HireVue', pattern: /(^|\.)hirevue\.com$/i },
  { kind: 'SHL', pattern: /(^|\.)shl-verify\.com$/i },
  { kind: 'Cut-e', pattern: /(^|\.)cut-e\.com$/i },
  { kind: 'Arctic Shores', pattern: /(^|\.)arctic\.sh$/i },
  { kind: 'Metaview', pattern: /(^|\.)metaview\.com$/i },
  { kind: 'Unveris', pattern: /(^|\.)unveris\.com$/i },
  { kind: 'Pymetrics', pattern: /(^|\.)pymetrics\.com$/i },
  { kind: 'AssessmentDay', pattern: /(^|\.)assessmentday\.co\.uk$/i }
];

/**
 * Build the chat messages that explain a question the user got wrong.
 * This is the tutoring layer on top of the practice engine: the score says
 * what happened, this says why and what to notice next time.
 */
export function buildExplanationMessages({ question, options = [], userAnswer = '', correctAnswer = '', skill = '', context = '' }) {
  const system = [
    'You are a calm, precise study tutor. The reader is an adult with ADHD studying for a timed assessment.',
    'They answered a practice question wrong. Explain the reasoning, not just the answer.',
    'Write in short plain sentences. No filler, no restating the question back, no emoji.',
    'First give the correct answer plainly. Then give the step-by-step reasoning that reaches it.',
    'Then name the generalisable pattern so they can spot it next time.',
    'Then give ONE concrete tactic for this exact kind of question.',
    'Reply using exactly these lines and nothing else:',
    'ANSWER: <the correct answer>',
    'REASONING:',
    '- <step>',
    '- <step>',
    'KEY IDEA: <the generalisable lesson>',
    'NEXT TIME: <one concrete tactic>'
  ].join('\n');

  const parts = [];
  if (context) parts.push(`Context: ${context}`);
  parts.push(`Question: ${question}`);
  if (options.length) {
    parts.push(`Options:\n${options.map((o) => `${o.label}) ${o.text}`).join('\n')}`);
  }
  if (skill) parts.push(`Sub-skill being tested: ${skill}`);
  if (userAnswer) parts.push(`Their answer: ${userAnswer} (this was wrong)`);
  if (correctAnswer) parts.push(`The correct answer is: ${correctAnswer}`);

  return [
    { role: 'system', content: system },
    { role: 'user', content: parts.join('\n\n') }
  ];
}

/**
 * Parse the explanation reply into its parts.
 */
export function parseExplanationReply(raw) {
  const text = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const result = { answer: '', reasoning: [], keyIdea: '', nextTime: '', raw: text };
  if (!text) return result;

  let section = 'top';
  const push = (line) => {
    const value = line.trim();
    if (!value) return;
    if (section === 'answer') result.answer = result.answer ? `${result.answer}\n${value}` : value;
    else if (section === 'reasoning') {
      result.reasoning.push(value.replace(/^[-*•]\s*/, '').replace(/^\d+[.)]\s*/, ''));
    } else if (section === 'keyIdea') result.keyIdea = result.keyIdea ? `${result.keyIdea}\n${value}` : value;
    else if (section === 'nextTime') result.nextTime = result.nextTime ? `${result.nextTime}\n${value}` : value;
    else if (!result.answer) result.answer = value;
  };

  for (const line of text.split(/\r?\n/)) {
    const header = line.match(/^\s*(ANSWER|REASONING|KEY IDEA|NEXT TIME)\s*:\s*(.*)$/i);
    if (header) {
      const key = header[1].toUpperCase();
      const rest = header[2] || '';
      if (key === 'ANSWER') section = 'answer';
      else if (key === 'REASONING') section = 'reasoning';
      else if (key === 'KEY IDEA') section = 'keyIdea';
      else if (key === 'NEXT TIME') section = 'nextTime';
      if (rest) push(rest);
      continue;
    }
    push(line);
  }

  return result;
}

/**
 * Detect whether a URL looks like a live, monitored assessment platform.
 * Returns a warning descriptor; the caller decides what to do with it.
 */
export function detectAssessmentContext(url) {
  const empty = { isLiveAssessment: false, kind: null, host: null };
  if (!url) return empty;
  let host;
  try {
    host = new URL(url).hostname;
  } catch (error) {
    return empty;
  }
  if (!host) return empty;
  for (const entry of LIVE_ASSESSMENT_HOSTS) {
    if (entry.pattern.test(host)) {
      return { isLiveAssessment: true, kind: entry.kind, host };
    }
  }
  return { isLiveAssessment: false, kind: null, host };
}
