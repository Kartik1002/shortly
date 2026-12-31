import { randomInt } from "node:crypto";
import type { Redis } from "ioredis";
import type { CachedUrl, CacheLookup, UrlCache, UrlCacheKey } from "./url-cache";

export interface RedisUrlCacheOptions {
  ttlSeconds: number;
  negativeTtlSeconds: number;
  onError(error: unknown, operation: string): void;
}

/**
 * Values look like `<version>|<content>`, where content is JSON for a URL,
 * "missing" for a URL that does not exist, or "stale" after an invalidation.
 */
const MISSING = "missing";
const STALE = "stale";
const MISSING_VERSION = 0;

/** Must outlast any database read that started before the invalidation. */
const STALE_MARKER_TTL_MS = 30_000;

// Redis runs a script as one step, so nothing can happen between GET and SET.
const SET_UNLESS_OLDER = `
local current = redis.call('GET', KEYS[1])
if current then
  local version = tonumber(string.match(current, '^(%d+)|'))
  if version and version > tonumber(ARGV[1]) then return 0 end
end
redis.call('SET', KEYS[1], ARGV[1] .. '|' .. ARGV[2], 'PX', ARGV[3])
return 1`;

export function urlCacheKey({ domainId, shortCode }: UrlCacheKey): string {
  return `url:${domainId}:${shortCode}`;
}

export class RedisUrlCache implements UrlCache {
  constructor(
    private readonly redis: Redis,
    private readonly options: RedisUrlCacheOptions,
  ) {}

  async get(key: UrlCacheKey): Promise<CacheLookup> {
    try {
      const value = await this.redis.get(urlCacheKey(key));
      if (value === null) return { hit: false };
      const content = value.slice(value.indexOf("|") + 1);
      if (content === STALE) return { hit: false };
      if (content === MISSING) return { hit: true, url: null };
      return { hit: true, url: JSON.parse(content) as CachedUrl };
    } catch (error) {
      this.options.onError(error, "get");
      return { hit: false };
    }
  }

  async set(key: UrlCacheKey, url: CachedUrl | null): Promise<void> {
    const ttlMs = (url ? this.options.ttlSeconds : this.options.negativeTtlSeconds) * 1_000;
    await this.write(
      "set",
      key,
      url?.version ?? MISSING_VERSION,
      url ? JSON.stringify(url) : MISSING,
      // Up to 10% shorter, so keys cached together do not all expire together.
      ttlMs - randomInt(Math.floor(ttlMs / 10) + 1),
    );
  }

  async invalidate(key: UrlCacheKey, version: number): Promise<void> {
    // A marker instead of DEL: after DEL, a slow reader could still store the
    // old URL, because Redis would have no version left to compare with.
    await this.write("invalidate", key, version, STALE, STALE_MARKER_TTL_MS);
  }

  private async write(
    operation: string,
    key: UrlCacheKey,
    version: number,
    content: string,
    ttlMs: number,
  ): Promise<void> {
    try {
      await this.redis.eval(SET_UNLESS_OLDER, 1, urlCacheKey(key), version, content, ttlMs);
    } catch (error) {
      this.options.onError(error, operation);
    }
  }
}
