// Pure text-breakdown logic for selected questions/instructions.
//
// This module has no DOM or chrome.* dependencies so it can be unit-tested
// in Node and reused by any UI surface. It only restates wording: question
// type, key words, negation warnings, and numbers. It never produces an
// answer.

const STOP_WORDS = new Set([
  'about', 'above', 'after', 'again', 'against', 'answer', 'because', 'below',
  'between', 'choice', 'choices', 'complete', 'correct', 'does', 'doing',
  'during', 'each', 'following', 'from', 'have', 'having', 'how', 'into', 'more',
  'other', 'question', 'select', 'should', 'some', 'statement', 'than',
  'that', 'the', 'their', 'there', 'these', 'they', 'this', 'those', 'true',
  'false', 'what', 'when', 'where', 'which', 'while', 'with', 'would', 'your'
]);

export function questionKind(text) {
  const lower = text.toLowerCase();
  if (/how many|calculate|compute|solve/.test(lower)) return 'a calculation question';
  if (/compare|contrast|difference between/.test(lower)) return 'a comparison question';
  if (/why|reason|cause/.test(lower)) return 'a “why” question';
  if (/explain|describe|discuss/.test(lower)) return 'an explanation question';
  if (/which|select|choose|best/.test(lower)) return 'a “pick the best one” question';
  if (/\bhow\b/.test(lower)) return 'a “how” question';
  if (/\bwhat\b/.test(lower)) return 'a “what” question';
  return 'a question';
}

export function keyTermsOf(text) {
  const words = text.toLowerCase().match(/[a-z][a-z'-]{2,}/g) || [];
  const counts = new Map();
  for (const word of words) {
    if (word.length < 5 || STOP_WORDS.has(word)) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  const frequent = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([word]) => word);

  const capitalised = text.match(/\b[A-Z][a-z]{2,}\b/g) || [];
  const uniqueCapitalised = [...new Set(capitalised)]
    .filter((word) => !STOP_WORDS.has(word.toLowerCase()))
    .slice(0, 6);

  const seen = new Set();
  const merged = [];
  for (const term of [...uniqueCapitalised, ...frequent]) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(term);
  }
  return merged.slice(0, 8);
}

export function breakdownText(rawText) {
  const text = String(rawText || '').trim().replace(/\s+/g, ' ');
  if (!text) return [];
  const steps = [];

  steps.push(`This looks like ${questionKind(text)}. First, say what it is asking in your own words.`);

  const negations = text.match(/\b(not|no|never|except|least|incorrect|false)\b/gi) || [];
  if (negations.length > 0) {
    const seen = [...new Set(negations.map((word) => word.toUpperCase()))];
    steps.push(`Slow down here: this contains ${seen.join(', ')}. Words like these flip the meaning, so read that part twice.`);
  }

  const terms = keyTermsOf(text);
  if (terms.length > 0) {
    steps.push(`Key words to hold onto: ${terms.join(', ')}.`);
  }

  const numbers = text.match(/\d[\d,.%/-]*/g) || [];
  if (numbers.length > 0) {
    steps.push(`Numbers or dates in it: ${[...new Set(numbers)].slice(0, 6).join(', ')}. Check units before you calculate.`);
  }

  const sentences = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [text];
  const longest = sentences.reduce((max, sentence) => {
    const count = sentence.trim().split(/\s+/).filter(Boolean).length;
    return count > max ? count : max;
  }, 0);
  if (longest >= 25) {
    steps.push('One part is long. Read it in chunks: stop at each comma or joining word and ask “what did that bit say?”');
  }

  steps.push('Tiny next step: cover the options for a moment, finish the sentence “They want me to…” in your own words, then uncover them.');
  steps.push('Breakdown only — no answer is given. You choose, at your pace.');
  return steps;
}
