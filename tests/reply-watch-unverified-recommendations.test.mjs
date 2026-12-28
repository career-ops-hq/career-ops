import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

test('reply-watch only proposes supported, forward, identified, unhandled updates', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-reply-watch-unverified-'));
  try {
    const dataDir = join(root, 'data');
    mkdirSync(dataDir);
    const tracker = join(dataDir, 'applications.md');
    writeFileSync(tracker, [
      '# Applications', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|---|',
      '| 1 | 2026-06-01 | Acme | Backend Engineer | 4.0/5 | Applied | ❌ | - | |',
      '| 2 | 2026-06-01 | Beta | Backend Engineer | 4.0/5 | Offer | ❌ | - | |',
      '| 3 | 2026-06-01 | Gamma | Data Scientist | 4.0/5 | Applied | ❌ | - | |',
      '',
    ].join('\n'));
    const candidates = join(root, 'candidates.json');
    writeFileSync(candidates, JSON.stringify([
      {
        message_id: 'm1', from: 'hr@acme.example',
        subject: 'Interview invitation: Acme Backend Engineer',
        body_snippet: 'Thanks for your time so far. Unfortunately the 3pm slot is taken, can you do Thursday?',
      },
      {
        message_id: 'm2', from: 'hr@beta.example',
        subject: 'Beta Backend Engineer',
        body_snippet: 'We would like to invite you to interview.',
      },
      {
        message_id: 'm3', from: 'hr@elsewhere.example',
        subject: 'Data Scientist', body_snippet: 'We would like to chat.',
      },
    ]));
    const run = () => spawnSync(NODE, [join(ROOT, 'reply-watch.mjs'), candidates], {
      cwd: root,
      input: 'n\n',
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker },
    });

    const first = run();
    assert.equal(first.status, 0, describeSpawn(first));
    const second = run();
    assert.equal(second.status, 0, describeSpawn(second));

    assert.deepEqual({
      interviewInviteClassifiedCorrectly: /1\. Acme[^\n]*\n\s+Type: Interview/.test(first.stdout),
      noBackwardOfferToInterview: !first.stdout.includes('Offer → Interview'),
      noLowConfidenceRecommendation: !first.stdout.includes('Applied → Responded'),
      senderAndSubjectShown: first.stdout.includes('hr@acme.example')
        && first.stdout.includes('Interview invitation: Acme Backend Engineer'),
      declinedRepliesNotProposedAgain: !second.stdout.includes('Suggested status updates to apply:'),
    }, {
      interviewInviteClassifiedCorrectly: true,
      noBackwardOfferToInterview: true,
      noLowConfidenceRecommendation: true,
      senderAndSubjectShown: true,
      declinedRepliesNotProposedAgain: true,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
