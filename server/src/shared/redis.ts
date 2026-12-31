import { Redis } from "ioredis";
import type { Logger } from "pino";

/** Connection tuned for a cache: failing fast matters more than succeeding. */
export function createCacheRedis(url: string, timeoutMs: number, logger: Logger): Redis {
  const redis = new Redis(url, {
    connectTimeout: 1_000,
    commandTimeout: timeoutMs,
    // While disconnected, fail commands immediately instead of queueing them.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
  });
  redis.on("ready", () => logger.info("Redis connected"));
  // Reported once per outage, not on every reconnection attempt.
  let reported = false;
  redis.on("ready", () => (reported = false));
  redis.on("error", (error: Error) => {
    if (!reported) logger.warn({ err: error }, "Redis unavailable; reading from PostgreSQL");
    reported = true;
  });
  return redis;
}

/** Connection for the worker, which should wait for Redis instead of giving up. */
export function createWorkerRedis(url: string, logger: Logger): Redis {
  const redis = new Redis(url, { maxRetriesPerRequest: null });
  redis.on("error", (error: Error) => logger.warn({ err: error }, "Redis connection problem"));
  return redis;
}
