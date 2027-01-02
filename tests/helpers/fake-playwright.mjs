// A stand-in for the `playwright` package: every page fails to load, the way a
// site that is down or blocked does. Preload fake-playwright-register.mjs with
// --import and a script runs its real main() with no browser and no network.
const page = {
  async goto() { throw new Error('net::ERR_CONNECTION_REFUSED (fake page)'); },
  async title() { return ''; },
  locator() { return { async count() { return 0; } }; },
  on() {},
  async route() {},
  async close() {},
};

export const chromium = {
  async launch() {
    return {
      async newContext() {
        return { newPage: async () => page, on() {}, async route() {}, async close() {} };
      },
      async close() {},
    };
  },
};
