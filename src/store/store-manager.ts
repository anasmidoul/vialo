/**
 * StoreManager — holds the region's current store and swaps to a new build without downtime.
 *
 * refreshIfChanged() re-reads current.json; when it points to a new version the new store is
 * opened and becomes current. The old handle is closed only once every in-flight user has released
 * it (reference counting via acquire()/use()), so a long-running server picks up the daily refresh
 * without interrupting queries.
 */
import { readPointer, resolvePointerDb } from "./layout.js";
import { SqliteStore, type OpenStoreOptions } from "./sqlite-store.js";
import type { StaticStore } from "./types.js";

interface Handle {
  store: SqliteStore;
  version: string;
  refs: number;
  retired: boolean;
}

export interface StoreLease {
  readonly store: StaticStore;
  release(): void;
}

export class StoreManager {
  private currentHandle: Handle | null = null;
  private readonly retired = new Set<Handle>();

  constructor(
    readonly regionId: string,
    readonly dataDir: string,
    /** Options for every store opened (e.g. the region's stopNameVocabulary for legacy stores). */
    private readonly openOptions: Omit<OpenStoreOptions, "regionId"> = {},
  ) {}

  /** Open the store current.json points to (idempotent). Throws if none has been built. */
  open(): StaticStore {
    if (!this.currentHandle) {
      if (!this.refreshIfChanged()) throw new Error(`No store built for region '${this.regionId}' under ${this.dataDir}`);
    }
    return this.currentHandle!.store;
  }

  /** The current store. Prefer use()/acquire() for work that may span a refresh. */
  get current(): StaticStore {
    return this.open();
  }

  get currentVersion(): string | null {
    return this.currentHandle?.version ?? null;
  }

  /** Borrow the current store; call release() when done so a retired store can be closed. */
  acquire(): StoreLease {
    this.open();
    const h = this.currentHandle!;
    h.refs++;
    let released = false;
    return {
      store: h.store,
      release: () => {
        if (released) return;
        released = true;
        h.refs--;
        this.maybeClose(h);
      },
    };
  }

  /** Run fn with the current store, holding a lease for its whole (possibly async) duration. */
  async use<T>(fn: (store: StaticStore) => T | Promise<T>): Promise<T> {
    const lease = this.acquire();
    try {
      return await fn(lease.store);
    } finally {
      lease.release();
    }
  }

  /** Re-read current.json; open and swap to a new version if it changed. Returns true if swapped. */
  refreshIfChanged(): boolean {
    const pointer = readPointer(this.dataDir, this.regionId);
    if (!pointer) return false;
    if (this.currentHandle && this.currentHandle.version === pointer.storeVersion) return false;
    const store = new SqliteStore(resolvePointerDb(this.dataDir, pointer), { ...this.openOptions, regionId: this.regionId });
    const old = this.currentHandle;
    this.currentHandle = { store, version: pointer.storeVersion, refs: 0, retired: false };
    if (old) {
      old.retired = true;
      this.retired.add(old);
      this.maybeClose(old);
    }
    return true;
  }

  /** Number of retired stores still held open by in-flight users. */
  get pendingRetired(): number {
    return this.retired.size;
  }

  close(): void {
    for (const h of this.retired) h.store.close();
    this.retired.clear();
    this.currentHandle?.store.close();
    this.currentHandle = null;
  }

  private maybeClose(h: Handle): void {
    if (h.retired && h.refs <= 0) {
      h.store.close();
      this.retired.delete(h);
    }
  }
}
