// tests/match-star-scoring.test.mjs — match-star.mjs scores a STAR story against an
// interview question: 3 points for a word in the tags, 2 in the title, 1 in the
// action or result, and 2 for a tag the job description names.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseStories, score, tokenize } from '../match-star.mjs';

const STORY_BANK = `
### [Leadership] Led cross-functional rollout under deadline

**Source:** Work
**S (Situation):** Our team had 3 weeks to ship a platform migration affecting 6 departments.
**T (Task):** I was asked to coordinate across engineering, ops, and comms with no formal authority.
**A (Action):** I mapped dependencies, ran daily standups, and escalated blockers to leadership.
**R (Result):** Shipped on time, zero downtime, positive feedback from all department leads.
**Reflection:** Influence without authority is the real skill.
**Best for questions about:** leadership, project management, cross-functional collaboration, deadline pressure

### [Conflict] Resolved a data pipeline disagreement with a senior engineer

**Source:** Work
**S (Situation):** A senior engineer wanted to rewrite our ETL in Spark; I thought it was premature.
**T (Task):** Present my case without creating a political problem.
**A (Action):** I pulled query benchmarks and showed the bottleneck was upstream, not the pipeline itself.
**R (Result):** Team agreed to a targeted fix; saved 6 weeks of rewrite work.
**Reflection:** Data beats seniority.
**Best for questions about:** conflict resolution, disagreement, data-driven decision making, stakeholder management
`.trim();

const story = (fields) => ({ title: '', theme: '', action: '', result: '', tags: [], ...fields });
const points = (fields, question, jd = '') => score(story(fields), tokenize(question), tokenize(jd));

test('a question picks the story about its subject', () => {
  const stories = parseStories(STORY_BANK);
  assert.equal(stories.length, 2);
  const scores = (question) => stories.map((s) => score(s, tokenize(question), []));
  const [leadership, other] = scores('Tell me about a time you led a project under deadline pressure');
  assert.ok(leadership > other, `${leadership} > ${other}`);
  const [unrelated, conflict] = scores('Describe a conflict or disagreement with a colleague');
  assert.ok(conflict > unrelated, `${conflict} > ${unrelated}`);
});

test('a word counts most in the tags, then the title, then the action or result', () => {
  assert.equal(points({ tags: ['stakeholder management'] }, 'stakeholder management'), 6);
  assert.equal(points({ tags: ['leadership'] }, 'leadership'), 3);
  assert.equal(points({ title: 'Leadership rollout' }, 'leadership'), 2);
  assert.equal(points({ theme: 'Leadership' }, 'leadership'), 2);
  assert.equal(points({ action: 'Showed leadership' }, 'leadership'), 1);
  assert.equal(points({ result: 'Leadership agreed' }, 'leadership'), 1);
  assert.equal(points({ tags: ['leadership'] }, 'budget', 'We value leadership'), 2, 'a tag the job description names');
});

test('a common word or part of a longer word is not a match', () => {
  assert.equal(points({ tags: ['about time'], title: 'About the time' }, 'Tell me about a time'), 0);
  assert.equal(points({ tags: ['maintainability'] }, 'ai'), 0);
});

// #2847: tokenize() kept only a-z and 0-9, so a story bank in another script scored 0.
test('stories and questions in a non-Latin script match each other', () => {
  const russian = {
    title: 'Миграция платежей', theme: 'платежи', tags: ['платежи'],
    action: 'Возглавил миграцию платёжной платформы', result: 'Снизил отказы',
  };
  assert.ok(points(russian, 'Расскажите о миграции платежей') > 0);
  assert.equal(points(russian, 'Расскажите о найме команды'), 0);

  // Without the combining vowel signs, a Hindi word breaks into pieces.
  assert.deepEqual(tokenize('भुगतान माइग्रेशन'), ['भुगतान', 'माइग्रेशन']);
  assert.ok(points({ title: 'भुगतान माइग्रेशन', tags: ['भुगतान'] }, 'मुझे भुगतान माइग्रेशन के बारे में बताएं') > 0);
});
