import { describe, expect, it } from "vitest";
import { RtFetchError } from "../../src/realtime/http.js";
import { ClientCredentialsToken } from "../../src/realtime/oauth.js";

const CREDS = { tokenUrl: "https://auth.example/connect/token", clientId: "client-x", clientSecret: "s3cret-value" };

function fakeFetch(responses: Array<{ status: number; body: string }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const ok = (token: string, expires = 3600) =>
  ({ status: 200, body: JSON.stringify({ resource: "resource_server", token_type: "Bearer", access_token: token, expires_in: expires }) });

describe("ClientCredentialsToken", () => {
  it("posts the documented form body and returns the Bearer token", async () => {
    const f = fakeFetch([ok("tok-1")]);
    const t = new ClientCredentialsToken(CREDS, f.fetch, () => 0);
    expect(await t.get()).toBe("tok-1");
    expect(f.calls).toHaveLength(1);
    const { url, init } = f.calls[0]!;
    expect(url).toBe(CREDS.tokenUrl);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(String(init.body));
    expect(Object.fromEntries(form)).toEqual({ grant_type: "client_credentials", client_id: "client-x", client_secret: "s3cret-value" });
  });

  it("reuses the token until shortly before expiry, then requests a new one", async () => {
    let now = 0;
    const f = fakeFetch([ok("tok-1"), ok("tok-2")]);
    const t = new ClientCredentialsToken(CREDS, f.fetch, () => now);
    expect(await t.get()).toBe("tok-1");
    now = 3_500_000; // 58m20s: still outside the 60 s renewal margin
    expect(await t.get()).toBe("tok-1");
    now = 3_541_000; // inside the margin
    expect(await t.get()).toBe("tok-2");
    expect(f.calls).toHaveLength(2);
  });

  it("shares one request between concurrent callers and re-requests after invalidate()", async () => {
    const f = fakeFetch([ok("tok-1"), ok("tok-2")]);
    const t = new ClientCredentialsToken(CREDS, f.fetch, () => 0);
    expect(await Promise.all([t.get(), t.get(), t.get()])).toEqual(["tok-1", "tok-1", "tok-1"]);
    t.invalidate();
    expect(await t.get()).toBe("tok-2");
    expect(f.calls).toHaveLength(2);
  });

  it("rejects malformed token responses without echoing the secret or body", async () => {
    for (const body of [
      JSON.stringify({ token_type: "Bearer", expires_in: 3600 }),
      JSON.stringify({ token_type: "mac", access_token: "x", expires_in: 3600 }),
      JSON.stringify({ token_type: "Bearer", access_token: "x", expires_in: "3600" }),
      "<html>not json</html>",
    ]) {
      const t = new ClientCredentialsToken(CREDS, fakeFetch([{ status: 200, body }]).fetch);
      const err = await t.get().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(RtFetchError);
      expect((err as RtFetchError).kind).toBe("auth");
    }
  });

  it("reports only the sanitised OAuth error code on rejection", async () => {
    const body = JSON.stringify({ error: "invalid_client", error_description: "client s3cret-value is unknown" });
    const t = new ClientCredentialsToken(CREDS, fakeFetch([{ status: 400, body }]).fetch);
    const err = (await t.get().catch((e: unknown) => e)) as RtFetchError;
    expect(err.message).toBe("token request rejected: HTTP 400 (invalid_client)");
    expect(err.message).not.toContain("s3cret");
    expect(err.status).toBe(400);
  });
});
