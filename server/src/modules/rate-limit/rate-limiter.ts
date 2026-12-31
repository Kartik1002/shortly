import type { Redis } from "ioredis";

/**
 * Token bucket: a bucket holds `limit` tokens and refills completely over the
 * window. Each request takes one. Short bursts pass; a steady excess does not.
 */
export interface Limit {
  limit: number;
  windowSeconds: number;
}

export interface Decision {
  allowed: boolean;
  remaining: number;
  /** 0 when allowed. */
  retryAfterSeconds: number;
}

export interface RateLimiter {
  take(key: string, limit: Limit): Promise<Decision>;
}

/** Runs inside Redis, so concurrent requests cannot spend the same token. */
const TAKE_TOKEN = `
local limit, window = tonumber(ARGV[1]), tonumber(ARGV[2])
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local bucket = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = math.min(limit, (tonumber(bucket[1]) or limit)
  + math.max(0, now - (tonumber(bucket[2]) or now)) * limit / window)
local allowed = tokens >= 1 and 1 or 0
tokens = tokens - allowed
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'at', now)
redis.call('PEXPIRE', KEYS[1], window)
local wait = allowed == 1 and 0 or math.ceil((1 - tokens) * window / limit)
return {allowed, math.floor(tokens), wait}`;

export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly redis: Redis,
    /** Used while Redis is unavailable. */
    private readonly fallback: RateLimiter,
    private readonly onError: (error: unknown) => void,
  ) {}

  async take(key: string, limit: Limit): Promise<Decision> {
    try {
      const [allowed, remaining, waitMs] = (await this.redis.eval(
        TAKE_TOKEN, 1, `rate:${key}`, limit.limit, limit.windowSeconds * 1_000,
      )) as [number, number, number];
      return { allowed: allowed === 1, remaining, retryAfterSeconds: Math.ceil(waitMs / 1_000) };
    } catch (error) {
      this.onError(error);
      return this.fallback.take(key, limit);
    }
  }
}

/** The same rules per process. Several servers would each allow the full limit. */
export class MemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly maxBuckets = 50_000,
    private readonly now: () => number = Date.now,
  ) {}

  async take(key: string, { limit, windowSeconds }: Limit): Promise<Decision> {
    const now = this.now();
    const perMs = limit / (windowSeconds * 1_000);
    const old = this.buckets.get(key) ?? { tokens: limit, at: now };
    let tokens = Math.min(limit, old.tokens + (now - old.at) * perMs);
    const allowed = tokens >= 1;
    if (allowed) tokens -= 1;
    // Re-inserting keeps the least recently used bucket first.
    this.buckets.delete(key);
    if (this.buckets.size >= this.maxBuckets) {
      const oldest = this.buckets.keys().next();
      if (!oldest.done) this.buckets.delete(oldest.value);
    }
    this.buckets.set(key, { tokens, at: now });
    return {
      allowed,
      remaining: Math.floor(tokens),
      retryAfterSeconds: allowed ? 0 : Math.ceil((1 - tokens) / perMs / 1_000),
    };
  }
}
