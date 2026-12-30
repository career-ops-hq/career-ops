import { test, expect } from 'playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveTemplate } from '../../cv-templates.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FIRST_BULLET = 'Checked delivery schedules for the sample fixtures.';
const LAST_BULLET = 'Completed the final inventory review.';

test('a longer role starts on the current page when its heading and first bullet fit', async ({
  page,
}, testInfo) => {
  const input = testInfo.outputPath('payload.json');
  const html = testInfo.outputPath('cv.html');
  const fixture = {
    lang: 'en',
    page_format: 'a4',
    candidate: { name: 'Example Candidate', email: 'candidate@example.invalid' },
    summary: 'Synthetic résumé for exercising printed page flow.',
    experience: [
      {
        company: 'Example Studio',
        role: 'Studio Assistant',
        dates: '2023 - 2025',
        bullets: ['Prepared samples for the studio catalogue.'],
      },
      {
        company: 'Sample Workshop',
        role: 'Inventory Coordinator',
        dates: '2020 - 2023',
        context: 'Workshop for sample furniture.',
        bullets: [
          FIRST_BULLET,
          ...Array.from({ length: 9 }, (_, index) => `Logged sample delivery ${index + 1}.`),
          LAST_BULLET,
        ],
      },
    ],
  };
  writeFileSync(input, JSON.stringify(fixture));
  execFileSync(process.execPath, [
    'build-cv-html.mjs', input, html, resolveTemplate('cv', 'standard'),
  ], {
    cwd: ROOT,
    env: { ...process.env, CAREER_OPS_ROOT: testInfo.outputDir },
  });

  await page.goto(pathToFileURL(html).href);
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({ content: '@page { size: A4; margin: 0.6in; }' });

  // Put the second role near the page boundary with space for its opening
  // lines, but too little for the entire role.
  await page.locator('.job').nth(1).evaluate((job) => {
    const spacer = document.createElement('div');
    job.before(spacer);
    spacer.style.height = 'calc(297mm - 1.2in)';
    const contentHeight = spacer.getBoundingClientRect().height;
    spacer.style.height = '0';
    const roomForOpening = 150;
    const top = job.getBoundingClientRect().top;
    spacer.style.height = `${contentHeight - top - roomForOpening}px`;
  });

  const readPages = async (name) => {
    const pdf = testInfo.outputPath(`${name}.pdf`);
    await page.pdf({ path: pdf, preferCSSPageSize: true });
    return execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' })
      .split('\f').filter((text) => text.trim());
  };

  const flowing = await readPages('default-flow');
  expect(flowing).toHaveLength(2);
  for (const text of ['Sample Workshop', '2020 - 2023', 'Inventory Coordinator',
    'Workshop for sample furniture.', FIRST_BULLET]) {
    expect(flowing[0]).toContain(text);
  }
  expect(flowing[0]).not.toContain(LAST_BULLET);
  expect(flowing[1]).toContain(LAST_BULLET);

  // The same fixture must expose the gap under the keep-whole option.
  // Otherwise the default-flow assertion would also pass with that option on.
  await page.addStyleTag({ content: ':root { --job-break-inside: avoid; }' });
  const keptWhole = await readPages('kept-whole');
  expect(keptWhole).toHaveLength(2);
  expect(keptWhole[0]).toContain('Example Studio');
  expect(keptWhole[0]).not.toContain('Sample Workshop');
  expect(keptWhole[1]).toContain('Sample Workshop');
  expect(keptWhole[1]).toContain(FIRST_BULLET);
  expect(keptWhole[1]).toContain(LAST_BULLET);
});
