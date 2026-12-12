// Practice-test engine: mirrors the structure of a timed cognitive
// assessment (TestGorilla-style) so the user can rehearse the real thing.
//
// Pure logic only — no DOM, no chrome.* — so it can be unit-tested in Node.
//
// The point is training, not lookup: the user answers first, then sees the
// worked explanation, and the engine reports which question type is costing
// them time and points.

/**
 * The cognitive-ability test formats used by major hiring assessment
 * platforms (TestGorilla's cognitive library), with the time budget and
 * question count each one actually uses.
 *
 * `skills` are the sub-skills that test really contains. The practice
 * engine rotates through them, because the real test does too — and
 * knowing which sub-skill is costing you points is the whole point.
 */
export const TEST_TYPES = [
  {
    id: 'numerical',
    name: 'Numerical reasoning',
    minutes: 10,
    count: 12,
    blurb: 'Number patterns, fractions and percentages, text and tables, charts and graphs.',
    skills: ['number patterns', 'fractions and percentages', 'text and tables', 'charts and graphs']
  },
  {
    id: 'verbal',
    name: 'Verbal reasoning',
    minutes: 10,
    count: 15,
    blurb: 'Word analogies first, then short texts marked True, False or Cannot be determined.',
    skills: ['word analogies', 'true false cannot say', 'reading inference'],
    threeWay: true
  },
  {
    id: 'critical',
    name: 'Critical thinking',
    minutes: 12,
    count: 12,
    blurb: 'Syllogisms, statement relationships, assumptions, strengthen or weaken. The hardest cognitive test.',
    skills: ['syllogisms', 'statement relationships', 'assumptions', 'strengthen or weaken']
  },
  {
    id: 'logical',
    name: 'Logical reasoning',
    minutes: 10,
    count: 12,
    blurb: 'Rule-based puzzles: sequences, schedules, orderings and deductions.',
    skills: ['sequences', 'ordering puzzles', 'schedules', 'deductions']
  },
  {
    id: 'attention',
    name: 'Attention to detail (textual)',
    minutes: 12,
    count: 16,
    blurb: 'Count versions of a snippet, count differences between two sentences, find the contradiction.',
    skills: ['counting versions', 'counting differences', 'contradiction spotting']
  },
  {
    id: 'problem',
    name: 'Problem solving',
    minutes: 9,
    count: 12,
    blurb: 'Scheduling and rate problems, ordering puzzles with rules, filtering tables.',
    skills: ['scheduling', 'rate problems', 'ordering puzzles', 'table filtering']
  },
  {
    id: 'abstract',
    name: 'Abstract reasoning',
    minutes: 10,
    count: 15,
    blurb: 'Figure series where four panels change by a rule and you pick the fifth.',
    skills: ['rotation', 'reflection', 'combination', 'progression']
  },
  {
    id: 'spatial',
    name: 'Spatial reasoning',
    minutes: 10,
    count: 12,
    blurb: 'Turn solids of cubes in your head, fold nets into cubes, fit flat pieces into a shape.',
    skills: ['solid rotation', 'folding nets', 'shape assembly', 'figure series']
  },
  {
    id: 'rci',
    name: 'RCI (Rapid Cognitive Index)',
    minutes: 10,
    count: 30,
    blurb: 'Fast general screener: verbal, then abstract, then numerical. Ten of each.',
    skills: ['verbal', 'abstract', 'numerical']
  },
  {
    id: 'mechanical',
    name: 'Mechanical reasoning',
    minutes: 10,
    count: 21,
    blurb: 'Force and movement, velocity, levers, beams, belts and meshed gears.',
    skills: ['force and movement', 'velocity', 'levers', 'gears and wheels']
  },
  {
    id: 'reading',
    name: 'Reading comprehension',
    minutes: 13,
    count: 12,
    blurb: 'One passage per question: what it implies, what it refers to, which statement is true.',
    skills: ['inference', 'reference', 'true statement']
  },
  {
    id: 'mathcalc',
    name: 'Basic math calculations',
    minutes: 10,
    count: 15,
    blurb: 'Three-digit add, subtract, multiply, divide set as equations with a blank.',
    skills: ['addition', 'subtraction', 'multiplication', 'division'],
    typed: true
  },
  {
    id: 'mathdouble',
    name: 'Basic double-digit math',
    minutes: 10,
    count: 15,
    blurb: 'Missing numbers in sums, multiples and products, minutes between clock times, rounding.',
    skills: ['missing number', 'multiples and products', 'clock times', 'rounding']
  },
  {
    id: 'mathinter',
    name: 'Intermediate math',
    minutes: 10,
    count: 15,
    blurb: 'Half fractions and decimals, half percentages, rates, ratios, durations.',
    skills: ['fractions and decimals', 'percentages', 'rates', 'ratios']
  },
  {
    id: 'instructions',
    name: 'Understanding instructions',
    minutes: 10,
    count: 15,
    blurb: 'Workplace policies to follow to the letter, sometimes with select-all-that-apply.',
    skills: ['policy application', 'multi-select', 'rule checking'],
    multiSelect: true
  },
  {
    id: 'computational',
    name: 'Computational thinking',
    minutes: 10,
    count: 12,
    blurb: 'Encode a list as runs, trace a step-by-step method, pick the matching abstraction.',
    skills: ['run length encoding', 'tracing a method', 'abstraction']
  }
];

export const OPTION_LABELS = ['A', 'B', 'C', 'D'];

export function testTypeById(id) {
  return TEST_TYPES.find((type) => type.id === id) || null;
}

/**
 * The prompt that asks the model for a practice set in the delimited
 * plain-text format the parser below understands. Deliberately NOT JSON:
 * a reasoning model follows a labelled text format far more reliably.
 */
export function buildPracticeSetPrompt({ testType, count }) {
  const type = testTypeById(testType);
  if (!type) throw new Error(`Unknown test type: ${testType}`);
  const total = Math.max(1, Math.min(30, Number(count) || type.count));

  const skillList = type.skills.join(', ');

  const system = [
    `You write practice questions for a timed ${type.name} test used in job hiring assessments.`,
    `The real test has ${total} questions and lasts ${type.minutes} minutes, one question per screen, no going back, and a skipped question counts as wrong.`,
    `Focus on these sub-skills, which are what this test actually contains: ${skillList}.`,
    'Rotate through the sub-skills across the set so the practice matches the real mix.',
    'Difficulty: the level a mid-level applicant faces. Short stems, no essays.',
    '',
    'Output EXACTLY this format for each question, and nothing else:',
    'Q<number> | <skill tag, exactly one of the sub-skills above>',
    '<the question stem on one or more lines>',
    'A) <option>',
    'B) <option>',
    'C) <option>',
    'D) <option>',
    'ANSWER: <A|B|C|D>',
    'WHY: <one sentence explaining why that option is right>',
    '===',
    '',
    'Rules: exactly 4 options A-D. The stem must contain everything needed to answer.',
    'No commentary before or after the questions.'
  ].join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: `Write ${total} ${type.name} questions now.` }
  ];
}

/**
 * Strip the model's reasoning block.
 *
 * A reasoning model drafts its whole answer inside <think>...</think> before
 * writing the real one. If the response was cut off mid-reasoning, the block
 * is never closed, so an unterminated <think> is removed to the end instead.
 */
export function stripThinking(raw) {
  const text = String(raw || '');
  const withoutClosed = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  if (!/<think>/i.test(withoutClosed)) return withoutClosed.trim();
  // Unterminated reasoning block: everything from <think> onward is the
  // draft, so drop it all.
  return withoutClosed.replace(/<think>[\s\S]*$/i, '').trim();
}

/**
 * Parse a practice set out of the model's reply.
 * Tolerant of reasoning tags, stray blank lines and a missing trailing
 * separator. Returns { questions, errors }.
 */
export function parsePracticeSet(raw, expectedCount) {
  const text = stripThinking(raw).replace(/^```[a-z]*$/gim, '').trim();

  const questions = [];
  const errors = [];

  const blocks = text.split(/^={3,}\s*$/m);
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;

    const lines = trimmed.split(/\r?\n/);
    const header = lines[0] || '';
    const headerMatch = header.match(/^Q\s*(\d+)\s*(?:\||\s)\s*(.*)$/i);
    if (!headerMatch) {
      if (questions.length) errors.push('Skipped a block with no question header.');
      continue;
    }

    const skill = (headerMatch[2] || '').replace(/[|]+$/, '').trim().toLowerCase() || 'general';
    const body = lines.slice(1);

    const options = {};
    const stemLines = [];
    let answer = '';
    let why = '';

    for (const line of body) {
      const optionMatch = line.match(/^\s*([A-D])\s*[).:]\s*(.*)$/);
      if (optionMatch) {
        options[optionMatch[1].toUpperCase()] = optionMatch[2].trim();
        continue;
      }
      const answerMatch = line.match(/^\s*ANSWER\s*:\s*([A-D])\b/i);
      if (answerMatch) {
        answer = answerMatch[1].toUpperCase();
        continue;
      }
      const whyMatch = line.match(/^\s*WHY\s*:\s*(.*)$/i);
      if (whyMatch) {
        why = whyMatch[1].trim();
        continue;
      }
      if (!answer && !why) stemLines.push(line.trim());
    }

    const stem = stemLines.join(' ').trim();
    const optionCount = OPTION_LABELS.filter((label) => options[label]).length;

    if (!stem) {
      errors.push(`Question ${headerMatch[1]} had no stem.`);
      continue;
    }
    if (optionCount !== 4) {
      errors.push(`Question ${headerMatch[1]} had ${optionCount} of 4 options.`);
      continue;
    }
    if (!OPTION_LABELS.includes(answer)) {
      errors.push(`Question ${headerMatch[1]} had no valid answer.`);
      continue;
    }

    const question = {
      number: Number(headerMatch[1]),
      skill,
      stem,
      options,
      answer,
      why
    };

    // The same question can appear twice when the model restates it (a
    // draft inside the reasoning block, then the real one). The later
    // version wins, because that is the one the model settled on.
    const existing = questions.findIndex((q) => q.number === question.number);
    if (existing === -1) {
      questions.push(question);
    } else {
      questions[existing] = question;
    }
  }

  questions.sort((a, b) => a.number - b.number);

  const wanted = Number(expectedCount);
  if (Number.isFinite(wanted) && wanted > 0 && questions.length < wanted) {
    errors.push(`Only ${questions.length} of ${wanted} questions came back usable.`);
  }

  return { questions, errors };
}

/**
 * Score a completed run. A skipped question counts as wrong, exactly like
 * the real thing. Wrong answers carry no extra penalty.
 */
export function scorePractice(questions, answers) {
  const given = answers || {};
  const results = questions.map((question) => {
    const userAnswer = given[question.number] || '';
    const skipped = !userAnswer;
    const correct = !skipped && userAnswer === question.answer;
    return {
      number: question.number,
      skill: question.skill,
      stem: question.stem,
      options: question.options,
      userAnswer,
      correctAnswer: question.answer,
      why: question.why,
      skipped,
      correct
    };
  });

  const total = results.length;
  const correctCount = results.filter((r) => r.correct).length;
  const skippedCount = results.filter((r) => r.skipped).length;

  // Group by skill so we can name the weak spot, not just the score.
  const bySkill = new Map();
  for (const result of results) {
    const key = result.skill || 'general';
    if (!bySkill.has(key)) bySkill.set(key, { skill: key, total: 0, correct: 0, skipped: 0 });
    const bucket = bySkill.get(key);
    bucket.total += 1;
    if (result.correct) bucket.correct += 1;
    if (result.skipped) bucket.skipped += 1;
  }

  const weakAreas = [...bySkill.values()]
    .map((bucket) => ({
      skill: bucket.skill,
      total: bucket.total,
      correct: bucket.correct,
      skipped: bucket.skipped,
      percent: bucket.total ? Math.round((bucket.correct / bucket.total) * 100) : 0
    }))
    .sort((a, b) => a.percent - b.percent || b.total - a.total);

  return {
    results,
    total,
    correctCount,
    skippedCount,
    wrongCount: total - correctCount - skippedCount,
    percent: total ? Math.round((correctCount / total) * 100) : 0,
    weakAreas
  };
}

/**
 * Plain-language summary of a run, for the ADHD reader: one thing to fix.
 */
export function summariseRun(score, testType) {
  const name = testType ? testType.name : 'this test';
  if (!score.total) return `No questions were scored for ${name}.`;

  const worst = score.weakAreas[0];
  const base = `You scored ${score.correctCount} of ${score.total} (${score.percent}%) on ${name}.`;

  if (score.skippedCount > 0) {
    return `${base} You left ${score.skippedCount} blank, and a blank counts as wrong — so always pick something, even a guess.`;
  }
  if (worst && worst.percent < 60) {
    return `${base} Your weakest area was ${worst.skill} (${worst.percent}%). Practise that one next — it is where the points are.`;
  }
  if (score.percent >= 80) {
    return `${base} That is a strong run. Keep the pace up and you are in good shape.`;
  }
  return `${base} The pattern to watch is ${worst ? worst.skill : 'speed'} — practise a few more of those.`;
}
