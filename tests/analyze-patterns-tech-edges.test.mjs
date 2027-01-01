import test from 'node:test';
import assert from 'node:assert/strict';
import { extractTechMentions, extractBlockerType } from '../analyze-patterns.mjs';

const blocker = (description) => extractBlockerType({ description, severity: 'hard stop' });

test('hyphenated Go requirements are kept, Go-to-market is not', () => {
  assert.deepEqual(extractTechMentions('Requires Go-based microservices experience'), ['Go']);
  assert.deepEqual(extractTechMentions('Owns the Go-to-market plan'), []);
  assert.equal(blocker('Requires Go-based microservices experience'), 'stack-mismatch');
});

test('Go followed by a purpose clause counts only in a language-use context', () => {
  assert.deepEqual(extractTechMentions('Experience using Go to build backend services'), ['Go']);
  assert.equal(extractTechMentions('Experience in Go to ship services').length, 1);
  assert.deepEqual(extractTechMentions('Go to production ownership expectations'), []);
  assert.deepEqual(extractTechMentions('Strong Go and Python'), ['Go', 'Python']);
});

test('"Go above and beyond" is the verb, not the language', () => {
  assert.deepEqual(extractTechMentions('Be a champion for our customers. Go above and beyond to support them'), []);
  assert.deepEqual(extractTechMentions('Experience with Go and Python'), ['Go', 'Python']);
});

test('ordinary rest / swift prose is not a stack blocker', () => {
  assert.equal(blocker('Must spend the rest of the week on-site'), 'onsite-requirement');
  assert.equal(blocker('Requires swift turnaround on-site'), 'onsite-requirement');
  assert.equal(blocker('Swift turnaround on-site'), 'onsite-requirement');
});

test('explicit REST and Swift requirements still read as a stack', () => {
  assert.equal(blocker('REST API experience'), 'stack-mismatch');
  assert.equal(blocker('Swift programming experience'), 'stack-mismatch');
  assert.deepEqual(extractTechMentions('Design REST services'), ['REST']);
});

test('the "go to market" idiom is prose even after a language-use word', () => {
  assert.deepEqual(extractTechMentions('Experience in Go to market strategy'), []);
  assert.deepEqual(extractTechMentions('Proficient in Go To Market planning'), []);
  assert.deepEqual(extractTechMentions('Owns the Go-To-Market plan'), []);
  assert.deepEqual(extractTechMentions('Go To Market lead'), []);
  assert.deepEqual(extractTechMentions('Experience using Go to build backend services'), ['Go']);
});

test('lowercase rest and swift count when the next word names the technology', () => {
  assert.deepEqual(extractTechMentions('rest API experience'), ['REST']);
  assert.deepEqual(extractTechMentions('swift programming experience'), ['Swift']);
  assert.equal(blocker('rest API experience'), 'stack-mismatch');
  assert.deepEqual(extractTechMentions('Must spend the rest of the week on-site'), []);
  assert.deepEqual(extractTechMentions('swift turnaround on-site'), []);
});

test('title-case language-use words still let "Go to" name the language', () => {
  assert.deepEqual(extractTechMentions('Experience With Go to build services'), ['Go']);
  assert.deepEqual(extractTechMentions('Using Go to build APIs'), ['Go']);
  assert.deepEqual(extractTechMentions('Proficient In Go to ship'), ['Go']);
  assert.deepEqual(extractTechMentions('Experience In Go To Market strategy'), []);
});

test('"swift development of ..." is prose and falls through to the on-site check', () => {
  assert.equal(blocker('Requires swift development of sales strategies on-site'), 'onsite-requirement');
});

test('lowercase "swift" follows a context rule, in both directions', () => {
  const cases = [
    ['swift development', ['Swift']],
    ['swift developers', ['Swift']],
    ['swift engineers wanted', ['Swift']],
    ['swift code', ['Swift']],
    ['swift programming', ['Swift']],
    ['swift ios team', ['Swift']],
    ['swift development experience', ['Swift']],
    ['swift development cycles', []],
    ['swift development turnaround', []],
    ['swift development delivery', []],
    ['swift development iteration', []],
    ['swift development of iOS applications', ['Swift']],
    ['swift development of mobile apps', ['Swift']],
    ['swift development of software', ['Swift']],
    ['swift development of sales strategies', []],
    ['swift development process', []],
    ['swift development strategy', []],
    ['swift code reviews', []],
    ['swift code of conduct', []],
    ['swift turnaround', []],
    ['a swift onboarding', []],
    ['we need swift iteration', []],
  ];
  for (const [text, want] of cases) {
    assert.deepEqual(extractTechMentions(text), want, text);
  }
});

test('"swift development of iOS applications" is a stack requirement, the sales phrase is not', () => {
  assert.equal(blocker('Requires swift development of iOS applications'), 'stack-mismatch');
  assert.equal(blocker('Requires swift development of sales strategies on-site'), 'onsite-requirement');
});
