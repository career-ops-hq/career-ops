// Fixture local-parser board for tests/experience-filter.test.mjs.
// Emits one matching-experience role, one unstated-experience role, and one
// mismatching-experience role so scan.mjs segregation can be tested offline.
console.log(JSON.stringify([
  {
    title: 'Software Engineer (Backend)',
    url: 'https://jobs.example.com/match',
    location: 'Remote',
    description: 'Requires 1-2 years of experience in Node.js.',
  },
  {
    title: 'Software Engineer (Platform)',
    url: 'https://jobs.example.com/unstated',
    location: 'Remote',
    description: 'Build great products with our team.',
  },
  {
    title: 'Software Engineer (Staff)',
    url: 'https://jobs.example.com/mismatch',
    location: 'Remote',
    description: 'Must have 6+ years of experience building distributed systems.',
  },
]));
