/**
 * Per-client token bucket: `perMinute` requests per minute, with a burst of the same size. In memory,
 * so it is per process (one Vialo process serves one SQLite store; see docs/remote-mcp.md). The number
 * of tracked clients is capped so a flood of distinct addresses cannot grow memory without bound.
 */
import type { IncomingMessage } from "node:http";

export type TakeResult = { ok: true } | { ok: false; retryAfterS: number };

export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly perMinute: number,
    private readonly now: () => number = () => Date.now(),
    private readonly maxClients = 10_000,
  ) {}

  take(key: string): TakeResult {
    if (this.perMinute <= 0) return { ok: true };
    const t = this.now();
    let b = this.buckets.get(key);
    if (b) {
      b.tokens = Math.min(this.perMinute, b.tokens + ((t - b.at) * this.perMinute) / 60_000);
      b.at = t;
      this.buckets.delete(key); // re-insert: Map order then runs from least to most recently seen
    } else {
      if (this.buckets.size >= this.maxClients) this.evict(t);
      b = { tokens: this.perMinute, at: t };
    }
    this.buckets.set(key, b);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, retryAfterS: Math.max(1, Math.ceil(((1 - b.tokens) * 60) / this.perMinute)) };
  }

  get trackedClients(): number {
    return this.buckets.size;
  }

  /** Drop buckets that have refilled (forgetting them changes nothing); if none, the least recently seen half. */
  private evict(t: number): void {
    for (const [k, b] of this.buckets) {
      if (b.tokens + ((t - b.at) * this.perMinute) / 60_000 >= this.perMinute) this.buckets.delete(k);
    }
    if (this.buckets.size < this.maxClients) return;
    let n = Math.ceil(this.buckets.size / 2);
    for (const k of this.buckets.keys()) {
      if (n-- <= 0) break;
      this.buckets.delete(k);
    }
  }
}

/**
 * The client's address. With `trustProxyHops` reverse proxies in front (each appending to
 * X-Forwarded-For), the client is that many entries from the right; anything further left is
 * client-supplied and ignored. Without trusted proxies the socket address is used.
 */
export function clientAddress(req: IncomingMessage, trustProxyHops: number): string {
  const socket = req.socket.remoteAddress ?? "unknown";
  if (trustProxyHops <= 0) return socket;
  const raw = req.headers["x-forwarded-for"];
  const header = Array.isArray(raw) ? raw.join(",") : raw;
  if (!header) return socket;
  const hops = header
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // Fewer entries than trusted proxies: the chain is not the expected one, so trust only the socket.
  return hops.length >= trustProxyHops ? hops[hops.length - trustProxyHops]! : socket;
}
