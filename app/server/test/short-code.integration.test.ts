import { randomBytes } from "node:crypto";
import {
  PLATFORM_DOMAIN_ID,
  type PrismaClient,
  PrismaIdRangeStore,
  PrismaUrlMappingRepository,
} from "@shortly/database";
import { connectTestDatabase, createUser, resetDatabase } from "../../../packages/database/test/test-database";
import {
  insertWithUniqueCode,
  LeasedRangeIdGenerator,
  SecureRandomBase62Generator,
  type ShortCodeGenerator,
} from "../src/modules/short-code";

let db: PrismaClient;
let ownerId: string;

beforeAll(() => {
  db = connectTestDatabase();
});
beforeEach(async () => {
  await resetDatabase(db);
  ownerId = await createUser(db);
});
afterAll(() => db.$disconnect());

function createUrl(generator: ShortCodeGenerator, destinationUrl: string) {
  const urls = new PrismaUrlMappingRepository(db);
  return insertWithUniqueCode(generator, (shortCode) =>
    urls.insertIfAbsent({ domainId: PLATFORM_DOMAIN_ID, shortCode, ownerId, destinationUrl }),
  );
}

test("50 concurrent creations that all try the same code first end up with 50 codes", async () => {
  const random = new SecureRandomBase62Generator();
  const collidesFirst = (): ShortCodeGenerator => {
    let calls = 0;
    return { generate: async () => (calls++ === 0 ? "SAMECODE" : random.generate()) };
  };

  const created = await Promise.all(
    Array.from({ length: 50 }, (_, i) => createUrl(collidesFirst(), `https://example.com/${i}`)),
  );

  expect(new Set(created.map((url) => url.shortCode)).size).toBe(50);
  expect(created.filter((url) => url.shortCode === "SAMECODE")).toHaveLength(1);
  // Each request got its own row back, not another request's.
  created.forEach((url, i) => expect(url.destinationUrl).toBe(`https://example.com/${i}`));
  expect(await db.urlMapping.count()).toBe(50);
});

test("two servers leasing from the database never produce the same code", async () => {
  const key = randomBytes(32);
  const servers = [1, 2].map(
    () => new LeasedRangeIdGenerator({ store: new PrismaIdRangeStore(db, "short-codes"), key, blockSize: 10 }),
  );
  const codes = await Promise.all(servers.flatMap((s) => Array.from({ length: 95 }, () => s.generate())));
  expect(new Set(codes).size).toBe(190);
  // 10 blocks of 10 per server: the unused IDs are simply skipped.
  expect((await db.idRangeCounter.findUniqueOrThrow({ where: { name: "short-codes" } })).nextId).toBe(200n);
});
