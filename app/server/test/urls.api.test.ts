import { randomUUID } from "node:crypto";
import { PLATFORM_DOMAIN_ID, type PrismaClient } from "@shortly/database";
import request from "supertest";
import { connectTestDatabase, createUser, resetDatabase } from "../../../packages/database/test/test-database";
import type { Application } from "../src/app";
import { createTestApplication, tokenFor } from "./helpers";

const DESTINATION = "https://example.com/page?q=1";
let db: PrismaClient;
let app: Application;
let userId: string;
let token: string;

beforeAll(() => {
  db = connectTestDatabase();
  app = createTestApplication();
});
beforeEach(async () => {
  await resetDatabase(db);
  userId = await createUser(db);
  token = tokenFor(userId);
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

type Method = "get" | "post" | "patch" | "delete";
const api = (method: Method, path = "", accessToken = token) =>
  request(app.http)[method](`/api/v1/urls${path}`).auth(accessToken, { type: "bearer" });
const visit = (code: string, host = "sho.rt") => request(app.http).get(`/${code}`).set("Host", host);
const create = async (body: object = {}) => {
  const response = await api("post").send({ destinationUrl: DESTINATION, ...body });
  expect(response.status).toBe(201);
  return response.body;
};
const expireNow = (shortCode: string, status: "ACTIVE" | "EXPIRED" = "ACTIVE") =>
  db.urlMapping.update({
    where: { domainId_shortCode: { domainId: PLATFORM_DOMAIN_ID, shortCode } },
    data: { expiresAt: new Date(Date.now() - 1_000), status },
  });

describe("authentication", () => {
  test.each<[Method, string]>([
    ["post", ""],
    ["get", ""],
    ["get", "/abc"],
    ["patch", "/abc"],
    ["delete", "/abc"],
  ])("%s /api/v1/urls%s needs a token", async (method, path) => {
    const response = await request(app.http)[method](`/api/v1/urls${path}`);
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  test("rejects expired, wrongly signed, unsigned and deleted-user tokens", async () => {
    const unsigned = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(
      JSON.stringify({ sub: userId, iss: "shortly", aud: "shortly-api" }),
    ).toString("base64url")}.`;
    const bad = [
      tokenFor(userId, { expiresIn: -1 }),
      tokenFor(userId, {}, "another-secret-that-is-long-enough!"),
      tokenFor(userId, { audience: "other" }),
      unsigned,
      tokenFor(randomUUID()),
    ];
    for (const each of bad) {
      expect((await api("post", "", each).send({ destinationUrl: DESTINATION })).status).toBe(401);
    }
  });
});

describe("POST /api/v1/urls", () => {
  test("creates a URL with a generated code", async () => {
    const url = await create();
    expect(url).toMatchObject({
      destinationUrl: DESTINATION,
      status: "ACTIVE",
      redirectStatus: 302,
      version: 1,
      expiresAt: null,
    });
    expect(url.code).toMatch(/^[0-9A-Za-z]{7}$/);
    expect(url.shortUrl).toBe(`https://sho.rt/${url.code}`);
    expect(url).not.toHaveProperty("ownerId");
  });

  test("creates a URL with a custom alias, once", async () => {
    await create({ alias: "my-sale" });
    const again = await api("post").send({ destinationUrl: DESTINATION, alias: "my-sale" });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("ALIAS_TAKEN");
  });

  test("20 concurrent requests for one alias create one URL", async () => {
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => api("post").send({ destinationUrl: DESTINATION, alias: "race" })),
    );
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 409)).toHaveLength(19);
  });

  test.each([
    ["javascript scheme", { destinationUrl: "javascript:alert(1)" }],
    ["obfuscated javascript scheme", { destinationUrl: " JaVa\tScRiPt:alert(1)" }],
    ["data scheme", { destinationUrl: "data:text/html,hi" }],
    ["file scheme", { destinationUrl: "file:///etc/passwd" }],
    ["relative URL", { destinationUrl: "/home" }],
    ["credentials in the URL", { destinationUrl: "https://bank.com@evil.com/" }],
    ["overlong URL", { destinationUrl: `https://example.com/${"a".repeat(2048)}` }],
    ["URL that is too long once encoded", { destinationUrl: `https://example.com/${"é".repeat(1000)}` }],
    ["link to Shortly itself", { destinationUrl: "https://SHO.rt/abc" }],
    ["missing destination", { destinationUrl: undefined }],
    ["unsupported redirect status", { redirectStatus: 301 }],
    ["expiry in the past", { expiresAt: "2020-01-01T00:00:00Z" }],
    ["alias with invalid characters", { alias: "a/b" }],
    ["reserved alias", { alias: "API" }],
    ["unknown field", { ownerId: randomUUID() }],
  ])("rejects %s", async (_name, override) => {
    const response = await api("post").send({ destinationUrl: DESTINATION, ...override });
    expect(response.status).toBe(400);
    expect(await db.urlMapping.count()).toBe(0);
  });

  test("rejects malformed JSON", async () => {
    const response = await api("post").type("json").send("{oops");
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("BAD_REQUEST");
  });
});

describe("GET /api/v1/urls", () => {
  test("pages through only the caller's URLs, newest first", async () => {
    const createdAt = new Date("2026-01-01T00:00:00.123Z");
    const otherId = await createUser(db);
    const row = (shortCode: string, ownerId: string) => ({
      domainId: PLATFORM_DOMAIN_ID, shortCode, ownerId, destinationUrl: DESTINATION, createdAt,
    });
    await db.urlMapping.createMany({
      data: [...Array.from({ length: 5 }, (_, i) => row(`mine-${i}`, userId)), row("theirs", otherId)],
    });
    await create({ alias: "newest" });

    const codes: string[] = [];
    let cursor: string | null = "";
    let pages = 0;
    while (cursor !== null) {
      const query: string = cursor ? `?limit=2&cursor=${cursor}` : "?limit=2";
      const { body } = await api("get", query).expect(200);
      codes.push(...body.items.map((item: { code: string }) => item.code));
      cursor = body.nextCursor;
      pages++;
    }
    expect(pages).toBe(3);
    expect(codes[0]).toBe("newest");
    expect([...codes].sort()).toEqual(["mine-0", "mine-1", "mine-2", "mine-3", "mine-4", "newest"]);
  });

  test.each(["?limit=0", "?limit=101", "?limit=x", "?cursor=!!", "?cursor=WzFd"])("rejects %s", async (query) => {
    await api("get", query).expect(400);
  });
});

describe("GET /api/v1/urls/:code", () => {
  test("returns details to the owner only", async () => {
    const { code } = await create();
    expect((await api("get", `/${code}`)).body).toMatchObject({ code, destinationUrl: DESTINATION });
    await api("get", `/${code}`, tokenFor(await createUser(db))).expect(403);
    await api("get", "/unknown").expect(404);
  });
});

describe("PATCH /api/v1/urls/:code", () => {
  test("updates the destination and the redirect", async () => {
    const { code } = await create();
    const { body } = await api("patch", `/${code}`)
      .send({ destinationUrl: "https://example.org/new", redirectStatus: 307 })
      .expect(200);
    expect(body).toMatchObject({ destinationUrl: "https://example.org/new", version: 2 });
    await visit(code).expect(307).expect("Location", "https://example.org/new");
  });

  test("deactivates and reactivates", async () => {
    const { code } = await create();
    await api("patch", `/${code}`).send({ status: "DISABLED" }).expect(200);
    await visit(code).expect(404);
    await api("patch", `/${code}`).send({ status: "ACTIVE" }).expect(200);
    await visit(code).expect(302);
  });

  test("rejects an outdated version", async () => {
    const { code } = await create();
    await api("patch", `/${code}`).send({ redirectStatus: 307, version: 1 }).expect(200);
    const stale = await api("patch", `/${code}`).send({ redirectStatus: 302, version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("VERSION_CONFLICT");
  });

  test("an expired URL needs a new date to come back", async () => {
    const { code } = await create();
    await expireNow(code, "EXPIRED");
    await api("patch", `/${code}`).send({ status: "ACTIVE" }).expect(409);
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const { body } = await api("patch", `/${code}`).send({ expiresAt }).expect(200);
    expect(body).toMatchObject({ status: "ACTIVE", expiresAt });
    await visit(code).expect(302);
  });

  test("checks ownership, existence and input", async () => {
    const { code } = await create();
    const change = { status: "DISABLED" };
    await api("patch", `/${code}`, tokenFor(await createUser(db))).send(change).expect(403);
    await api("patch", "/unknown").send(change).expect(404);
    await api("patch", `/${code}`).send({}).expect(400);
    await api("patch", `/${code}`).send({ version: 1 }).expect(400);
    await api("patch", `/${code}`).send({ destinationUrl: "javascript:alert(1)" }).expect(400);
    await api("patch", `/${code}`).send({ destinationUrl: "https://sho.rt/x" }).expect(400);
    await visit(code).expect(302);
  });
});

describe("DELETE /api/v1/urls/:code", () => {
  test("deletes logically, repeatably, and never frees the alias", async () => {
    const { code } = await create({ alias: "retired" });
    await api("delete", `/${code}`, tokenFor(await createUser(db))).expect(403);
    await api("delete", `/${code}`).expect(204);
    await api("delete", `/${code}`).expect(204);
    await visit(code).expect(410);
    await api("get", `/${code}`).expect(410);
    await api("patch", `/${code}`).send({ status: "ACTIVE" }).expect(410);
    expect((await api("get")).body.items).toEqual([]);
    await api("post").send({ destinationUrl: DESTINATION, alias: "retired" }).expect(409);
    await api("delete", "/unknown").expect(404);
  });
});

describe("GET /:code", () => {
  test("redirects without authentication and is not cached by browsers", async () => {
    const { code } = await create();
    await visit(code).expect(302).expect("Location", DESTINATION).expect("Cache-Control", "no-store");
  });

  test("returns 404 for unknown and impossible codes", async () => {
    await visit("unknown").expect(404).expect("Cache-Control", "no-store");
    await visit("favicon.ico").expect(404);
  });

  test("returns 410 after expiry, before any expiry job has run", async () => {
    const { code } = await create();
    await expireNow(code);
    await visit(code).expect(410).expect("Cache-Control", "no-store");
  });

  test("does not record analytics during the request", async () => {
    const { code } = await create();
    await visit(code).expect(302);
    expect(await db.clickEvent.count()).toBe(0);
    expect(await db.urlAnalytics.count()).toBe(0);
  });
});

describe("custom domains", () => {
  const addDomain = async (ownerId: string, verified = true) => {
    const hostname = `${randomUUID()}.example.com`;
    await db.customDomain.create({ data: { ownerId, hostname, verifiedAt: verified ? new Date() : null } });
    return hostname;
  };

  test("the same alias leads to different places on different domains", async () => {
    const domain = await addDomain(userId);
    await create({ alias: "sale", destinationUrl: "https://platform.example/" });
    const custom = await create({ alias: "sale", destinationUrl: "https://custom.example/", domain });
    expect(custom.shortUrl).toBe(`https://${domain}/sale`);
    await visit("sale").expect("Location", "https://platform.example/");
    await visit("sale", domain).expect("Location", "https://custom.example/");
    await visit("sale", "unknown.example.com").expect(404);
    expect((await api("get", `/sale?domain=${domain}`)).body.destinationUrl).toBe("https://custom.example/");
  });

  test("only a verified domain can be used, and only by its owner", async () => {
    const theirs = await addDomain(await createUser(db));
    const unverified = await addDomain(userId, false);
    await api("post").send({ destinationUrl: DESTINATION, domain: theirs }).expect(403);
    await api("post").send({ destinationUrl: DESTINATION, domain: unverified }).expect(404);
  });
});

test("health endpoints respond", async () => {
  await request(app.http).get("/health/live").expect(200);
  await request(app.http).get("/health/ready").expect(200);
});
