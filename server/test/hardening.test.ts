import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@shortly/database";
import { Redis } from "ioredis";
import request from "supertest";
import { connectTestDatabase, createUser, resetDatabase } from "../../packages/database/test/test-database";
import type { Application } from "../src/app";
import { MemoryRateLimiter, type RateLimiter, RedisRateLimiter } from "../src/modules/rate-limit/rate-limiter";
import { createTestApplication, tokenFor } from "./helpers";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "";
const body = { destinationUrl: "https://example.com/" };
let db: PrismaClient;
let app: Application;
let userId: string;

beforeAll(() => {
  db = connectTestDatabase();
  app = createTestApplication();
});
beforeEach(async () => {
  await resetDatabase(db);
  userId = await createUser(db);
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

/** Runs with an application that has special settings. */
async function withApp(env: Record<string, string>, run: (app: Application) => Promise<void>) {
  const special = createTestApplication(env);
  try {
    await run(special);
  } finally {
    await special.close();
  }
}

describe("idempotent creation", () => {
  const create = (key: string, input: object = body, user = userId) =>
    request(app.http)
      .post("/api/v1/urls")
      .auth(tokenFor(user), { type: "bearer" })
      .set("Idempotency-Key", key)
      .send(input);

  test("20 parallel requests with one key create one URL and get one answer", async () => {
    const responses = await Promise.all(Array.from({ length: 20 }, async () => create("order-1")));
    expect(responses.map(({ status }) => status)).toEqual(Array(20).fill(201));
    expect(new Set(responses.map((response) => response.body.code)).size).toBe(1);
    expect(responses.filter(({ headers }) => headers["idempotency-replayed"] === "true")).toHaveLength(19);
    expect(await db.urlMapping.count()).toBe(1);
  });

  test("a key cannot be reused for another request", async () => {
    await create("order-2").expect(201);
    const response = await create("order-2", { destinationUrl: "https://example.com/other" });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  test("a failed request does not use up its key", async () => {
    await create("first", { ...body, alias: "taken" }).expect(201);
    await create("second", { ...body, alias: "taken" }).expect(409);
    expect(await db.idempotencyKey.count({ where: { key: "second" } })).toBe(0);
    await create("second", { ...body, alias: "free" }).expect(201);
  });

  test("keys belong to one user and can be used again after they expire", async () => {
    const first = await create("shared").expect(201);
    const other = await create("shared", body, await createUser(db)).expect(201);
    expect(other.body.code).not.toBe(first.body.code);

    await db.idempotencyKey.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await create("shared").expect(201)).body.code).not.toBe(first.body.code);
  });

  test("rejects malformed keys", async () => {
    await create("has space").expect(400);
    await create("x".repeat(256)).expect(400);
  });
});

describe("rate limiter", () => {
  let redis: Redis;
  beforeAll(() => (redis = new Redis(REDIS_URL)));
  afterAll(() => redis.quit());
  const limiters: Array<[string, () => RateLimiter]> = [
    ["Redis", () => new RedisRateLimiter(redis, new MemoryRateLimiter(), (error) => { throw error; })],
    ["memory", () => new MemoryRateLimiter()],
  ];

  test.each(limiters)("%s: 50 parallel requests get exactly 10 tokens", async (_name, make) => {
    const limiter = make();
    const key = randomUUID();
    const decisions = await Promise.all(
      Array.from({ length: 50 }, () => limiter.take(key, { limit: 10, windowSeconds: 600 })),
    );
    expect(decisions.filter(({ allowed }) => allowed)).toHaveLength(10);
    expect(decisions.at(-1)).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 60 });
  });

  test("tokens come back over time", async () => {
    let now = 0;
    const limiter = new MemoryRateLimiter(100, () => now);
    const take = async () => (await limiter.take("a", { limit: 2, windowSeconds: 60 })).allowed;
    expect([await take(), await take(), await take()]).toEqual([true, true, false]);
    now = 30_000;
    expect([await take(), await take()]).toEqual([true, false]);
  });

  test("continues in memory when Redis is unreachable", async () => {
    const down = new Redis("redis://127.0.0.1:1", { enableOfflineQueue: false, retryStrategy: () => null });
    down.on("error", () => undefined);
    const onError = jest.fn();
    const limiter = new RedisRateLimiter(down, new MemoryRateLimiter(), onError);
    const limit = { limit: 1, windowSeconds: 60 };
    expect((await limiter.take("a", limit)).allowed).toBe(true);
    expect((await limiter.take("a", limit)).allowed).toBe(false);
    expect(onError).toHaveBeenCalledTimes(2);
    down.disconnect();
  });
});

describe("rate limits in the API", () => {
  const limits = {
    REDIS_URL, RATE_LIMIT_ANONYMOUS: "2", RATE_LIMIT_FREE: "4", RATE_LIMIT_PRO: "6", RATE_LIMIT_AUTH: "3",
  };
  const allowed = async (count: number, send: () => PromiseLike<{ status: number }>) => {
    let passed = 0;
    for (let i = 0; i < count; i++) if ((await send()).status !== 429) passed++;
    return passed;
  };
  beforeEach(async () => {
    const redis = new Redis(REDIS_URL);
    await redis.flushall();
    await redis.quit();
  });

  test("anonymous callers and each plan have their own limit", async () => {
    await withApp(limits, async ({ http }) => {
      await new Promise((resolve) => setTimeout(resolve, 200)); // Let Redis connect.
      const list = (token?: string) => {
        const call = request(http).get("/api/v1/urls");
        return token ? call.auth(token, { type: "bearer" }) : call;
      };
      const free = tokenFor(userId);
      const pro = tokenFor(await createUser(db), {}, undefined, "PRO");
      expect(await allowed(8, () => list())).toBe(2);
      expect(await allowed(8, () => list("invalid"))).toBe(0); // Same bucket as anonymous.
      expect(await allowed(8, () => list(free))).toBe(4);
      expect(await allowed(8, () => list(pro))).toBe(6);

      const blocked = await list(free);
      expect(blocked.body.error.code).toBe("RATE_LIMITED");
      expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
      expect(blocked.headers["ratelimit-limit"]).toBe("4");
    });
  });

  test("password guesses for one account are limited across IP addresses", async () => {
    const env = { ...limits, REDIS_URL: "", RATE_LIMIT_ANONYMOUS: "1000", TRUST_PROXY_HOPS: "1" };
    await withApp(env, async ({ http }) => {
      let address = 0;
      const guess = () =>
        request(http)
          .post("/api/v1/auth/login")
          .set("X-Forwarded-For", `203.0.113.${++address}`)
          .send({ email: "ada@example.com", password: "a wrong guess" });
      expect(await allowed(6, guess)).toBe(3);
    });
  });

  test("a client cannot fake its IP address without a trusted proxy", async () => {
    await withApp({ ...limits, REDIS_URL: "" }, async ({ http }) => {
      let address = 0;
      const call = () => request(http).get("/api/v1/urls").set("X-Forwarded-For", `203.0.113.${++address}`);
      expect(await allowed(5, call)).toBe(2);
    });
  });
});

describe("HTTP protection", () => {
  test("API responses carry security headers; redirects keep the referrer policy alone", async () => {
    const api = await request(app.http).get("/api/v1/urls");
    expect(api.headers).toMatchObject({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": expect.any(String),
      "strict-transport-security": expect.any(String),
    });
    expect(api.headers["x-powered-by"]).toBeUndefined();
    expect((await request(app.http).get("/unknown")).headers["referrer-policy"]).toBeUndefined();
  });

  test("CORS answers listed origins only", async () => {
    await withApp({ CORS_ORIGINS: "https://app.example.com" }, async ({ http }) => {
      const preflight = (origin: string) =>
        request(http)
          .options("/api/v1/urls")
          .set({ Origin: origin, "Access-Control-Request-Method": "POST" });
      const good = await preflight("https://app.example.com");
      expect(good.headers["access-control-allow-origin"]).toBe("https://app.example.com");
      expect(good.headers["access-control-allow-credentials"]).toBe("true");
      expect((await preflight("https://evil.example")).headers["access-control-allow-origin"]).toBeUndefined();
    });
  });

  test("request IDs are returned, kept when safe, and replaced when not", async () => {
    const send = (id: string) => request(app.http).get("/unknown").set("X-Request-Id", id);
    const kept = await send("trace-12345678");
    expect(kept.headers["x-request-id"]).toBe("trace-12345678");
    expect(kept.body.error.requestId).toBe("trace-12345678");
    expect((await send("bad id {}")).headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("a database outage gives 503 without internal details", async () => {
    await withApp({ DATABASE_URL: "postgresql://user:hunter2@127.0.0.1:1/none" }, async ({ http }) => {
      const responses = [
        await request(http).get("/abc"),
        await request(http).get("/api/v1/urls").auth(tokenFor(userId), { type: "bearer" }),
      ];
      for (const response of responses) {
        expect(response.status).toBe(503);
        expect(response.body.error.code).toBe("SERVICE_UNAVAILABLE");
        expect(response.text).not.toMatch(/hunter2|prisma|127\.0\.0\.1|node_modules/i);
      }
      await request(http).get("/health").expect(200);
      await request(http).get("/ready").expect(503);
    });
  });

  test("a deleted user's token gives 401, with and without an idempotency key", async () => {
    const create = () =>
      request(app.http).post("/api/v1/urls").auth(tokenFor(randomUUID()), { type: "bearer" }).send(body);
    expect((await create()).status).toBe(401);
    expect((await create().set("Idempotency-Key", "a")).status).toBe(401);
  });

  test("an exhausted connection pool gives 503, then recovers", async () => {
    await withApp({ DATABASE_POOL_MAX: "1" }, async ({ http }) => {
      const blocker = db.$transaction(
        async (tx) => {
          await tx.$executeRaw`LOCK TABLE users IN ACCESS EXCLUSIVE MODE`;
          await new Promise((resolve) => setTimeout(resolve, 6_500));
        },
        { timeout: 10_000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      const me = request(http).get("/api/v1/auth/me").auth(tokenFor(userId), { type: "bearer" });
      const waiting = me.then((response) => response.status); // Holds the only connection.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await request(http).get("/abc")).status).toBe(503);
      await blocker;
      expect(await waiting).toBe(200);
      expect((await request(http).get("/abc")).status).toBe(404);
    });
  }, 15_000);

  test("the server survives PostgreSQL closing its idle connections", async () => {
    await request(app.http).get("/ready").expect(200);
    await db.$queryRaw`
      SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid()`;
    await new Promise((resolve) => setTimeout(resolve, 200));
    await request(app.http).get("/ready").expect(200);
  });

  test("a draining server stays alive but is not ready", async () => {
    await withApp({}, async (draining) => {
      draining.drain();
      await request(draining.http).get("/ready").expect(503);
      await request(draining.http).get("/health").expect(200);
    });
  });
});
