// estimateTokens() counted four characters per token, the rate of English, in every
// script. A Chinese prompt came out at half its size, so ollama-eval sent one that did
// not fit the window, and Ollama cuts such a prompt without a word.
// Run: node --test tests/context-budget-scripts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_SAFETY_MARGIN, buildBudgetedPrompt } from '../lib/context-budget.mjs';
import { estimateTokens } from '../lib/estimate-tokens.mjs';

// Each with its count from the tokenizer of Qwen2.5, a model family Ollama serves.
const SAMPLES = {
  zh: ['我们正在招聘资深后端工程师，负责账务服务的设计与运维，熟悉分布式系统，并愿意指导两位同事。', 25],
  'zh-TW': ['我們正在尋找資深後端工程師，負責帳務服務的設計與維運，熟悉分散式系統，並願意指導兩位同事。', 33],
  ja: ['請求サービスの設計と運用を担当するシニアバックエンドエンジニアを募集します。分散システムの経験がある方を歓迎します。', 36],
  ko: ['청구 서비스의 설계와 운영을 맡을 시니어 백엔드 엔지니어를 찾습니다. 분산 시스템 경험이 있는 분을 환영합니다.', 44],
  ar: ['نبحث عن مهندس خلفيات أول يتولى تصميم خدمة الفوترة وتشغيلها ولديه خبرة في الأنظمة الموزعة.', 40],
  ru: ['Мы ищем старшего бэкенд-инженера, который отвечает за проектирование и эксплуатацию биллинга.', 34],
  uk: ['Ми шукаємо старшого бекенд-інженера, який відповідає за проєктування та експлуатацію білінгу.', 52],
};

test('the estimate follows the script, not only the length', () => {
  for (const [language, [text, tokens]] of Object.entries(SAMPLES)) {
    const estimate = estimateTokens(text);
    assert.ok(estimate >= tokens * 0.8, `${language}: ${estimate} for ${tokens} tokens`);
    // Higher is the safe side, but a prompt that fits must not be refused by far.
    assert.ok(estimate <= tokens * 1.7, `${language}: ${estimate} for ${tokens} tokens`);
  }
});

test('English keeps its rate, punctuation and symbols included', () => {
  assert.equal(estimateTokens('a \u2014 b \u201cc\u201d'), 3);
  assert.equal(estimateTokens('\u2550'.repeat(40)), 10);
  // An accented letter is half a token: 3/4 + 1/2.
  assert.equal(estimateTokens('Caf\u00e9'), 2);
});

test('a character outside the basic plane is one token, not two UTF-16 units', () => {
  // A Han character, a Deseret letter, a musical symbol, and a letter from the bold alphabet
  // that some postings use for headings. Qwen2.5 needs a token or more for each.
  for (const char of ['\u{20000}', '\u{10400}', '\u{1d11e}', '\u{1d5d4}']) {
    assert.equal(estimateTokens(char.repeat(100)), 100, char);
  }
});

test('an emoji and the Japanese length mark are a token each', () => {
  assert.equal(estimateTokens('\u{1f600}'.repeat(100)), 100);
  // A heart, an aeroplane and a warning sign are drawn in colour only behind U+FE0F. The three
  // tokenizers measured need one to four tokens for the pair.
  for (const char of ['\u2764', '\u2708', '\u26a0']) {
    assert.equal(estimateTokens(char.repeat(100)), 100, char);
    assert.equal(estimateTokens(`${char}\ufe0f`.repeat(100)), 150, char);
  }
  assert.equal(estimateTokens('スーパー'.repeat(100)), 400);
});

test('a Chinese prompt that does not fit is over budget, and the window named is enough', () => {
  const [sentence, tokens] = SAMPLES['zh-TW'];
  const jdText = sentence.repeat(500);
  const { budgetReport } = buildBudgetedPrompt({ jdText, maxTokens: 16384 });
  assert.equal(budgetReport.overBudget, true);
  assert.ok(budgetReport.neededMaxTokens - DEFAULT_SAFETY_MARGIN >= tokens * 500, `named ${budgetReport.neededMaxTokens}`);
});
