/**
 * The main suite is deterministic and offline: any real `fetch` fails loudly. Tests that exercise
 * fetching inject their own fake fetch (RealtimeService `fetch` option); live checks live in
 * scripts/live-smoke.ts, never here.
 */
const blocked = (input: unknown): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : String((input as Request)?.url ?? input);
  return Promise.reject(new Error(`Network access is disabled in tests (attempted fetch: ${url}). Inject a fake fetch.`));
};
globalThis.fetch = blocked as typeof fetch;
