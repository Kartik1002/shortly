import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  type ClickEventRepository,
  PLATFORM_DOMAIN_ID,
  PrismaClickEventRepository,
  type PrismaClient,
} from "@shortly/database";
import { Redis } from "ioredis";
import { pino } from "pino";
import request from "supertest";
import { connectTestDatabase, createUser, resetDatabase } from "../../packages/database/test/test-database";
import {
  CLICK_GROUP,
  CLICK_STREAM,
  type ClickEvent,
  ClickWorker,
  type ClickWorkerOptions,
  createClickEvent,
  DEAD_LETTER_STREAM,
  deviceType,
  replayDeadLetters,
} from "../src/modules/clicks";
import { createTestApplication, tokenFor } from "./helpers";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "";
const TODAY = new Date().toISOString().slice(0, 10);
let db: PrismaClient;
let redis: Redis;
let events: PrismaClickEventRepository;
let ownerId: string;

beforeAll(() => {
  db = connectTestDatabase();
  redis = new Redis(REDIS_URL);
  events = new PrismaClickEventRepository(db);
});
beforeEach(async () => {
  await Promise.all([resetDatabase(db), redis.flushall()]);
  ownerId = await createUser(db);
  await addLink("abc");
});
afterAll(async () => {
  await redis.quit();
  await db.$disconnect();
});

const addLink = (shortCode: string, owner = ownerId) =>
  db.urlMapping.create({
    data: { domainId: PLATFORM_DOMAIN_ID, shortCode, destinationUrl: "https://example.com/", ownerId: owner },
  });
const click = (changes: Partial<ClickEvent> = {}): ClickEvent => ({
  ...createClickEvent({ domainId: PLATFORM_DOMAIN_ID, shortCode: "abc" }, { userAgent: undefined, referrer: undefined }),
  ...changes,
});
const publish = (event: object | string) =>
  redis.xadd(CLICK_STREAM, "*", "event", typeof event === "string" ? event : JSON.stringify(event));
async function newWorker(options: Partial<ClickWorkerOptions> = {}): Promise<ClickWorker> {
  const worker = new ClickWorker({
    redis, events, isDatabaseUp: async () => true, logger: pino({ level: "silent" }),
    consumer: randomUUID(), retryDelayMs: 20, maxAttempts: 3, blockMs: 10, ...options,
  });
  await worker.createGroup();
  return worker;
}
const total = async (shortCode = "abc") =>
  Number((await db.urlAnalytics.aggregate({ where: { shortCode }, _sum: { clickCount: true } }))._sum.clickCount ?? 0);
const pendingCount = async () => Number((await redis.xpending(CLICK_STREAM, CLICK_GROUP))[0]);

describe("publishing", () => {
  test("a redirect publishes one event without personal data and writes nothing to PostgreSQL", async () => {
    const app = createTestApplication({ REDIS_URL });
    await delay(200);
    await request(app.http)
      .get("/abc")
      .set({
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148",
        Referer: "https://www.news.example/story?user=secret",
        "X-Forwarded-For": "203.0.113.9",
      })
      .expect(302);
    await request(app.http).head("/abc").expect(302); // A link check, not a visit.
    await request(app.http).get("/unknown").expect(404);
    await delay(50);

    const entries = await redis.xrange(CLICK_STREAM, "-", "+");
    expect(entries).toHaveLength(1);
    expect(JSON.parse(entries[0]![1][1]!)).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7/),
      domainId: PLATFORM_DOMAIN_ID,
      shortCode: "abc",
      occurredAt: expect.any(String),
      referrer: "news.example",
      deviceType: "mobile",
    });
    expect(await db.clickEvent.count()).toBe(0);
    await app.close();
  });

  test("redirects do not wait for a Redis that is unreachable", async () => {
    const app = createTestApplication({ REDIS_URL: "redis://127.0.0.1:1" });
    const started = performance.now();
    await request(app.http).get("/abc").expect(302);
    expect(performance.now() - started).toBeLessThan(1_000);
    await app.close();
  });

  test.each([
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0", "desktop"],
    ["Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari", "mobile"],
    ["Mozilla/5.0 (Linux; Android 15; SM-X910) Chrome/140.0 Safari", "tablet"],
    ["Mozilla/5.0 (compatible; Googlebot/2.1)", "bot"],
    ["", "unknown"],
  ])("recognises %p as %s", (userAgent, expected) => expect(deviceType(userAgent)).toBe(expected));
});

describe("worker", () => {
  test("stores events, adds up daily totals and empties the stream", async () => {
    await addLink("xyz");
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    for (const event of [
      click(), click({ deviceType: "mobile" }), click({ occurredAt: yesterday, referrer: "news.example" }),
      click({ shortCode: "xyz" }),
    ]) await publish(event);
    await (await newWorker()).runOnce();

    expect(await db.clickEvent.count()).toBe(4);
    expect(await total("abc")).toBe(3);
    expect(await total("xyz")).toBe(1);
    expect(await db.urlAnalytics.count({ where: { shortCode: "abc" } })).toBe(2);
    expect(await redis.xlen(CLICK_STREAM)).toBe(0);
    expect(await pendingCount()).toBe(0);
  });

  test("the same event is counted once: in one batch, in later batches and in parallel", async () => {
    const event = click();
    await publish(event);
    await publish(event);
    await (await newWorker()).runOnce();
    await publish(event);
    await (await newWorker()).runOnce();
    const record = { ...event, occurredAt: new Date(event.occurredAt) };
    await Promise.all(Array.from({ length: 10 }, () => events.record([record])));
    expect(await db.clickEvent.count()).toBe(1);
    expect(await total()).toBe(1);
  });

  test("a crash after the commit but before the acknowledgement does not count twice", async () => {
    await publish(click());
    const crashing = await newWorker({
      events: {
        async record(batch) {
          await events.record(batch);
          throw new Error("Crashed before acknowledging");
        },
      },
    });
    await crashing.runOnce();
    expect(await total()).toBe(1);
    expect(await pendingCount()).toBe(1);

    await delay(80);
    await (await newWorker()).runOnce(); // Another worker takes over.
    expect(await total()).toBe(1);
    expect(await pendingCount()).toBe(0);
  });

  test("a temporary failure is retried until it succeeds", async () => {
    let failures = 2; // The batch attempt and the single attempt.
    const flaky: ClickEventRepository = {
      record: async (batch) => {
        if (failures-- > 0) throw new Error("Temporary");
        return events.record(batch);
      },
    };
    const worker = await newWorker({ events: flaky });
    await publish(click());
    await worker.runOnce();
    expect(await total()).toBe(0);
    await delay(40);
    await worker.runOnce();
    expect(await total()).toBe(1);
    expect(await redis.xlen(DEAD_LETTER_STREAM)).toBe(0);
  });

  test("a poison event is retried, then parked, and does not block the others", async () => {
    // Its link does not exist, so the foreign key rejects it.
    const poison = click({ shortCode: "ghost" });
    await publish(click());
    await publish(poison);
    await publish(click());
    const worker = await newWorker();
    await worker.runOnce();
    expect(await total()).toBe(2);
    expect(await redis.xlen(DEAD_LETTER_STREAM)).toBe(0);

    for (let i = 0; i < 2; i++) {
      await delay(100);
      await worker.runOnce();
    }
    const [dead] = await redis.xrange(DEAD_LETTER_STREAM, "-", "+");
    expect(JSON.parse(dead![1][1]!)).toEqual(poison);
    expect(dead![1]).toEqual(expect.arrayContaining(["attempts", "3"]));
    expect(await pendingCount()).toBe(0);

    // After the cause is fixed, the event can be processed normally.
    await addLink("ghost");
    expect(await replayDeadLetters(redis)).toBe(1);
    await worker.runOnce();
    expect(await total("ghost")).toBe(1);
    expect(await redis.xlen(DEAD_LETTER_STREAM)).toBe(0);
  });

  test.each(["not json", '{"id":"1"}'])("unreadable message %p goes straight to the dead letters", async (bad) => {
    await publish(bad);
    await (await newWorker()).runOnce();
    expect(await redis.xlen(DEAD_LETTER_STREAM)).toBe(1);
    expect(await pendingCount()).toBe(0);
  });

  test("a database outage never creates dead letters", async () => {
    let up = false;
    const worker = await newWorker({
      maxAttempts: 1,
      isDatabaseUp: async () => up,
      events: {
        record: (batch) => (up ? events.record(batch) : Promise.reject(new Error("Connection refused"))),
      },
    });
    await publish(click());
    expect(await worker.runOnce()).toBe(false);
    expect(await redis.xlen(DEAD_LETTER_STREAM)).toBe(0);
    up = true;
    await delay(40);
    await worker.runOnce();
    expect(await total()).toBe(1);
  });

  test("an outage that starts between the batch and the single attempts is not a failed attempt", async () => {
    const checks = [true, false]; // Up when the batch fails, down one event later.
    const worker = await newWorker({
      maxAttempts: 1,
      isDatabaseUp: async () => checks.shift() ?? false,
      events: { record: () => Promise.reject(new Error("Connection refused")) },
    });
    await publish(click());
    expect(await worker.runOnce()).toBe(false);
    expect(await redis.xlen(DEAD_LETTER_STREAM)).toBe(0);
    expect(await pendingCount()).toBe(1);
  });

  test("run() handles traffic from two workers and stops cleanly", async () => {
    const connections = [new Redis(REDIS_URL), new Redis(REDIS_URL)];
    const workers = await Promise.all(connections.map((connection) => newWorker({ redis: connection, batchSize: 7 })));
    const running = workers.map((worker) => worker.run());
    await Promise.all(Array.from({ length: 200 }, () => publish(click())));
    for (let i = 0; i < 100 && (await total()) < 200; i++) await delay(50);
    workers.forEach((worker) => worker.stop());
    await Promise.all(running);
    expect(await total()).toBe(200);
    expect(await redis.xlen(CLICK_STREAM)).toBe(0);
    connections.forEach((connection) => connection.disconnect());
  });
});

describe("analytics API", () => {
  const app = createTestApplication();
  afterAll(() => app.close());
  const get = (path: string, user = ownerId) =>
    request(app.http).get(`/api/v1${path}`).auth(tokenFor(user), { type: "bearer" });
  const record = (list: ClickEvent[]) =>
    events.record(list.map((event) => ({ ...event, occurredAt: new Date(event.occurredAt) })));

  test("returns daily clicks including empty days, devices and referrers", async () => {
    await record([
      click({ occurredAt: "2026-03-01T00:00:00.000Z", deviceType: "mobile", referrer: "news.example" }),
      click({ occurredAt: "2026-03-01T23:59:59.999Z", deviceType: "mobile" }),
      click({ occurredAt: "2026-03-03T12:00:00.000Z", deviceType: "desktop" }),
      click({ occurredAt: "2026-03-04T00:00:00.000Z" }), // Outside the range.
    ]);
    const { body } = await get("/urls/abc/analytics?from=2026-03-01&to=2026-03-03").expect(200);
    expect(body).toEqual({
      code: "abc", from: "2026-03-01", to: "2026-03-03", interval: "day", totalClicks: 3,
      series: [
        { start: "2026-03-01", clicks: 2 },
        { start: "2026-03-02", clicks: 0 },
        { start: "2026-03-03", clicks: 1 },
      ],
      devices: [{ value: "mobile", clicks: 2 }, { value: "desktop", clicks: 1 }],
      referrers: [{ value: "direct", clicks: 2 }, { value: "news.example", clicks: 1 }],
    });
    const monthly = await get("/urls/abc/analytics?from=2026-02-10&to=2026-03-31&interval=month").expect(200);
    expect(monthly.body.series).toEqual([{ start: "2026-02-01", clicks: 0 }, { start: "2026-03-01", clicks: 4 }]);
  });

  test("the overview covers only the caller's links", async () => {
    const other = await createUser(db);
    await addLink("xyz");
    await addLink("foreign", other);
    await record([click(), click(), click({ shortCode: "xyz" }), click({ shortCode: "foreign" })]);
    const { body } = await get("/analytics").expect(200);
    expect(body.totalClicks).toBe(3);
    expect(body.series).toHaveLength(30);
    expect(body.series.at(-1)).toEqual({ start: TODAY, clicks: 3 });
    expect(body.topUrls.map(({ code, clicks }: { code: string; clicks: number }) => [code, clicks])).toEqual([
      ["abc", 2], ["xyz", 1],
    ]);
    expect(body.topUrls[0].shortUrl).toBe("https://sho.rt/abc");
  });

  test("checks ownership, login and input", async () => {
    await get("/urls/abc/analytics", await createUser(db)).expect(403);
    await get("/urls/nothing/analytics").expect(404);
    await request(app.http).get("/api/v1/analytics").expect(401);
    for (const query of ["from=2026-02-30", "from=2026-03-02&to=2026-03-01", "from=2020-01-01&to=2026-01-01", "interval=hour"]) {
      await get(`/analytics?${query}`).expect(400);
    }
  });
});
