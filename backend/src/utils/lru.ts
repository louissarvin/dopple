/** Small LRU with per-entry expiry, for request-path caches that must stay bounded. */
export class LruCache<K, V> {
  private readonly map = new Map<K, { value: V; expires: number }>();

  constructor(
    private readonly max: number,
    private readonly ttlMs: number
  ) {}

  get(key: K): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires <= Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    // Re-insert to mark as most recently used (Map keeps insertion order).
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }

  set(key: K, value: V): void {
    this.map.delete(key);
    this.map.set(key, { value, expires: Date.now() + this.ttlMs });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as K);
  }

  get size(): number {
    return this.map.size;
  }
}

/** Counting semaphore that refuses instead of queueing, so a slow upstream cannot pile up request work. */
export class TrySemaphore {
  private used = 0;

  constructor(private readonly limit: number) {}

  /** Run `fn` if a slot is free, else return `fallback` immediately. */
  async run<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    if (this.used >= this.limit) return fallback;
    this.used++;
    try {
      return await fn();
    } finally {
      this.used--;
    }
  }
}
