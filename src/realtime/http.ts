/**
 * Defensive HTTP for real-time sources: timeouts, a max-bytes guard (enforced while streaming, not
 * only via Content-Length), env-based auth, and URL redaction so secrets never reach logs or
 * provenance. Downloaded bytes are untrusted: callers only decode them, never execute them.
 */
import type { AuthConfig } from "../config/types.js";

export type FetchLike = typeof fetch;

export const DEFAULT_TIMEOUT_MS = 10_000;
/**
 * GTFS-RT cap. The recorded Renfe payloads are at most ~51 KB, and every live feed checked with
 * smoke:live on 2026-12-14 was well under the cap. JSON APIs use fetchJson's own cap. Kept tight
 * because protobuf decoding amplifies: a body of empty records becomes ~65× its size in JS objects.
 * A larger payload fails as fetch-failed (scheduled-only), never as a wrong answer.
 */
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

export class RtFetchError extends Error {
  constructor(
    /** Machine reason: "http-status", "timeout", "too-large", "network", "invalid-url". */
    public readonly kind: string,
    message: string,
    public readonly status: number | null = null,
  ) {
    super(message);
    this.name = "RtFetchError";
  }
}

export interface ResolvedAuth {
  query: Array<[string, string]>;
  headers: Record<string, string>;
  /** Env var names that are required but unset (never their values). */
  missing: string[];
  /** All env var names this auth uses. */
  envVars: string[];
  /** kind "login": the first complete credential set (name → value), plus optional values present; else null. */
  login?: Record<string, string> | null;
}

export function resolveAuth(auth: AuthConfig, env: Record<string, string | undefined>): ResolvedAuth {
  const out: ResolvedAuth = { query: [], headers: {}, missing: [], envVars: [], login: null };
  if (auth.kind === "query") {
    for (const p of auth.params) {
      out.envVars.push(p.envVar);
      const v = env[p.envVar];
      if (v === undefined || v.trim() === "") out.missing.push(p.envVar);
      else out.query.push([p.name, v.trim()]);
    }
  } else if (auth.kind === "header") {
    out.envVars.push(auth.envVar);
    const v = env[auth.envVar];
    if (v === undefined || v.trim() === "") out.missing.push(auth.envVar);
    else out.headers[auth.header] = `${auth.prefix ?? ""}${v.trim()}`;
  } else if (auth.kind === "login") {
    const val = (envVar: string) => env[envVar]?.trim() || null;
    for (const p of [...auth.sets.flat(), ...(auth.optional ?? [])]) if (!out.envVars.includes(p.envVar)) out.envVars.push(p.envVar);
    const set = auth.sets.find((s) => s.length > 0 && s.every((p) => val(p.envVar) !== null));
    if (set) {
      out.login = Object.fromEntries([...set, ...(auth.optional ?? [])].flatMap((p) => (val(p.envVar) !== null ? [[p.name, val(p.envVar)!]] : [])));
    } else {
      // Reported as missing: the first set's unset variables (names only).
      out.missing = (auth.sets[0] ?? []).filter((p) => val(p.envVar) === null).map((p) => p.envVar);
    }
  }
  return out;
}

/** Append auth query parameters to a URL. */
export function withQuery(url: string, query: Array<[string, string]>): string {
  const u = new URL(url);
  for (const [k, v] of query) u.searchParams.set(k, v);
  return u.toString();
}

/** Remove every query parameter value (keys kept) and any userinfo: safe for logs and provenance. */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    const keys = [...new Set(u.searchParams.keys())];
    if (keys.length === 0) return u.toString();
    u.search = "";
    return `${u.toString()}?${keys.map((k) => `${encodeURIComponent(k)}=REDACTED`).join("&")}`;
  } catch {
    return "<invalid-url>";
  }
}

export interface FetchBytesOptions {
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
  /** The URL or headers carry credentials: redirects are refused, so a key is never sent to another URL. */
  credentialed?: boolean;
  /** Default GET. */
  method?: "GET" | "POST";
  /** Request body (POST). */
  body?: string;
  /** Called with the successful response before its body is read (e.g. to read Last-Modified). */
  onResponse?: (res: Response) => void;
}

/** True if the resolved auth puts anything (query parameters or headers) on the request. */
export const carriesCredentials = (auth: ResolvedAuth): boolean => auth.query.length > 0 || Object.keys(auth.headers).length > 0 || (auth.login ?? null) !== null;

/** GET a URL into memory, aborting on timeout or once maxBytes is exceeded. */
export async function fetchBytes(fetchImpl: FetchLike, url: string, opts: FetchBytesOptions = {}): Promise<Uint8Array> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new RtFetchError("invalid-url", "invalid URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new RtFetchError("invalid-url", `unsupported protocol ${parsed.protocol}`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // Node's error text can quote a request header value; with header auth that could be a credential.
  const headerAuth = Object.keys(opts.headers ?? {}).length > 0;
  const failed = (e: unknown) =>
    controller.signal.aborted
      ? new RtFetchError("timeout", `timed out after ${timeoutMs} ms`)
      : new RtFetchError("network", headerAuth ? "network error" : `network error: ${(e as Error)?.message ?? String(e)}`);
  try {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        signal: controller.signal,
        headers: opts.headers,
        redirect: opts.credentialed || headerAuth ? "error" : "follow",
        ...(opts.method ? { method: opts.method } : {}),
        ...(opts.body !== undefined ? { body: opts.body } : {}),
      });
    } catch (e) {
      throw failed(e);
    }
    if (!res.ok) {
      // Drain nothing: body may carry echoed params. Status only.
      throw new RtFetchError("http-status", `HTTP ${res.status}`, res.status);
    }
    opts.onResponse?.(res);
    return await readBodyCapped(res, maxBytes, failed);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read a response body into memory, cancelling the stream as soon as it exceeds maxBytes, so an
 * oversized body is never read whole. A failed read is reported as `readError(e)` makes it.
 */
export async function readBodyCapped(res: Response, maxBytes: number, readError: (e: unknown) => RtFetchError): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new RtFetchError("too-large", `payload declares ${declared} bytes > limit ${maxBytes}`);
  }
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new RtFetchError("too-large", `payload > limit ${maxBytes}`);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let r: Awaited<ReturnType<typeof reader.read>>;
    try {
      r = await reader.read();
    } catch (e) {
      throw readError(e);
    }
    if (r.done) break;
    total += r.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new RtFetchError("too-large", `payload > limit ${maxBytes}`);
    }
    chunks.push(r.value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/** GET + JSON.parse with the same guards. Returns `unknown`: callers must validate the shape. */
export async function fetchJson(fetchImpl: FetchLike, url: string, opts: FetchBytesOptions = {}): Promise<unknown> {
  const bytes = await fetchBytes(fetchImpl, url, { maxBytes: 1024 * 1024, ...opts });
  try {
    return JSON.parse(new TextDecoder("utf-8").decode(bytes)) as unknown;
  } catch {
    throw new RtFetchError("invalid-json", "response is not valid JSON");
  }
}
