import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, extractSkills } from '../skill-extract.mjs';
import { classifySkillGaps, extractJdSkills, extractJdSkillsByClass } from '../jd-skill-gap.mjs';
import { analyzeCoverage, cvTermsNotInJd, keywordsFromJdText } from '../keyword-match.mjs';

test('jd-skill-gap extracts .NET, CI/CD, gRPC, k8s, and n8n whole without slicing symbols', () => {
  const jd = '## Requirements\n- Experience with .NET Core, CI/CD, gRPC, k8s, and n8n workflows\n';
  const skills = extractJdSkills(jd);
  assert.ok(skills.includes('.NET'), skills);
  assert.ok(skills.includes('CI/CD'), skills);
  assert.ok(skills.includes('gRPC'), skills);
  assert.ok(skills.includes('k8s'), skills);
  assert.ok(skills.includes('n8n'), skills);
  assert.equal(skills.includes('NET'), false);
  assert.equal(skills.includes('CI'), false);
  assert.equal(skills.includes('CD'), false);
});

test('jd-skill-gap matches .NET and CI/CD against dotnet and CICD aliases without false prose matches', () => {
  const jd = '## Requirements\n- .NET and CI/CD automation\n';
  const skills = extractJdSkills(jd);
  assert.deepEqual(
    classifySkillGaps(skills, '# Skills\ndotnet, CICD\n').gap,
    [],
  );
  // Prose containing "net revenue" or "ci/cd" parts ("ci" / "cd") no longer false-matches.
  assert.deepEqual(
    classifySkillGaps(skills, '# Experience\nGrew net margin across local ci routes on cd media.\n').gap,
    ['.NET', 'CI/CD'],
  );
});

test('jd-skill-gap handles comma/slash sentence openers without leaking verbs as skills', () => {
  const jd = '## Requirements\n- Design, build and maintain .NET services\n- Build/maintain CI/CD pipelines\n';
  const skills = extractJdSkills(jd);
  assert.ok(skills.includes('.NET'));
  assert.ok(skills.includes('CI/CD'));
  assert.equal(skills.includes('Design'), false);
  assert.equal(skills.includes('Build'), false);
});

test('extractJdSkillsByClass preserves .NET and CI/CD in required bucket', () => {
  const jd = '## Required\n- .NET and CI/CD\n## Preferred\n- Helm and Terraform\n';
  const res = extractJdSkillsByClass(jd);
  assert.ok(res.required.includes('.NET'));
  assert.ok(res.required.includes('CI/CD'));
  assert.deepEqual(res.preferred, ['Helm', 'Terraform']);
});

test('keyword-match shares skill-extract canonical aliases for coverage and extra-term detection', () => {
  const jd = '## Requirements\n- .NET, C#, scikit-learn, Hugging Face, RAG, React, Node.js, CI/CD\n';
  const keywords = keywordsFromJdText(jd);
  const cv = '# Skills\ndotnet, C Sharp, sklearn, HuggingFace, Retrieval-Augmented Generation, ReactJS, NodeJS, CICD\n';
  const coverage = analyzeCoverage(keywords, cv);
  assert.equal(coverage.coveragePct, 100, JSON.stringify(coverage));
  assert.deepEqual(coverage.missing, []);
  assert.deepEqual(cvTermsNotInJd(keywords, cv), []);
});

test('skill-extract canonicalize maps cicd to CI/CD consistently', () => {
  assert.equal(canonicalize('CICD'), 'CI/CD');
  assert.ok(extractSkills('Maintained CICD workflows').has('CI/CD'));
});
