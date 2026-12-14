/**
 * The main suite is deterministic and offline: any real `fetch` fails loudly. Tests that exercise
 * fetching inject their own fake fetch (RealtimeService `fetch` option); live checks live in
 * scripts/live-smoke.ts, never here.
 *
 * The one exception is the remote-transport tests, which talk to a Vialo HTTP server they start on
 * this machine: they use loopbackFetch() (test/remote/helpers.ts), which reaches 127.0.0.1 / localhost
 * only and rejects every other address. The global fetch stays blocked.
 */
const blocked = (input: unknown): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : String((input as Request)?.url ?? input);
  return Promise.reject(new Error(`Network access is disabled in tests (attempted fetch: ${url}). Inject a fake fetch.`));
};
const realFetch = globalThis.fetch;
const loopbackFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return blocked(input);
  return realFetch(input, init);
};
(globalThis as Record<symbol, unknown>)[Symbol.for("vialo.test.loopbackFetch")] = loopbackFetch;
globalThis.fetch = blocked as typeof fetch;
