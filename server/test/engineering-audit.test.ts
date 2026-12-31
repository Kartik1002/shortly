import { PLATFORM_DOMAIN_ID, type PrismaClient } from "@shortly/database";
import type { Pool } from "pg";
import request from "supertest";
import { connectTestDatabase, createUser, resetDatabase } from "../../packages/database/test/test-database";
import { createApplication } from "../src/app";
import { loadConfig } from "../src/config/env";
import { JWT_SECRET, tokenFor } from "./helpers";

/** Automated versions of common review questions. */
let db: PrismaClient;
beforeAll(() => (db = connectTestDatabase()));
afterAll(() => db.$disconnect());

test("every foreign key has an index that starts with its columns", async () => {
  // Without one, deleting a parent row scans the whole child table.
  const missing = await db.$queryRaw<Array<{ name: string }>>`
    SELECT c.conname::text AS name FROM pg_constraint c
    WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace AND NOT EXISTS (
      SELECT 1 FROM pg_index i
      WHERE i.indrelid = c.conrelid AND i.indpred IS NULL
        AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] @> c.conkey)`;
  expect(missing).toEqual([]);
});

describe("number of SQL statements per request", () => {
  let queries = 0;
  const countQueries = (pool: Pool) => {
    pool.on("connect", (client) => {
      const original = client.query.bind(client) as (...args: unknown[]) => unknown;
      client.query = ((...args: unknown[]) => {
        queries++;
        return original(...args);
      }) as typeof client.query;
    });
  };
  const config = loadConfig({
    DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET, LOG_LEVEL: "silent", RATE_LIMIT_FREE: "1000",
  });
  const app = createApplication(config, { onPool: countQueries });
  afterAll(() => app.close());

  /** Creates links on one custom domain each, the worst case for N+1 queries. */
  async function seedLinks(count: number): Promise<string> {
    const ownerId = await createUser(db);
    for (let i = 0; i < count; i++) {
      const domain = await db.customDomain.create({
        data: { ownerId, hostname: `d${i}-${ownerId}.example.com`, verifiedAt: new Date() },
      });
      const key = { domainId: domain.id, shortCode: `code${i}` };
      await db.urlMapping.create({ data: { ...key, ownerId, destinationUrl: "https://example.com/" } });
      await db.urlAnalytics.create({ data: { ...key, date: new Date(), clickCount: 1n } });
    }
    return ownerId;
  }
  const count = async (path: string, ownerId: string) => {
    queries = 0;
    await request(app.http).get(path).auth(tokenFor(ownerId), { type: "bearer" }).expect(200);
    return queries;
  };

  test.each([["/api/v1/urls?limit=100", 2], ["/api/v1/analytics", 4]])(
    "%s needs %i, no matter how many links there are",
    async (path, expected) => {
      await resetDatabase(db);
      const [few, many] = [await seedLinks(2), await seedLinks(40)];
      expect(await count(path, few)).toBe(expected);
      expect(await count(path, many)).toBe(expected);
    },
  );

  test("a redirect needs one", async () => {
    const ownerId = await createUser(db);
    await db.urlMapping.create({
      data: { domainId: PLATFORM_DOMAIN_ID, shortCode: "once", ownerId, destinationUrl: "https://example.com/" },
    });
    queries = 0;
    await request(app.http).get("/once").expect(302);
    expect(queries).toBe(1);
  });
});
