import { randomBytes } from "node:crypto";
import { FF1 } from "@noble/ciphers/ff1";
import {
  backoffCapMs,
  type IdRangeStore,
  insertWithUniqueCode,
  LeasedRangeIdGenerator,
  SecureRandomBase62Generator,
  type ShortCodeGenerator,
  ShortCodeExhaustedError,
  ShortCodeGenerationError,
} from "../src/modules/short-code";

const policy = { maxAttempts: 4, baseDelayMs: 10, maxDelayMs: 25 };
const key = randomBytes(32);

function sequence(...codes: string[]): ShortCodeGenerator {
  return { generate: async () => codes.shift() ?? "none" };
}

function memoryStore(): IdRangeStore & { leases: number } {
  let next = 0n;
  return {
    leases: 0,
    async lease(size) {
      this.leases++;
      const start = next;
      next += BigInt(size);
      await new Promise(setImmediate);
      return start;
    },
  };
}

describe("SecureRandomBase62Generator", () => {
  test("uses the configured length and only base62 characters", async () => {
    expect(await new SecureRandomBase62Generator().generate()).toMatch(/^[0-9A-Za-z]{7}$/);
    expect(await new SecureRandomBase62Generator({ length: 12 }).generate()).toMatch(/^[0-9A-Za-z]{12}$/);
  });

  test.each([0, 5, 33, 7.5, Number.NaN])("rejects length %p", (length) => {
    expect(() => new SecureRandomBase62Generator({ length })).toThrow(RangeError);
  });

  test("never calls Math.random", async () => {
    const spy = jest.spyOn(Math, "random");
    await new SecureRandomBase62Generator().generate();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("insertWithUniqueCode", () => {
  test("retries after collisions, with jittered waits below the cap", async () => {
    const waits: number[] = [];
    const tryInsert = jest.fn(async (code: string) => (code === "free" ? code : null));
    const result = await insertWithUniqueCode(
      sequence("taken1", "taken2", "free"),
      tryInsert,
      policy,
      async (ms) => waits.push(ms),
    );
    expect(result).toBe("free");
    expect(tryInsert).toHaveBeenCalledTimes(3);
    expect(waits).toHaveLength(2);
    waits.forEach((ms, i) => expect(ms).toBeLessThanOrEqual(backoffCapMs(i + 1, policy)));
  });

  test("backoff doubles until it reaches the maximum", () => {
    expect([1, 2, 3, 4].map((attempt) => backoffCapMs(attempt, policy))).toEqual([10, 20, 25, 25]);
  });

  test("gives up after the configured number of attempts", async () => {
    const tryInsert = jest.fn(async () => null);
    const sleep = jest.fn(async () => undefined);
    await expect(insertWithUniqueCode(sequence(), tryInsert, policy, sleep)).rejects.toEqual(
      new ShortCodeExhaustedError(4),
    );
    expect(tryInsert).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  test("reports a generator failure without touching the database", async () => {
    const cause = new Error("entropy unavailable");
    const tryInsert = jest.fn();
    const attempt = insertWithUniqueCode({ generate: () => Promise.reject(cause) }, tryInsert, policy);
    await expect(attempt).rejects.toBeInstanceOf(ShortCodeGenerationError);
    await expect(attempt).rejects.toMatchObject({ cause });
    expect(tryInsert).not.toHaveBeenCalled();
  });

  test("does not retry a database error", async () => {
    const tryInsert = jest.fn().mockRejectedValue(new Error("connection lost"));
    await expect(insertWithUniqueCode(sequence("abc"), tryInsert, policy)).rejects.toThrow("connection lost");
    expect(tryInsert).toHaveBeenCalledTimes(1);
  });
});

describe("LeasedRangeIdGenerator", () => {
  test("the FF1 library matches NIST sample 1", () => {
    const nistKey = Uint8Array.from(Buffer.from("2B7E151628AED2A6ABF7158809CF4F3C", "hex"));
    expect(FF1(10, nistKey).encrypt([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])).toEqual([2, 4, 3, 3, 4, 7, 7, 4, 8, 4]);
  });

  test("concurrent calls get different codes and share leases", async () => {
    const store = memoryStore();
    const generator = new LeasedRangeIdGenerator({ store, key, blockSize: 100 });
    const codes = await Promise.all(Array.from({ length: 250 }, () => generator.generate()));
    expect(new Set(codes).size).toBe(250);
    codes.forEach((code) => expect(code).toMatch(/^[0-9A-Za-z]{7}$/));
    expect(store.leases).toBe(3);
  });

  test("a restarted server never reuses the abandoned block", async () => {
    const store = memoryStore();
    const before = await new LeasedRangeIdGenerator({ store, key }).generate();
    const after = await new LeasedRangeIdGenerator({ store, key }).generate();
    expect(after).not.toBe(before);
    expect(store.leases).toBe(2);
  });

  test("recovers after a failed lease", async () => {
    const lease = jest.fn().mockRejectedValueOnce(new Error("database down")).mockResolvedValue(0n);
    const generator = new LeasedRangeIdGenerator({ store: { lease }, key });
    await expect(generator.generate()).rejects.toThrow("database down");
    await expect(generator.generate()).resolves.toHaveLength(7);
  });

  test("stops when the code space is used up", async () => {
    const store = { lease: async () => 62n ** 7n - 1n };
    await expect(new LeasedRangeIdGenerator({ store, key, blockSize: 2 }).generate()).rejects.toThrow("used up");
  });
});
