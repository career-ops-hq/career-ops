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
