// A single-URL run (`node archive-posting.mjs <url>`) passes role: null when
// no --role is given; the capture must still save the posting.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass, fail } from './helpers.mjs';
const root = mkdtempSync(join(tmpdir(), 'career-ops-capture-no-role-'));
const previousRoot = process.env.CAREER_OPS_ROOT;
process.env.CAREER_OPS_ROOT = root;
const { archiveUrl } = await import('../archive-posting.mjs?archive-posting-no-role');
const pdf = readFileSync(new URL('./fixtures/saved-posting.pdf', import.meta.url));
function browser() {
  return { async newContext() {
    let url;
    return { async route() {}, async close() {}, async newPage() {
      return { async goto(value) { url = value; return { status: () => 200 }; }, url() { return url; },
        async waitForTimeout() {}, async title() { return 'Platform Engineer | Example'; }, async $eval() { return 'Platform Engineer'; },
        async evaluate() { return 'Platform Engineer at Example. Build reliable services, support production operations, and improve platform observability. Work with engineering teams on software delivery and incident response.'; },
        async emulateMedia() {}, async pdf() { return pdf; } };
    } };
  } };
}
try {
  const result = await archiveUrl(browser(), 'https://boards.greenhouse.io/fictional/jobs/303', { company: null, role: null });
  assert.equal(readFileSync(join(root, 'jds', result.filename), 'utf8'), pdf.toString('utf8'));
  pass('a capture with no role hint saves the posting');
} catch (e) {
  fail(`a capture with no role hint saves the posting: ${e.message}`);
  process.exitCode = 1;
} finally {
  if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
  else process.env.CAREER_OPS_ROOT = previousRoot;
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
