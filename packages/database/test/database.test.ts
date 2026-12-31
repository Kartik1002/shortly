import { randomUUID } from "node:crypto";
import { seed } from "../prisma/seed";
import { PLATFORM_DOMAIN_ID, type PrismaClient, PrismaUrlMappingRepository } from "../src";
import { runPrisma } from "./temporary-postgres";
import { connectTestDatabase, createUser, resetDatabase } from "./test-database";

let db: PrismaClient;
let urls: PrismaUrlMappingRepository;
let ownerId: string;

const mapping = (shortCode: string, domainId = PLATFORM_DOMAIN_ID) => ({
  domainId,
  shortCode,
  ownerId,
  destinationUrl: "https://example.com/",
});

beforeAll(() => {
  db = connectTestDatabase();
  urls = new PrismaUrlMappingRepository(db);
});
beforeEach(async () => {
  await resetDatabase(db);
  ownerId = await createUser(db);
});
afterAll(() => db.$disconnect());

test("the migrated database matches the Prisma schema", () => {
  const url = process.env.TEST_DATABASE_URL ?? "";
  const diff = runPrisma(
    ["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"],
    url,
  );
  expect(diff).toContain("empty migration");
});

test("the seed can run twice", async () => {
  await seed(db);
  await seed(db);
  expect(await db.urlMapping.count()).toBe(3);
  expect(await db.urlAnalytics.count()).toBe(7);
});

describe("constraints", () => {
  test("a code is unique within a domain but reusable on another", async () => {
    const domain = await db.customDomain.create({
      data: { ownerId, hostname: `${randomUUID()}.example.com` },
    });
    expect(await urls.insertIfAbsent(mapping("same"))).toMatchObject({ version: 1, status: "ACTIVE" });
    expect(await urls.insertIfAbsent(mapping("same"))).toBeNull();
    expect(await urls.insertIfAbsent(mapping("same", domain.id))).not.toBeNull();
    // Codes are case-sensitive.
    expect(await urls.insertIfAbsent(mapping("SAME"))).not.toBeNull();
  });

  test("a collision leaves the surrounding transaction usable", async () => {
    await urls.insertIfAbsent(mapping("taken"));
    await db.$transaction(async (tx) => {
      const inTransaction = new PrismaUrlMappingRepository(tx);
      expect(await inTransaction.insertIfAbsent(mapping("taken"))).toBeNull();
      expect(await inTransaction.insertIfAbsent(mapping("free"))).not.toBeNull();
    });
    expect(await urls.findByKey({ domainId: PLATFORM_DOMAIN_ID, shortCode: "free" })).not.toBeNull();
  });

  test.each([
    ["invalid characters", { shortCode: "a/b" }, "short_code_format"],
    ["unsupported redirect status", { redirectStatus: 200 }, "redirect_status_valid"],
    ["overlong destination", { destinationUrl: "x".repeat(2049) }, "destination_url_length"],
  ])("rejects %s", async (_name, override, constraint) => {
    await expect(urls.insertIfAbsent({ ...mapping("valid"), ...override })).rejects.toThrow(constraint);
  });

  test("an owner with URLs cannot be deleted", async () => {
    await urls.insertIfAbsent(mapping("keep"));
    await expect(db.user.delete({ where: { id: ownerId } })).rejects.toThrow();
  });

  test("deleting a URL removes its totals but keeps raw clicks", async () => {
    const key = { domainId: PLATFORM_DOMAIN_ID, shortCode: "gone" };
    await urls.insertIfAbsent(mapping("gone"));
    await db.urlAnalytics.create({ data: { ...key, date: new Date("2026-01-01") } });
    await db.clickEvent.create({ data: { ...key, id: randomUUID(), occurredAt: new Date() } });
    await db.urlMapping.delete({ where: { domainId_shortCode: key } });
    expect(await db.urlAnalytics.count()).toBe(0);
    expect(await db.clickEvent.count()).toBe(1);
  });
});

describe("url mapping repository", () => {
  test("pagination neither skips nor repeats URLs with equal timestamps", async () => {
    const createdAt = new Date("2026-01-01T00:00:00.123Z");
    await db.urlMapping.createMany({
      data: Array.from({ length: 25 }, (_, i) => ({ ...mapping(`page-${i}`), createdAt })),
    });
    await db.urlMapping.create({ data: { ...mapping("deleted"), status: "DELETED" } });

    const seen: string[] = [];
    let page = await urls.listByOwner(ownerId, 10);
    seen.push(...page.items.map((url) => url.shortCode));
    while (page.nextCursor) {
      page = await urls.listByOwner(ownerId, 10, page.nextCursor);
      seen.push(...page.items.map((url) => url.shortCode));
    }
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    expect(seen).not.toContain("deleted");
  });

  test("only one of two concurrent edits to the same version succeeds", async () => {
    const key = { domainId: PLATFORM_DOMAIN_ID, shortCode: "edit" };
    await urls.insertIfAbsent(mapping("edit"));
    const results = await Promise.all([
      urls.update(key, ownerId, 1, { destinationUrl: "https://a.example/" }),
      urls.update(key, ownerId, 1, { destinationUrl: "https://b.example/" }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await urls.findByKey(key))?.version).toBe(2);
    expect(await urls.update(key, randomUUID(), 2, { status: "DISABLED" })).toBeNull();
  });

  test("marks only overdue active URLs as expired, once", async () => {
    const now = new Date();
    const past = new Date(now.getTime() - 1_000);
    await urls.insertIfAbsent({ ...mapping("overdue"), expiresAt: past });
    await urls.insertIfAbsent({ ...mapping("later"), expiresAt: new Date(now.getTime() + 60_000) });
    await urls.insertIfAbsent(mapping("never"));
    await db.urlMapping.create({ data: { ...mapping("off"), expiresAt: past, status: "DISABLED" } });

    expect(await urls.markExpired(now, 100)).toEqual([
      { domainId: PLATFORM_DOMAIN_ID, shortCode: "overdue" },
    ]);
    expect(await urls.markExpired(now, 100)).toEqual([]);
  });
});
