// A helper for test/mcp-errors.test.ts, not a test: preloaded into the connector (node --import) so that fetch fails the
// way Node's own fetch does when a request stalls, which a test cannot wait for. KAIJU_FAULT chooses how.
const fault = process.env.KAIJU_FAULT;
const withCode = (message: string, code: string) => Object.assign(new Error(message), { code });
if (fault) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    // Only the picture upload fails; every other request is answered with an empty list.
    if (fault === 'upload-timeout' && !String(input).endsWith('/api/files')) return Response.json([]);
    if (fault === 'connect-timeout') throw new TypeError('fetch failed', { cause: withCode('Connect Timeout Error', 'UND_ERR_CONNECT_TIMEOUT') });
    if (fault === 'headers-timeout' || fault === 'upload-timeout') throw new TypeError('fetch failed', { cause: withCode('Headers Timeout Error', 'UND_ERR_HEADERS_TIMEOUT') });
    if (fault === 'signal-timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    if (fault === 'body-timeout') {
      const res = new Response('{}', { status: 200 });
      res.text = async () => { throw new TypeError('terminated', { cause: withCode('Body Timeout Error', 'UND_ERR_BODY_TIMEOUT') }); };
      return res;
    }
    throw new TypeError('fetch failed', { cause: new Error('something else') });
  }) as typeof fetch;
}
