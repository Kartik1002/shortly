import type { CachedUrl, UrlCache, UrlCacheKey } from "./url-cache";

/** Cache-aside lookup that lets concurrent misses share one database read. */
export class CachedUrlLookup {
  private readonly inFlight = new Map<string, Promise<CachedUrl | null>>();

  constructor(
    private readonly cache: UrlCache,
    private readonly loadFromDatabase: (key: UrlCacheKey) => Promise<CachedUrl | null>,
  ) {}

  async find(key: UrlCacheKey): Promise<CachedUrl | null> {
    const cached = await this.cache.get(key);
    return cached.hit ? cached.url : this.load(key);
  }

  /** Call after the database change has been committed. */
  async invalidate(key: UrlCacheKey, version: number): Promise<void> {
    // A read that is already running may return the old row. Later requests
    // must not join it.
    this.inFlight.delete(inFlightKey(key));
    await this.cache.invalidate(key, version);
  }

  private load(key: UrlCacheKey): Promise<CachedUrl | null> {
    const id = inFlightKey(key);
    const running = this.inFlight.get(id);
    if (running) return running;

    const loading = this.loadFromDatabase(key);
    this.inFlight.set(id, loading);
    const forget = () => {
      if (this.inFlight.get(id) === loading) this.inFlight.delete(id);
    };
    // Visitors do not wait for the cache write. The read stays shared until the
    // write ends, so there is no gap in which a request finds neither.
    loading.then((url) => this.cache.set(key, url)).then(forget, forget);
    return loading;
  }
}

function inFlightKey({ domainId, shortCode }: UrlCacheKey): string {
  return `${domainId}:${shortCode}`;
}
