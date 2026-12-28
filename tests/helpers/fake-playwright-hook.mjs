const fake = new URL('./fake-playwright.mjs', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  return specifier === 'playwright' ? { url: fake, shortCircuit: true } : nextResolve(specifier, context);
}
