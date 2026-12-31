export interface UrlCacheKey {
  domainId: string;
  shortCode: string;
}

/** A URL as stored in the cache. Dates are epoch milliseconds. */
export interface CachedUrl {
  version: number;
  destinationUrl: string;
  redirectStatus: number;
  status: "ACTIVE" | "DISABLED" | "EXPIRED" | "DELETED";
  expiresAt: number | null;
}

export type CacheLookup =
  | { hit: true; /** null means "known not to exist". */ url: CachedUrl | null }
  | { hit: false };

/** Implementations must never throw: a cache failure is a cache miss. */
export interface UrlCache {
  get(key: UrlCacheKey): Promise<CacheLookup>;
  /** Stores the URL, or its absence, unless the cache knows a newer version. */
  set(key: UrlCacheKey, url: CachedUrl | null): Promise<void>;
  /** Drops the entry and rejects later writes older than `version`. */
  invalidate(key: UrlCacheKey, version: number): Promise<void>;
}

/** Used when Redis is not configured. */
export const noUrlCache: UrlCache = {
  get: async () => ({ hit: false }),
  set: async () => undefined,
  invalidate: async () => undefined,
};
