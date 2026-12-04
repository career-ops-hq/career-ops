// tests/liveness-redirect-landing.test.mjs — a dead posting URL that redirects to
// a generic careers landing page is expired when the page never names the role,
// and stays uncertain when it does (a migrated posting keeps its title).
import { pass, fail } from './helpers.mjs';
import { classifyLiveness } from '../liveness-core.mjs';

console.log('\nliveness-core — redirect to a generic landing page');

const landing = 'Search jobs at Example Bank. Browse open roles by team. Teller. Branch Manager. Loan Officer. Apply now. '.repeat(4);
const base = {
  status: 200,
  requestedUrl: 'https://careers.examplebank.test/sr-analyst-fraud/job/28389898',
  finalUrl: 'https://www.examplebank.test/careers/',
  bodyText: landing,
  applyControls: ['Apply now'],
};

const dead = classifyLiveness({ ...base, expectedTitle: 'Sr. Analyst, Fraud Risk Management' });
dead.result === 'expired' && dead.code === 'redirected_to_landing'
  ? pass('landing page that omits the role title -> expired')
  : fail(`landing page without title classified ${dead.result} (${dead.code})`);

const noTitle = classifyLiveness(base);
noTitle.result === 'uncertain' && noTitle.code === 'redirected_off_posting'
  ? pass('no title supplied -> still uncertain (unchanged)')
  : fail(`no-title redirect classified ${noTitle.result} (${noTitle.code})`);

const migrated = classifyLiveness({
  ...base,
  finalUrl: 'https://www.examplebank.test/careers/search?q=fraud',
  bodyText: `${landing} Sr. Analyst, Fraud Risk Management. `.repeat(2),
  expectedTitle: 'Sr. Analyst, Fraud Risk Management',
});
migrated.result === 'uncertain' && migrated.code === 'redirected_off_posting'
  ? pass('landing page that names the role -> uncertain, not expired')
  : fail(`titled landing classified ${migrated.result} (${migrated.code})`);

const keptId = classifyLiveness({
  ...base,
  finalUrl: 'https://jobs.examplebank.test/sr-analyst-fraud/job/28389898',
  bodyText: 'Sr. Analyst, Fraud Risk Management. Own fraud reviews and reporting for the bank. '.repeat(6),
  expectedTitle: 'Sr. Analyst, Fraud Risk Management',
});
keptId.result === 'active'
  ? pass('redirect that keeps the job id stays active')
  : fail(`same-id redirect classified ${keptId.result} (${keptId.code})`);

const shouted = classifyLiveness({
  ...base,
  finalUrl: 'https://www.examplebank.test/careers/search?q=fraud',
  bodyText: `${landing} SR. ANALYST, FRAUD RISK MANAGEMENT. `.repeat(2),
  expectedTitle: 'Sr. Analyst, Fraud Risk Management',
});
shouted.result === 'uncertain' && shouted.code === 'redirected_off_posting'
  ? pass('the role title matches regardless of letter case')
  : fail(`upper-case title classified ${shouted.result} (${shouted.code})`);

const unrendered = classifyLiveness({ ...base, bodyText: '', applyControls: [], expectedTitle: 'Sr. Analyst, Fraud Risk Management' });
unrendered.result === 'uncertain' && unrendered.code !== 'redirected_to_landing'
  ? pass('an unrendered page behind a redirect stays uncertain')
  : fail(`unrendered redirect classified ${unrendered.result} (${unrendered.code})`);

const taggedTitle = 'Software Engineer - Remote United States of America';
const migratedTagged = classifyLiveness({
  ...base,
  finalUrl: 'https://www.examplebank.test/careers/search?q=engineer',
  bodyText: `${landing} Software Engineer. Build and run services. `.repeat(2),
  expectedTitle: taggedTitle,
});
migratedTagged.result === 'uncertain' && migratedTagged.code === 'redirected_off_posting'
  ? pass('a location tag in the stored title does not expire a page that names the role')
  : fail(`tagged title classified ${migratedTagged.result} (${migratedTagged.code})`);

const bracketTagged = classifyLiveness({
  ...base,
  finalUrl: 'https://www.examplebank.test/careers/search?q=engineer',
  bodyText: `${landing} Software Engineer. Build and run services. `.repeat(2),
  expectedTitle: 'Software Engineer (Remote - United States of America)',
});
bracketTagged.result === 'uncertain'
  ? pass('a parenthetical location tag in the stored title does not expire a page that names the role')
  : fail(`parenthetical tag classified ${bracketTagged.result} (${bracketTagged.code})`);

const deadTagged = classifyLiveness({ ...base, expectedTitle: taggedTitle });
deadTagged.result === 'expired' && deadTagged.code === 'redirected_to_landing'
  ? pass('a tagged title still expires a landing page that never names the role')
  : fail(`tagged title on a landing page classified ${deadTagged.result} (${deadTagged.code})`);

const signIn = (extra) => classifyLiveness({
  ...base,
  expectedTitle: 'Sr. Analyst, Fraud Risk Management',
  ...extra,
});
const signInBody = signIn({
  finalUrl: 'https://careers.examplebank.test/account',
  bodyText: 'Please sign in to continue to your account. Use your email address and password. '.repeat(6),
  applyControls: [],
});
signInBody.result === 'uncertain' && signInBody.code === 'sign_in_required'
  ? pass('a sign-in page behind a redirect (body text) -> uncertain')
  : fail(`sign-in body classified ${signInBody.result} (${signInBody.code})`);

const signInUrl = signIn({
  finalUrl: 'https://careers.examplebank.test/login?next=%2Fjob',
  bodyText: 'Email address. Password. Forgot your password? Remember this device. '.repeat(8),
  applyControls: [],
});
signInUrl.result === 'uncertain' && signInUrl.code === 'sign_in_required'
  ? pass('a sign-in page behind a redirect (URL) -> uncertain')
  : fail(`sign-in URL classified ${signInUrl.result} (${signInUrl.code})`);

const navSignIn = signIn({ bodyText: `${landing} Sign in. Register. `.repeat(2) });
navSignIn.result === 'expired' && navSignIn.code === 'redirected_to_landing'
  ? pass('a landing page with a Sign in nav link is still expired')
  : fail(`landing page with a sign-in link classified ${navSignIn.result} (${navSignIn.code})`);

const dept = classifyLiveness({
  ...base,
  bodyText: `${landing} Director of Sales. Lead the sales team. `.repeat(2),
  expectedTitle: 'Director - Engineering',
});
dept.result === 'expired' && dept.code === 'redirected_to_landing'
  ? pass('a department suffix stays in the match: "Director of Sales" is not "Director - Engineering"')
  : fail(`department suffix classified ${dept.result} (${dept.code})`);

const consent = signIn({ bodyText: `${landing} You need to sign a consent form before applying. `.repeat(2) });
consent.code === 'redirected_to_landing'
  ? pass('"You need to sign a consent form" is not a sign-in prompt')
  : fail(`consent wording classified ${consent.result} (${consent.code})`);
