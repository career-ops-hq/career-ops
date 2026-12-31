// A local-parser employer that answers after the fake search run has finished.
// Used by tests/scan-search-native-priority.test.mjs; no network involved.
await new Promise((r) => setTimeout(r, 1500));
console.log(JSON.stringify([
  { title: 'Director, Platform Engineering', url: process.env.CO_TEST_NATIVE_URL || 'https://jobs.lever.co/acmeco/platform-director-fixture', company: 'Acme Co', location: process.env.CO_TEST_NATIVE_LOCATION || 'Remote' },
]));
