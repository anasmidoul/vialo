/**
 * OAuth 2.0 client-credentials tokens (RFC 6749 §4.4), as the TRAM Open Data API documents them:
 * POST x-www-form-urlencoded grant_type/client_id/client_secret to the token URL, get back
 * {token_type: "Bearer", access_token, expires_in} (3600 s); there is no refresh token, so a new token
 * is requested once the cached one is near expiry. The secret and the token never appear in errors.
 */
import { readBodyCapped, RtFetchError, type FetchLike } from "./http.js";

export interface ClientCredentials {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
}

/** Renew this long before the server-side expiry so a token never lapses mid-request (at most half a short token's life). */
const EXPIRY_SKEW_MS = 60_000;
/** A token is never trusted for longer than this, whatever expires_in says. */
const MAX_LIFETIME_S = 24 * 3600;
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024;
const TIMEOUT_MS = 10_000;

export class ClientCredentialsToken {
  private cached: { token: string; renewAt: number } | null = null;
  private pending: Promise<string> | null = null;

  constructor(
    private readonly creds: ClientCredentials,
    private readonly fetchImpl: FetchLike,
    private readonly now: () => number = Date.now,
    /** Called with every token issued (first and renewed), e.g. so a script can scrub it from output. */
    private readonly onToken?: (token: string) => void,
  ) {}

  /** A valid access token, from cache or freshly requested (concurrent callers share one request). */
  async get(): Promise<string> {
    if (this.cached && this.now() < this.cached.renewAt) return this.cached.token;
    this.pending ??= this.request().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  /** Drop the cached token, e.g. after a 401 on a data call. */
  invalidate(): void {
    this.cached = null;
  }

  private async request(): Promise<string> {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.creds.clientId,
      client_secret: this.creds.clientSecret,
    });
    let res: Response;
    try {
      res = await this.fetchImpl(this.creds.tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: body.toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: "error",
      });
    } catch (e) {
      const aborted = (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError";
      throw new RtFetchError(aborted ? "timeout" : "network", aborted ? `token request timed out after ${TIMEOUT_MS} ms` : "token request failed: network error");
    }
    // A failure while reading the body is the network's (or the timeout's), not the credentials'.
    let raw: Uint8Array | null = null;
    let readFailure: RtFetchError | null = null;
    try {
      raw = await readBodyCapped(res, MAX_TOKEN_RESPONSE_BYTES, (e) => {
        const aborted = (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError";
        return new RtFetchError(aborted ? "timeout" : "network", aborted ? `token response timed out after ${TIMEOUT_MS} ms` : "token response failed: network error");
      });
    } catch (e) {
      readFailure = e instanceof RtFetchError ? e : new RtFetchError("network", "token response failed: network error");
    }
    let json: unknown = null;
    try {
      if (raw) json = JSON.parse(new TextDecoder().decode(raw)) as unknown;
    } catch {
      json = null;
    }
    const o = json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
    if (!res.ok) {
      // Only the RFC 6749 error code, filtered to its allowed charset: descriptions may echo input.
      const code = typeof o.error === "string" ? o.error.replace(/[^a-z_]/gi, "").slice(0, 40) : "";
      throw new RtFetchError("auth", `token request rejected: HTTP ${res.status}${code ? ` (${code})` : ""}`, res.status);
    }
    if (readFailure) throw readFailure;
    const token = o.access_token;
    const type = o.token_type;
    const expiresIn = o.expires_in;
    if (typeof token !== "string" || token.length === 0) throw new RtFetchError("auth", "token response has no access_token");
    if (typeof type !== "string" || type.toLowerCase() !== "bearer") throw new RtFetchError("auth", "token response is not a Bearer token");
    if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new RtFetchError("auth", "token response has no valid expires_in");
    }
    const lifeMs = Math.min(expiresIn, MAX_LIFETIME_S) * 1000;
    this.cached = { token, renewAt: this.now() + lifeMs - Math.min(EXPIRY_SKEW_MS, lifeMs / 2) };
    this.onToken?.(token);
    return token;
  }
}
