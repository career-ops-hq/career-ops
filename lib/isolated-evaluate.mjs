// @ts-check
/**
 * lib/isolated-evaluate.mjs — page.evaluate(), out of reach of the page's scripts.
 *
 * A page may replace fetch(), JSON or performance in its own JavaScript world,
 * never in an isolated one: there they are the browser's own. So an answer, and
 * the address and status a document was loaded with, are read from there.
 */

/**
 * @param {any} tab @param {Function} fn @param {unknown} [arg]
 */
export async function evaluateIsolated(tab, fn, arg) {
  const cdp = await tab.context().newCDPSession(tab);
  try {
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'career-ops' });
    const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
      functionDeclaration: String(fn), arguments: [{ value: arg }], executionContextId, awaitPromise: true, returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  } finally {
    await cdp.detach().catch(() => {});
  }
}
