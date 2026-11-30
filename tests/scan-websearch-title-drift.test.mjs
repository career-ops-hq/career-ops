import { pass, fail } from './helpers.mjs';
import { collectWebsearchTitleSkips, isWebsearchTitleSkip } from '../scan.mjs';

const url = 'https://example.com/jobs/12088702';
const history = [
  [url, '2026-11-04', 'websearch-api', 'Job at Sample Co', 'Sample Co', 'skipped_title'],
  ['https://native.example/job', '2026-11-04', 'greenhouse-api', 'Job', 'Acme', 'skipped_title'],
  ['https://location.example/job', '2026-11-04', 'websearch-api', 'Job', 'Acme', 'skipped_location'],
].map(row => row.join('\t')).join('\n');
const skipped = collectWebsearchTitleSkips(history);
for (const [label, actual, expected] of [
  ['changed websearch title cannot resurrect rejected URL', isWebsearchTitleSkip(url, 'websearch-api', skipped), true],
  ['native providers retain their dedup behavior', isWebsearchTitleSkip(url, 'greenhouse-api', skipped), false],
  ['native historical rejection stays unchanged', isWebsearchTitleSkip('https://native.example/job', 'websearch-api', skipped), false],
  ['location rejection stays unchanged', isWebsearchTitleSkip('https://location.example/job', 'websearch-api', skipped), false],
  ['URL normalization ignores tracking', isWebsearchTitleSkip(url + '?utm_source=search', 'websearch-api', skipped), true],
]) {
  if (actual === expected) pass(label); else fail(label);
}
