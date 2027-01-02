// The CDP calls lib/browser-session.mjs makes, answered by `run(fn, request)`.
// For a fake page: `context: fakeCdpContext((fn, request) => answer)`.
export const fakeCdpContext = (run) => () => ({
  newCDPSession: async () => ({
    send: async (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
      if (method !== 'Runtime.callFunctionOn' || params.executionContextId !== 7) throw new Error(`unexpected CDP call ${method}`);
      return { result: { value: await run((0, eval)(`(${params.functionDeclaration})`), params.arguments[0].value) } };
    },
    detach: async () => {},
  }),
});
