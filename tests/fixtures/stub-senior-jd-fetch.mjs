// Preloaded with `node --import`: every ATS JD read answers offline with a
// posting that asks for more years than the test's experience_filter allows.
globalThis.fetch = async () => new Response(JSON.stringify({
  text: 'Platform Director',
  descriptionPlain: 'Requirements: 15+ years of experience required.',
}), { status: 200, headers: { 'content-type': 'application/json' } });
