import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmAtEmployer} from '../confirm-at-employer.mjs';
import {isAggregatorUrl} from '../url-key.mjs';

const posting=url=>({url,company:'Example',title:'Senior AI Engineer'});
const noNetwork={candidates:()=>[],listBoard:async()=>assert.fail('Unexpected board request'),checkLiveness:async()=>assert.fail('A board listing is not employer evidence')};
const hosts=['talent.cherry.vc','jobs.earlybird.com','careers.speedinvest.com','hv.getro.com','jobs.hvcapital.com','jobs.pointnine.com','jobs.b2venture.vc','careers.atomico.com'];

test('#8844: exact issue URLs and YC listings require employer discovery',async()=>{
 for(const url of [
  'https://www.arbeitsagentur.de/jobsuche/jobdetail/15158-2026286309-S',
  'https://www.welcometothejungle.com/en/companies/example/jobs/senior-ai-engineer',
  'https://app.welcometothejungle.com/jobs/123',
  'https://www.ycombinator.com/companies/example/jobs/123',
 ]){
  assert.equal(isAggregatorUrl(url),true,url);
  let discoveries=0;
  const r=await confirmAtEmployer(posting(url),{...noNetwork,candidates:()=>{discoveries++;return [];}});
  assert.equal(r.verdict,'no_board',url);assert.equal(r.employerUrl,'');assert.equal(discoveries,1);
 }
});

test('#8844: configured Getro vanity domains and getro.com subdomains are discovery boards',async()=>{
 const portalsText='job_boards:\n'+hosts.map(h=>`  - name: ${h}\n    provider: getro\n    careers_url: https://${h}/jobs\n`).join('');
 for(const host of [...hosts,'another.getro.com']){
  const r=await confirmAtEmployer(posting(`https://${host}/companies/example-1/jobs/123-senior-ai-engineer`),{...noNetwork,portalsText});
  assert.equal(r.verdict,'no_board',host);
 }
});

test('#8844: employer ATS endpoints remain direct, even when discovered through Getro',async()=>{
 const portalsText='job_boards:\n  - name: Point Nine\n    provider: getro\n    careers_url: https://jobs.pointnine.com/jobs\n';
 for(const url of [
  'https://job-boards.greenhouse.io/example/jobs/123',
  'https://jobs.lever.co/example/1111-2222',
  'https://jobs.ashbyhq.com/example/abc',
  'https://genesys.wd1.myworkdayjobs.com/Genesys/job/Remote/Engineer_123',
 ]){
  let checks=0;
  const r=await confirmAtEmployer({...posting(url),source:'getro-api'},{portalsText,
   candidates:()=>assert.fail('An employer ATS link should not need discovery'),
   checkLiveness:async checked=>{assert.equal(checked,url);checks++;return {result:'active'};},
  });
  assert.equal(r.verdict,'employer_url',url);assert.equal(r.live,'open',url);assert.equal(checks,1,url);
 }
});

test('#8844: an aggregator origin cannot bypass discovery, but a real employer origin can',async()=>{
 const portalsText='job_boards:\n  - name: VC\n    provider: getro\n    careers_url: https://jobs.pointnine.com/jobs\n';
 const base=posting('https://www.welcometothejungle.com/en/companies/example/jobs/engineer');
 const blocked=await confirmAtEmployer({...base,origin:'https://jobs.pointnine.com/companies/example/jobs/123'},{...noNetwork,portalsText});
 assert.equal(blocked.verdict,'no_board');
 const origin='https://jobs.ashbyhq.com/example/abc';
 const allowed=await confirmAtEmployer({...base,origin},{...noNetwork,portalsText,checkLiveness:async()=>({result:'active'})});
 assert.equal(allowed.verdict,'found');assert.equal(allowed.match,'origin');assert.equal(allowed.employerUrl,origin);
});

test('#8844: configured hosts match exactly and a job_boards entry on an employer ATS adds no domain',async()=>{
 const portalsText='job_boards:\n  - name: VC\n    provider: getro\n    careers_url: https://jobs.pointnine.com/jobs\n  - name: Employer\n    provider: ashby\n    careers_url: https://jobs.ashbyhq.com/example\n';
 for(const url of ['https://jobs.pointnine.com.evil.example/jobs/123','https://example.com/jobs/123?redirect=https://jobs.pointnine.com']){
  const r=await confirmAtEmployer(posting(url),{...noNetwork,portalsText});
  // Existing unknown-host behavior is intentionally outside this targeted fix.
  assert.equal(r.verdict,'employer_url');
 }
 const r=await confirmAtEmployer(posting('https://jobs.ashbyhq.com/example/abc'),{...noNetwork,portalsText,checkLiveness:async()=>({result:'active'})});
 assert.equal(r.verdict,'employer_url');
});

test('#8844: classified board listing can resolve to a matching employer posting',async()=>{
 const url='https://jobs.ashbyhq.com/example/abc';
 const r=await confirmAtEmployer(posting('https://www.arbeitsagentur.de/jobsuche/jobdetail/15158-2026286309-S'),{
  ...noNetwork,portalsText:'tracked_companies:\n  - name: Example\n    careers_url: https://jobs.ashbyhq.com/example\n',
  listBoard:async()=>[{title:'Senior AI Engineer',url}],
 });
 assert.equal(r.verdict,'found');assert.equal(r.employerUrl,url);
});
