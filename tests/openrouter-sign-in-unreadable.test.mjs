// tests/openrouter-sign-in-unreadable.test.mjs — a sign-in page reached by a
// redirect is not a job description, so the runner must not evaluate it.
import { pass, fail } from './helpers.mjs';
import { unreadableJobPage } from '../openrouter-runner.mjs';

console.log('\nopenrouter-runner — sign-in redirect is unreadable');

const reason = unreadableJobPage({
  status: 200,
  requestedUrl: 'https://careers.examplebank.test/sr-analyst/job/28389898',
  finalUrl: 'https://careers.examplebank.test/login?next=%2Fjob',
  text: 'Email address. Password. Forgot your password? Remember this device. '.repeat(8),
});
reason && reason.startsWith('sign_in_required')
  ? pass('a sign-in redirect is reported unreadable')
  : fail(`sign-in redirect gave ${reason}`);
