// Preloaded with `node --import`: the Lever board API answers offline with the
// search fixture's posting under a title that title_filter rejects.
globalThis.fetch = async () => new Response(JSON.stringify([{
  text: 'Office Manager',
  hostedUrl: 'https://jobs.lever.co/acmeco/platform-director-fixture',
  categories: {},
}]), { status: 200, headers: { 'content-type': 'application/json' } });
