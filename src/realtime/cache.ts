/**
 * Tiny per-key TTL cache with in-flight de-duplication. Values keep whatever timestamps they carry.
 * Bounded: expired entries are swept on set(), and past `maxEntries` the oldest-inserted entries are
 * evicted (stop-arrival keys are per stop code, so the key space is user-driven).
 */
export const DEFAULT_MAX_CACHE_ENTRIES = 512;

export class TtlCache<V> {
  private readonly entries = new Map<string, { expiresAtMs: number; value: V }>();
  private readonly inflight = new Map<string, Promise<V>>();

  constructor(
    private readonly now: () => number,
    private readonly maxEntries: number = DEFAULT_MAX_CACHE_ENTRIES,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string): V | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (this.now() >= e.expiresAtMs) {
      this.entries.delete(key);
      return undefined;
    }
    return e.value;
  }

  set(key: string, value: V, ttlSeconds: number): void {
    if (ttlSeconds <= 0) return;
    const t = this.now();
    for (const [k, e] of this.entries) if (t >= e.expiresAtMs) this.entries.delete(k);
    this.entries.delete(key); // re-insert at the end (insertion order = eviction order)
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { expiresAtMs: t + ttlSeconds * 1000, value });
  }

  /** Run `load` once per key at a time; concurrent callers share the same promise. */
  async dedupe(key: string, load: () => Promise<V>): Promise<V> {
    const p = this.inflight.get(key);
    if (p) return p;
    const q = load().finally(() => this.inflight.delete(key));
    this.inflight.set(key, q);
    return q;
  }

  clear(): void {
    this.entries.clear();
  }
}
