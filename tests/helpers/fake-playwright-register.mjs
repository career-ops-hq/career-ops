import { registerHooks } from 'node:module';

const fake = new URL('./fake-playwright.mjs', import.meta.url).href;

registerHooks({
  resolve: (specifier, context, nextResolve) => (
    specifier === 'playwright' ? { url: fake, shortCircuit: true } : nextResolve(specifier, context)
  ),
});
