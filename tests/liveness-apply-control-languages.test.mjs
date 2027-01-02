// tests/liveness-apply-control-languages.test.mjs — Apply button labels in
// Portuguese, Italian, Japanese, Korean, Russian, Ukrainian, Arabic, Turkish,
// Danish, Indonesian, Traditional Chinese and Hindi (#11057).
import { pass, fail } from './helpers.mjs';
import { classifyLiveness } from '../liveness-core.mjs';

console.log('\nliveness-core — apply controls in more languages');

const controlResult = (label) => classifyLiveness({
  status: 200,
  requestedUrl: 'https://example.com/jobs/123',
  finalUrl: 'https://example.com/jobs/123',
  bodyText: 'We are looking for a developer to join our team and work on our web applications.\n'.repeat(6),
  applyControls: [label],
});

for (const label of [
  'Candidatar-se', 'Candidate-se', 'Quero me candidatar', 'Candidati', '応募する', '지원하기', 'Откликнуться',
  'Відгукнутися', 'التقديم', 'Başvur', 'HEMEN BAŞVUR', 'Søg stillingen', 'Lamar', '我要應徵', 'आवेदन करें',
  // A button whose aria-label or title repeats its text arrives doubled.
  'Candidati Candidati', '応募する 応募する', '応募する この求人に応募する', '지원하기 지원하기', 'التقديم التقديم',
  'Başvur Başvur', 'Søg stillingen Søg stillingen', 'Lamar Sekarang Lamar Sekarang', '我要應徵 我要應徵',
  'आवेदन करें आवेदन करें',
]) {
  const { result, code } = controlResult(label);
  result === 'active' && code === 'apply_control_visible'
    ? pass(`"${label}" marks a posting active`)
    : fail(`"${label}" classified ${result}/${code}, expected active/apply_control_visible`);
}

for (const label of ['Como candidatar-se?', 'Candidati salvati', '応募するには', 'Başvurularım', 'Lamaran Saya']) {
  const { result, code } = controlResult(label);
  result === 'uncertain' && code === 'no_apply_control'
    ? pass(`"${label}" is not an Apply control`)
    : fail(`"${label}" classified ${result}/${code}, expected uncertain/no_apply_control`);
}
