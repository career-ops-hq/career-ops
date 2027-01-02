const now = Date.now();
const fresh = now - 60_000;
const eligible = 'B.Tech in Computer Science and Engineering graduates from the 2026 batch are eligible. Freshers with 0 years of full-time professional experience may apply.';
const rows = [
  { title: 'QA Analyst - Eligible', url: 'https://boards.example.test/jobs/eligible', postedAt: fresh, description: eligible },
  { title: 'QA Analyst - Old', url: 'https://boards.example.test/jobs/old', postedAt: fresh - 96 * 60 * 60 * 1000 - 1, description: eligible },
  { title: 'QA Analyst - Undated', url: 'https://boards.example.test/jobs/undated', description: eligible },
  { title: 'QA Analyst - Wrong Degree', url: 'https://boards.example.test/jobs/degree', postedAt: fresh, description: 'B.Tech Electrical Engineering graduates from the 2026 batch; freshers welcome.' },
  { title: 'QA Analyst - Wrong Batch', url: 'https://boards.example.test/jobs/batch', postedAt: fresh, description: 'B.Tech CSE graduates from the 2025 batch; freshers welcome.' },
  { title: 'QA Analyst - Experience Required', url: 'https://boards.example.test/jobs/experience', postedAt: fresh, description: 'B.Tech CSE graduates from the 2026 batch. Minimum of 2 years of professional experience required.' },
];
console.log(JSON.stringify(rows.map((job) => ({ ...job, company: 'Daily Gate Fixture', location: 'Hyderabad, India' }))));
