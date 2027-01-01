import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PLATFORM_DOMAIN_ID, type PrismaClient } from "@shortly/database";
import { Redis } from "ioredis";
import request from "supertest";
import { connectTestDatabase, createUser, resetDatabase } from "../../packages/database/test/test-database";
import { type Application, createApplication } from "../src/app";
import { loadConfig } from "../src/config/env";
import { vercelDefaults } from "../src/config/vercel";
import { BackgroundClicks, CLICK_STREAM, createClickEvent } from "../src/modules/clicks";
import { createUrlSchema } from "../src/modules/urls/url.schemas";
import { JWT_SECRET } from "./helpers";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "";
const CRON_SECRET = "cron-secret-for-tests";
let db: PrismaClient;
let redis: Redis;
let app: Application;
let tasks: Promise<unknown>[];
let ownerId: string;

beforeAll(() => {
  db = connectTestDatabase();
  redis = new Redis(REDIS_URL);
});
beforeEach(async () => {
  await Promise.all([resetDatabase(db), redis.flushall()]);
  ownerId = await createUser(db);
  await db.urlMapping.create({
    data: { domainId: PLATFORM_DOMAIN_ID, shortCode: "abc", destinationUrl: "https://example.com/", ownerId },
  });
  start(REDIS_URL);
});
afterEach(() => app.close());
afterAll(async () => {
  await redis.quit();
  await db.$disconnect();
});

function start(redisUrl: string): void {
  tasks = [];
  app = createApplication(
    loadConfig({
      LOG_LEVEL: "silent", DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET, CRON_SECRET,
      REDIS_URL: redisUrl, PLATFORM_HOSTNAMES: "127.0.0.1",
    }),
    { runInBackground: (task) => void tasks.push(task) },
  );
}
const clicks = async () =>
  Number((await db.urlAnalytics.aggregate({ _sum: { clickCount: true } }))._sum.clickCount ?? 0);

describe("clicks without a worker", () => {
  test("the very first request after a start already counts", async () => {
    await request(app.http).get("/abc").expect(302);
    await Promise.all(tasks);
    expect(await clicks()).toBe(1);
    expect(await redis.xlen(CLICK_STREAM)).toBe(0);
  });

  test("many parallel redirects are all counted, once each", async () => {
    await Promise.all(Array.from({ length: 50 }, () => request(app.http).get("/abc").expect(302)));
    await Promise.all(tasks);
    expect(await clicks()).toBe(50);
    expect(await redis.xlen(CLICK_STREAM)).toBe(0);
  });

  test("a click that arrives during a run is stored by the next run", async () => {
    let release = () => {};
    const worker = { drain: jest.fn(() => new Promise<void>((resolve) => (release = resolve))) };
    const background = new BackgroundClicks(redis, worker, () => undefined, () => undefined);
    const first = background.drain();
    const second = background.drain();
    expect(background.drain()).toBe(second);
    expect(worker.drain).toHaveBeenCalledTimes(1);
    release();
    await first;
    await delay(10);
    expect(worker.drain).toHaveBeenCalledTimes(2);
    release();
    await second;
  });

  test("redirects work and background work ends when Redis is unreachable", async () => {
    await app.close();
    start("redis://127.0.0.1:1");
    await request(app.http).get("/abc").expect(302);
    await Promise.all(tasks);
    expect(await clicks()).toBe(0);
  }, 20_000);
});

describe("daily maintenance", () => {
  test.each([undefined, "Bearer wrong", `Bearer ${CRON_SECRET}x`])("rejects %s", async (authorization) => {
    const call = request(app.http).get("/api/cron/maintenance");
    await (authorization ? call.set("Authorization", authorization) : call).expect(401);
  });

  test("stores waiting clicks and marks expired links", async () => {
    await db.urlMapping.create({
      data: {
        domainId: PLATFORM_DOMAIN_ID, shortCode: "old", destinationUrl: "https://example.com/", ownerId,
        createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const event = createClickEvent({ domainId: PLATFORM_DOMAIN_ID, shortCode: "abc" }, { userAgent: undefined, referrer: undefined });
    await redis.xadd(CLICK_STREAM, "*", "event", JSON.stringify(event));
    const { body } = await request(app.http)
      .get("/api/cron/maintenance").set("Authorization", `Bearer ${CRON_SECRET}`).expect(200);
    expect(body.expiredUrls).toBe(1);
    expect(await clicks()).toBe(1);
  });
});

describe("settings", () => {
  const env = {
    VERCEL_URL: "shortly-x1.vercel.app",
    VERCEL_BRANCH_URL: "shortly-git-main.vercel.app",
    VERCEL_PROJECT_PRODUCTION_URL: "sho.example",
  };
  test("production links use the production domain", () => {
    expect(vercelDefaults({ ...env, VERCEL_ENV: "production" })).toMatchObject({
      PUBLIC_BASE_URL: "https://sho.example",
      PLATFORM_HOSTNAMES: "sho.example,shortly-git-main.vercel.app,shortly-x1.vercel.app",
    });
  });
  test("previews link to themselves", () => {
    expect(vercelDefaults({ ...env, VERCEL_ENV: "preview" }).PUBLIC_BASE_URL).toBe("https://shortly-x1.vercel.app");
  });
});

describe("one domain for the website and short links", () => {
  const root = path.join(__dirname, "../..");
  const { rewrites } = JSON.parse(readFileSync(path.join(root, "vercel.json"), "utf8")) as {
    rewrites: Array<{ source: string; destination: { service: string } }>;
  };
  const serviceFor = (url: string) =>
    rewrites.find(({ source }) => new RegExp(`^${source}$`).test(url))?.destination.service;
  const pages = readdirSync(path.join(root, "client/app"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(root, "client/app", entry.name, "page.tsx")))
    .map((entry) => entry.name);

  test.each(pages)("/%s opens the website and cannot be taken by a link", (page) => {
    expect(serviceFor(`/${page}`)).toBe("client");
    expect(createUrlSchema.safeParse({ destinationUrl: "https://example.com", alias: page }).success).toBe(false);
  });
  test.each([
    ["/", "client"], ["/links/aB3dE6g", "client"], ["/_next/static/chunks/a.js", "client"], ["/icon.svg", "client"],
    ["/api/v1/urls", "server"], ["/api/cron/maintenance", "server"],
    ["/aB3dE6g", "server"], ["/my-link_1", "server"], ["/ready", "server"],
  ])("%s goes to the %s", (url, service) => expect(serviceFor(url)).toBe(service));
});
