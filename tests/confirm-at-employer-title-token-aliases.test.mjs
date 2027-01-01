import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmAtEmployer, titleTokens, titleSimilarity } from '../confirm-at-employer.mjs';

const portalsText = 'tracked_companies:\n  - name: Acme\n    careers_url: https://jobs.lever.co/acme\n';

test('hyphenated and closed title spellings tokenize the same', () => {
  assert.deepEqual(titleTokens('Senior Back-end Engineer'), titleTokens('Senior Backend Engineer'));
  assert.deepEqual(titleTokens('Senior Front-End Developer'), titleTokens('Senior Frontend Developer'));
  assert.deepEqual(titleTokens('Senior Full-Stack Engineer'), titleTokens('Senior Fullstack Engineer'));
  assert.deepEqual(titleTokens('Senior Dev-Ops Engineer'), titleTokens('Senior DevOps Engineer'));
  assert.equal(titleSimilarity('Senior Back-end Engineer', 'Senior Backend Engineer'), 1);
});

test('a board title in the other spelling is found', async () => {
  const cases = [
    ['Senior Back-end Engineer', 'Senior Backend Engineer'],
    ['Senior Front-end Developer', 'Senior Frontend Developer'],
    ['Senior Full-Stack Engineer', 'Senior Fullstack Engineer'],
    ['Senior Back-end Engineer', 'Senior Back End Engineer'],
  ];
  for (const [listing, onBoard] of cases) {
    const listBoard = async () => [{ title: onBoard, url: 'https://jobs.lever.co/acme/1' }];
    const r = await confirmAtEmployer({ url: 'https://www.linkedin.com/jobs/view/1', company: 'Acme', title: listing }, { portalsText, listBoard });
    assert.equal(r.verdict, 'found', `${listing} vs ${onBoard}`);
    assert.equal(r.match, 'exact', `${listing} vs ${onBoard}`);
  }
  const other = await confirmAtEmployer({ url: 'https://www.linkedin.com/jobs/view/1', company: 'Acme', title: 'Senior Back-end Engineer' }, { portalsText, listBoard: async () => [{ title: 'Senior Data Scientist', url: 'https://jobs.lever.co/acme/1' }] });
  assert.equal(other.verdict, 'board_without_role');
  assert.equal(other.complete, true);
});
