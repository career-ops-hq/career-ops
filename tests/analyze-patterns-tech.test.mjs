import test from 'node:test';
import assert from 'node:assert/strict';
import { extractBlockerType, extractTechMentions } from '../analyze-patterns.mjs';

test('ignores lowercase and idiom Go prose in gap descriptions', () => {
  for (const prose of [
    'Lacks go-to-market leadership experience',
    'Candidate must be ready to go live quickly',
    'Go-to-market strategy ownership',
    'Good fit with goal-oriented communication',
    'Go to production ownership expectations',
    'Must GO ahead with regional launch',
    'Google Cloud and JavaScripting skills',
  ]) {
    assert.deepEqual(extractTechMentions(prose), [], prose);
  }
});

test('extracts real Go and Golang stack mentions cleanly', () => {
  assert.deepEqual(
    extractTechMentions('Backend Engineer (Go, Kubernetes, Golang, Python)'),
    ['Go', 'Kubernetes', 'Go', 'Python'],
  );
  assert.deepEqual(
    extractTechMentions('Requires Go/Rust microservices and k8s'),
    ['Go', 'Rust', 'Kubernetes'],
  );
});

test('canonicalizes punctuated, multi-word, and modern stack aliases', () => {
  assert.deepEqual(
    extractTechMentions('C++, C#, .NET, React Native, nodejs, NextJS, CI/CD, CICD, dotnet, Postgres, PyTorch'),
    ['C++', 'C#', '.NET', 'React Native', 'Node.js', 'Next.js', 'CI/CD', 'CI/CD', '.NET', 'PostgreSQL', 'PyTorch'],
  );
});

test('extractBlockerType does not misclassify prose "go" as stack-mismatch before onsite-requirement', () => {
  assert.equal(
    extractBlockerType({ description: 'Must go on-site 4 days a week', severity: 'hard' }),
    'onsite-requirement',
  );
  assert.equal(
    extractBlockerType({ description: 'Requires go-to-market launch ownership', severity: 'hard' }),
    'other',
  );
  assert.equal(
    extractBlockerType({ description: 'Production Go and Kubernetes required', severity: 'hard' }),
    'stack-mismatch',
  );
  assert.equal(
    extractBlockerType({ description: 'Requires C++ and .NET Core', severity: 'hard' }),
    'stack-mismatch',
  );
});

test('extractBlockerType reads point de vue as French prose', () => {
  assert.equal(
    extractBlockerType({ description: 'Prendre en compte le point de vue du client', severity: 'hard' }),
    'other',
  );
});

test('a wrapped points de vue phrase leaves the on-site reason visible', () => {
  assert.equal(
    extractBlockerType({ description: 'Tenir compte des points de\r\nvue du client. On-site required.', severity: 'hard' }),
    'onsite-requirement',
  );
});

test('extractBlockerType keeps short and explicit Vue and Node requirements', () => {
  for (const description of [
    'Vue required',
    'Vue.js required',
    'Node required',
    'Node.js required',
    'Du point de vue du client, Vue est obligatoire',
  ]) {
    assert.equal(extractBlockerType({ description, severity: 'hard' }), 'stack-mismatch', description);
  }
});
