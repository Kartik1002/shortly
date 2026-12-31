import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ShortCodeExhaustedError, ShortCodeGenerationError } from "./errors";
import type { ShortCodeGenerator } from "./short-code-generator";

export interface RetryPolicy {
  /** Total attempts, including the first. */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: Readonly<RetryPolicy> = {
  maxAttempts: 5,
  baseDelayMs: 5,
  maxDelayMs: 100,
};

/** Upper limit of the wait after a failed attempt (1 = first): base, 2x, 4x... */
export function backoffCapMs(attempt: number, policy: RetryPolicy): number {
  return Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
}

/**
 * Generates codes until `tryInsert` stores one.
 *
 * `tryInsert` must be a single atomic insert backed by a unique constraint and
 * return null ONLY when the code is taken. Its errors are not retried: after a
 * lost connection we cannot know whether the row was saved.
 *
 * Do not call this inside an open transaction, because the waits between
 * attempts would hold a database connection.
 */
export async function insertWithUniqueCode<T>(
  generator: ShortCodeGenerator,
  tryInsert: (shortCode: string) => Promise<T | null>,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  sleep: (ms: number) => Promise<unknown> = delay,
): Promise<T> {
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1) {
    throw new RangeError("maxAttempts must be a positive integer");
  }

  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    let shortCode: string;
    try {
      shortCode = await generator.generate();
    } catch (error) {
      throw new ShortCodeGenerationError(error);
    }

    const inserted = await tryInsert(shortCode);
    if (inserted !== null) return inserted;

    if (attempt < policy.maxAttempts) {
      // Full jitter: any whole number of milliseconds from 0 to the cap.
      await sleep(randomInt(Math.floor(backoffCapMs(attempt, policy)) + 1));
    }
  }
  throw new ShortCodeExhaustedError(policy.maxAttempts);
}
