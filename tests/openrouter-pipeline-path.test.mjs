
// tests/openrouter-pipeline-path.test.mjs — cmdPipeline resolves the pipeline
// path once, before reading the pending rows, and completes each listing in
// that same file (#9202).
//
// readPipeline() and markPipelineDone() each resolved the path on their own, so
// if a data/pipeline.md appeared while a listing was being evaluated, the
// completion write could land in a different file from the one the row was read
// from: the row the run read stayed pending even though it reported complete.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setHostResolver } from '../liveness-browser.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function readFileSync0(path) {
  try { return readFileSync(path, 'utf-8'); } catch { return null; }
}


const VALID_EVALUATION = `
**URL:** https://example.com/job/123
**Score:** 4.2/5
**Decision:** Apply
**Legitimacy:** High Confidence

---

## Machine Summary
\`\`\`yaml
company: "Acme"
role: "Senior Backend Engineer"
score: 4.2
final_decision: "Apply"
\`\`\`

## A) Role Summary
Backend platform role focusing on distributed systems in Go and Node.js.
- Domain: Platform / Cloud
- Seniority: Senior
- Remote: Full

## B) Match with CV
| Requirement | Importance | Match | JD signal | Evidence / gap |
|---|---|---|---|---|
| Node.js | critical (stated) | ✅ Strong | "Expert Node.js" | cv.md: 5 years experience |

## C) Level and Strategy
Targeted at senior level with solid engineering ownership.

## D) Comp and Demand
Salary benchmark 120-140k EUR in line with market expectation.

## E) Customization Plan
Emphasize backend scale, microservices, and high-throughput queue architectures.

## F) Interview Plan
Prepare STAR stories for distributed systems troubleshooting and latency reduction.

## G) Posting Legitimacy
Verified direct company board with transparent company information. High Confidence.

---SCORE_SUMMARY---
COMPANY: Acme
ROLE: Senior Backend Engineer
SCORE: 4.2/5
ARCHETYPE: Platform
LEGITIMACY: High Confidence
---END_SUMMARY---
`;

test('a pipeline file that appears mid-run does not take the completion: the row the run read is ticked', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'cops-pipeline-path-test-'));
  const realFetch = globalThis.fetch;
  const realKey = process.env.OPENROUTER_API_KEY;
  const realPipeline = process.env.CAREER_OPS_PIPELINE;
  // The job-page fetch dials the host before requesting it, so the lookups are
  // stubbed alongside fetch: jobs.test does not resolve.
  const restoreDns = setHostResolver(async () => ['93.184.216.34']);

  try {
    process.env.CAREER_OPS_ROOT = dataRoot;
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.CAREER_OPS_NO_PLAYWRIGHT = '1';

    const laneDir = join(dataRoot, 'lanes', 'nordics');
    mkdirSync(laneDir, { recursive: true });
    mkdirSync(join(dataRoot, 'data'), { recursive: true });
    mkdirSync(join(dataRoot, 'reports'), { recursive: true });
    mkdirSync(join(dataRoot, 'batch', 'tracker-additions'), { recursive: true });

    // The lane inbox the run reads.
    const lanePath = join(laneDir, 'pipeline.md');
    writeFileSync(lanePath, [
      '# Pipeline',
      '',
      '- [ ] https://jobs.test/job-1 | Acme | Senior Backend Engineer',
      '',
    ].join('\n'), 'utf-8');
    process.env.CAREER_OPS_PIPELINE = lanePath;

    // data/pipeline.md appears while the listing is being evaluated, with the
    // same row pending. The old code resolved the completion path again and
    // would tick this one instead.
    const dataPipeline = join(dataRoot, 'data', 'pipeline.md');

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/models')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ id: 'google/test-model:free', pricing: { prompt: '0', completion: '0' } }],
          }),
        };
      }
      if (u.includes('jobs.test/job-')) {
        if (!readFileSync0(dataPipeline)) {
          writeFileSync(dataPipeline, [
            '# Pipeline',
            '',
            '- [ ] https://jobs.test/job-1 | Acme | Senior Backend Engineer',
            '',
          ].join('\n'), 'utf-8');
        }
        return new Response([
            '# Backend Engineer at Acme Corp',
            'About the Role:',
            'We are seeking an experienced Senior Backend Engineer to design, build, and scale our core infrastructure services.',
            'Key Responsibilities:',
            '- Architect high-throughput distributed backend services using Node.js, Go, and PostgreSQL.',
            '- Collaborate with cross-functional product and engineering teams to deliver mission-critical APIs.',
            '- Implement comprehensive observability, structured logging, tracing, and automated test coverage.',
            'Qualifications and Requirements:',
            '- 5+ years of production experience in backend development and distributed cloud architectures.',
            '- Demonstrated track record of optimizing database queries and high-concurrency microservices.',
            'Location: Remote (Worldwide overlap). Competitive salary range: $140,000 - $180,000 USD plus equity.',
            'Apply Now: Submit your application to join our engineering team.',
        ].join('\n'), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      if (u.endsWith('/chat/completions')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: VALID_EVALUATION } }],
            usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
          }),
        };
      }
      throw new Error(`Unexpected URL in mock fetch: ${u}`);
    };

    const runnerUrl = `${pathToFileURL(join(ROOT, 'openrouter-runner.mjs')).href}?test=pipeline-path`;
    const runner = await import(runnerUrl);

    await runner.cmdPipeline({
      shared: 'Shared context',
      profileMode: 'Profile context',
      evaluation: 'Oferta context',
      cv: 'CV context',
      profile: 'Candidate: Test',
      custom: '',
      languageInstruction: 'Write all human-facing output in en.',
    }, { one: true });

    const laneAfter = readFileSync(lanePath, 'utf-8');
    assert.match(laneAfter, /- \[x\] https:\/\/jobs\.test\/job-1/, 'the row in the file the run read is marked complete');
    const dataAfter = readFileSync(dataPipeline, 'utf-8');
    assert.match(dataAfter, /- \[ \] https:\/\/jobs\.test\/job-1/, 'the file that appeared mid-run is not touched');
  } finally {
    globalThis.fetch = realFetch;
    restoreDns();
    if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = realKey;
    if (realPipeline === undefined) delete process.env.CAREER_OPS_PIPELINE;
    else process.env.CAREER_OPS_PIPELINE = realPipeline;
    delete process.env.CAREER_OPS_ROOT;
    delete process.env.CAREER_OPS_NO_PLAYWRIGHT;
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('markPipelineDone() reports whether it updated a row', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cops-pipeline-done-test-'));
  try {
    const pipelinePath = join(dir, 'pipeline.md');
    writeFileSync(pipelinePath, '- [ ] https://jobs.test/job-1 | Acme | Senior Backend Engineer\n', 'utf-8');
    const runner = await import(pathToFileURL(join(ROOT, 'openrouter-runner.mjs')).href);
    assert.equal(await runner.markPipelineDone('https://jobs.test/job-1', { pipelinePath }), true, 'a pending row is updated');
    assert.equal(await runner.markPipelineDone('https://jobs.test/job-404', { pipelinePath }), false, 'a URL with no pending row is not reported as updated');
    assert.equal(await runner.markPipelineDone('https://jobs.test/job-1', { pipelinePath: join(dir, 'missing.md') }), false, 'a missing file is not reported as updated');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
