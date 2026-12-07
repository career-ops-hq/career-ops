import { test, expect } from 'playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

test('default CV experience markers survive PDF text extraction', async ({ page }) => {
  const template = readFileSync(new URL('../../templates/cv-template.html', import.meta.url), 'utf8');
  const html = template
    .replace('{{SECTION_EXPERIENCE}}', 'Experience')
    .replace('{{EXPERIENCE}}', `
      <div class="job">
        <ul><li>Kept the release board current.</li><li>Scheduled the weekly review.</li></ul>
      </div>`)
    .replace(/\{\{[A-Z0-9_]+\}\}/g, '');
  await page.setContent(html);
  await expect(page.locator('.job').getByRole('list').getByRole('listitem')).toHaveCount(2);

  const pdf = await page.pdf({ format: 'Letter' });
  for (const mode of ['-raw', '-layout']) {
    const text = execFileSync('pdftotext', [mode, '-', '-'], { input: pdf, encoding: 'utf8' });
    const experienceLines = text.split('\n').map((line) => line.trim())
      .filter((line) => /Kept the release board|Scheduled the weekly review/.test(line));
    expect(experienceLines, mode).toEqual([
      '• Kept the release board current.',
      '• Scheduled the weekly review.',
    ]);
  }
});
