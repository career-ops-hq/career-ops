// tests/contact-extract-sender-type.test.mjs — the contact type is the sender's.
//
// A recruiter who writes "I shared your profile with the hiring manager" was saved
// to data/contacts.tsv as the hiring manager.
// Run: node --test tests/contact-extract-sender-type.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { inferContactType } from '../contact-extract.mjs';

const CASES = {
  recruiter: [
    'Hi Sam,\nI shared your profile with the hiring manager and they would love to talk.\n\nJane Doe\nSenior Recruiter, Acme',
    'I shared your profile with the hiring manager.',
    "This is Jane from Acme. This is the hiring manager's decision.",
    "I'm the hiring manager's assistant.",
    'I am the recruiter for the hiring manager.',
    "I'm a recruiter supporting a hiring manager.",
    'I am the former hiring manager for this role.',
    'I am the assistant hiring manager.',
    'I am the new hiring manager assistant.\n\nJane Doe\nRecruiter, Acme',
    'I am Engineering Hiring Manager Assistant.',
    'I am the HR partner supporting hiring manager Bob Smith.\n\nJane Doe\nSenior Recruiter, Acme',
    'I am your point person between hiring manager and candidates.',
    'I am the person organizing hiring manager interviews.\n\nJane Doe\nSenior Recruiter, Acme',
    'I am the contact for scheduling hiring manager calls.',
    'I am the one scheduling hiring manager screens.',
    'I am your contact regarding hiring manager feedback.',
    'I am the new hiring manager interview coordinator.',
    'This is Jane, the hiring manager assistant.',
    "I'm NOT Your Hiring Manager.\n\nJane Doe\nRecruiter, Acme",
    'I am Not The Hiring Manager.',
    'Hi Sam, I have feedback from the hiring manager on your interview.',
    'This is Jane, I work with the hiring manager.',
    '> This is Bob, the hiring manager for this role.\n\nThank you, we will be in touch.',
    'The hiring manager will contact you next week.',
    'Schedule:\n10:00 Interview with the hiring manager\n11:00 Interview with your hiring manager',
    'If selected, the hiring manager for this role will contact you.',
    'Hi Sam,\nYou will meet the hiring manager and the interview panel.\n\nJane Doe\nTalent Acquisition Partner',
    'Your interviewer will be Bob Smith.\n\nBest,\nJane Doe | Recruiting Coordinator',
    'Hi Sam,\nI will let the hiring manager know.\n\nJane\n\n> Regards,\n> Bob\n> Hiring Manager',
  ],
  'hiring-manager': [
    "Hi Sam, I'm the hiring manager for this role.",
    'Hi Sam, I’m the hiring manager. Our recruiter will write to you.',
    'I am your hiring manager at Acme.',
    'I am the new hiring manager for this role.',
    'I am the Engineering Hiring Manager for this role.',
    'I am Engineering Hiring Manager for this role.',
    'This is Bob, the hiring manager for this role.',
    'This is Jane van der Meer, the hiring manager for this role.',
    'Hi Sam, my name is Jane Doe from Acme, hiring manager for this role.',
    'As the hiring manager, I would like to thank you.',
    'Thank you for your time.\n\nJane Doe\nHiring Manager',
    'Thank you for your time.\n\nJane Doe, Hiring Manager, Acme',
    'Thank you for your time.\n\nJane Doe | Hiring Manager | Acme',
    'Regards, the Hiring Manager for this role',
    'Best,\nBob\nEngineering Hiring Manager',
  ],
  interviewer: [
    'The interview panel has decided to move forward.',
    'I was one of your interviewers; as your interviewer I enjoyed our talk.',
    'I am a recruiter turned engineer and was your interviewer on Monday.',
  ],
};
for (const [type, texts] of Object.entries(CASES)) {
  for (const text of texts) test(`${type}: ${JSON.stringify(text)}`, () => assert.equal(inferContactType(text), type));
}

test('a long hostile text stays fast', () => {
  const started = performance.now();
  for (const unit of ['the hiring manager ', 'i am ', 'hiring manager, ', 'recruiter\n', 'This is Bob Bob Bob from Acme Acme ']) inferContactType(unit.repeat(5000));
  assert.ok(performance.now() - started < 2000);
});

test('the signature decides, not a mention, a footer or a name that spells a verb', () => {
  for (const [text, type] of [
    ['I have feedback from the hiring manager on your interview.\n\nJane Doe\nSenior Recruiter, Acme', 'recruiter'],
    ['Thank you for your time.\n\nJane Doe\nHiring Manager\nAcme GmbH\nData Platform\n1 Main Street\n10115 Berlin\nPhone 000\nMobile 000\njane@acme.example\nacme.example\nRegister 000', 'hiring-manager'],
    ['Thank you for your time.\n\nWill Smith | Hiring Manager', 'hiring-manager'],
    ['I was your interviewer yesterday.\nPlease contact the recruiter for feedback once the process ends.\nBob', 'interviewer'],
  ]) assert.equal(inferContactType(text), type, JSON.stringify(text));
});
