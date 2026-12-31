import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { PLATFORM_DOMAIN_ID, type PrismaClient } from "@shortly/database";
import { Redis } from "ioredis";
import { pino } from "pino";
import request from "supertest";
import { connectTestDatabase, createUser, resetDatabase } from "../../../packages/database/test/test-database";
import type { Application } from "../src/app";
import { type CachedUrl, CachedUrlLookup, RedisUrlCache, urlCacheKey } from "../src/modules/url-cache";
import { createCacheRedis } from "../src/shared/redis";
import { createTestApplication, tokenFor } from "./helpers";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "";
let redis: Redis;
const newKey = () => ({ domainId: randomUUID(), shortCode: "abc" });
const url = (version = 1): CachedUrl => ({
  version,
  destinationUrl: `https://example.com/v${version}`,
  redirectStatus: 302,
  status: "ACTIVE",
  expiresAt: null,
});
const newCache = (client = redis, ttlSeconds = 60) => {
  const onError = jest.fn();
  return Object.assign(new RedisUrlCache(client, { ttlSeconds, negativeTtlSeconds: 5, onError }), { onError });
};

beforeAll(() => {
  redis = new Redis(REDIS_URL);
});
afterAll(() => redis.quit());

describe("CachedUrlLookup with Redis", () => {
  test("a miss reads the database once, then the cache answers", async () => {
    const key = newKey();
    const load = jest.fn(async () => url());
    const lookup = new CachedUrlLookup(newCache(), load);
    expect(await lookup.find(key)).toEqual(url());
    await waitForKey(urlCacheKey(key));
    expect(await lookup.find(key)).toEqual(url());
    expect(load).toHaveBeenCalledTimes(1);
  });

  test("uses the documented key format and a jittered TTL", async () => {
    const key = newKey();
    await newCache().set(key, url());
    const ttl = await redis.pttl(`url:${key.domainId}:${key.shortCode}`);
    expect(ttl).toBeGreaterThan(53_000);
    expect(ttl).toBeLessThanOrEqual(60_000);
  });

  test("missing URLs are cached briefly", async () => {
    const key = newKey();
    const load = jest.fn(async () => null);
    const lookup = new CachedUrlLookup(newCache(), load);
    expect(await lookup.find(key)).toBeNull();
    await waitForKey(urlCacheKey(key));
    expect(await lookup.find(key)).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
    expect(await redis.pttl(urlCacheKey(key))).toBeLessThanOrEqual(5_000);
  });

  test("an expired entry is loaded again", async () => {
    const key = newKey();
    const load = jest.fn(async () => url());
    const lookup = new CachedUrlLookup(newCache(redis, 1), load);
    await lookup.find(key);
    await waitForKey(urlCacheKey(key));
    await delay(1_100);
    await lookup.find(key);
    expect(load).toHaveBeenCalledTimes(2);
  });

  test("100 concurrent misses share one database read", async () => {
    const load = jest.fn(async () => {
      await delay(50);
      return url();
    });
    const lookup = new CachedUrlLookup(newCache(), load);
    const key = newKey();
    const results = await Promise.all(Array.from({ length: 100 }, () => lookup.find(key)));
    expect(load).toHaveBeenCalledTimes(1);
    results.forEach((result) => expect(result).toEqual(url()));
  });

  test("a failed database read reaches every waiter and is not remembered", async () => {
    const load = jest.fn().mockRejectedValueOnce(new Error("db down")).mockResolvedValue(url());
    const lookup = new CachedUrlLookup(newCache(), load);
    const key = newKey();
    const results = await Promise.allSettled([lookup.find(key), lookup.find(key)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(await lookup.find(key)).toEqual(url());
  });

  test("a slow reader cannot store an old version after an update", async () => {
    const key = newKey();
    const cache = newCache();
    let finishOldRead = (_: CachedUrl) => {};
    const oldRead = new Promise<CachedUrl>((resolve) => (finishOldRead = resolve));
    const load = jest.fn().mockReturnValueOnce(oldRead).mockResolvedValue(url(2));
    const lookup = new CachedUrlLookup(cache, load);

    const slow = lookup.find(key);
    await delay(20); // The old read is now running.
    await lookup.invalidate(key, 2); // Version 2 has been committed.
    // A request after the update must not join the old read.
    expect(await lookup.find(key)).toEqual(url(2));
    finishOldRead(url(1));
    await slow;
    await delay(20);
    expect(await lookup.find(key)).toEqual(url(2));
  });

  test("late results from before a change are rejected", async () => {
    const key = newKey();
    const cache = newCache();
    await cache.invalidate(key, 1);
    await cache.set(key, null); // "Missing", read before the URL was created.
    expect(await cache.get(key)).toEqual({ hit: false });
    await cache.invalidate(key, 2);
    await cache.set(key, url(1)); // Read before the update.
    expect(await cache.get(key)).toEqual({ hit: false });
  });

  test("a corrupt entry counts as a miss", async () => {
    const key = newKey();
    const cache = newCache();
    await redis.set(urlCacheKey(key), "1|{oops");
    expect(await cache.get(key)).toEqual({ hit: false });
    expect(cache.onError).toHaveBeenCalled();
  });
});

describe("redirects through the HTTP API", () => {
  let db: PrismaClient;
  let token: string;
  const apps: Application[] = [];
  const start = (env: Record<string, string>) => {
    const app = createTestApplication(env);
    apps.push(app);
    return app;
  };
  const visit = (app: Application, code: string) => request(app.http).get(`/${code}`).set("Host", "sho.rt");
  const send = (app: Application, method: "post" | "patch" | "delete", path = "") =>
    request(app.http)[method](`/api/v1/urls${path}`).auth(token, { type: "bearer" });
  const changeBehindTheCache = (shortCode: string) =>
    db.urlMapping.update({
      where: { domainId_shortCode: { domainId: PLATFORM_DOMAIN_ID, shortCode } },
      data: { destinationUrl: "https://changed.example/" },
    });

  beforeAll(() => {
    db = connectTestDatabase();
  });
  beforeEach(async () => {
    await resetDatabase(db);
    await redis.flushall();
    token = tokenFor(await createUser(db));
  });
  afterEach(() => Promise.all(apps.splice(0).map((app) => app.close())));
  afterAll(() => db.$disconnect());

  const cacheVisited = async (app: Application, alias: string) => {
    await send(app, "post").send({ destinationUrl: "https://old.example/", alias }).expect(201);
    // Retry until the new connection is ready and the value is cached.
    await expectEventually(async () => {
      await visit(app, alias).expect(302);
      expect(await redis.get(`url:${PLATFORM_DOMAIN_ID}:${alias}`)).toContain("old.example");
    });
  };

  test("a cached redirect does not read PostgreSQL", async () => {
    const app = start({ REDIS_URL });
    await cacheVisited(app, "cached");
    await changeBehindTheCache("cached");
    await visit(app, "cached").expect("Location", "https://old.example/");
  });

  test("updates, deactivation and deletion are visible at once, on every server", async () => {
    const [writer, reader] = [start({ REDIS_URL }), start({ REDIS_URL })];
    await cacheVisited(writer, "live");
    await cacheVisited(reader, "other");
    await visit(reader, "live").expect("Location", "https://old.example/");

    await send(writer, "patch", "/live").send({ destinationUrl: "https://new.example/" }).expect(200);
    await visit(reader, "live").expect("Location", "https://new.example/");
    await send(writer, "patch", "/live").send({ status: "DISABLED" }).expect(200);
    await visit(reader, "live").expect(404);
    await send(writer, "patch", "/live").send({ status: "ACTIVE" }).expect(200);
    await visit(reader, "live").expect(302);
    await send(writer, "delete", "/live").expect(204);
    await visit(reader, "live").expect(410);
  });

  test("an alias works immediately after being cached as missing", async () => {
    const app = start({ REDIS_URL });
    await cacheVisited(app, "warm-up");
    await visit(app, "soon").expect(404);
    await waitForKey(`url:${PLATFORM_DOMAIN_ID}:soon`);
    await send(app, "post").send({ destinationUrl: "https://new.example/", alias: "soon" }).expect(201);
    await visit(app, "soon").expect(302);
  });

  test("a cached URL still stops working when its time is up", async () => {
    const app = start({ REDIS_URL });
    await cacheVisited(app, "warm-up");
    const expiresAt = new Date(Date.now() + 1_000).toISOString();
    await send(app, "post").send({ destinationUrl: "https://old.example/", alias: "brief", expiresAt }).expect(201);
    await visit(app, "brief").expect(302);
    await delay(1_050);
    await visit(app, "brief").expect(410);
  });

  test("everything works when Redis is down", async () => {
    const app = start({ REDIS_URL: "redis://127.0.0.1:1" });
    await send(app, "post").send({ destinationUrl: "https://old.example/", alias: "no-redis" }).expect(201);
    await visit(app, "no-redis").expect(302);
    await send(app, "patch", "/no-redis").send({ destinationUrl: "https://new.example/" }).expect(200);
    await visit(app, "no-redis").expect("Location", "https://new.example/");
    await request(app.http).get("/health/ready").expect(200);
  });
});

test("a Redis that accepts commands but never answers costs one timeout", async () => {
  const slow = createCacheRedis(REDIS_URL, 100, pino({ level: "silent" }));
  await new Promise((resolve) => slow.once("ready", resolve));
  await redis.call("CLIENT", "PAUSE", "700", "ALL");
  const lookup = new CachedUrlLookup(newCache(slow), async () => url());
  const startedAt = performance.now();
  expect(await lookup.find(newKey())).toEqual(url());
  expect(performance.now() - startedAt).toBeLessThan(400);
  await redis.ping(); // Wait until the pause is over.
  slow.disconnect();
});

async function expectEventually(check: () => Promise<void>, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await delay(20);
    }
  }
}

const waitForKey = (key: string) =>
  expectEventually(async () => expect(await redis.exists(key)).toBe(1));
