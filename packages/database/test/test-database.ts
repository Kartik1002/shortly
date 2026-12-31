import { randomUUID } from "node:crypto";
import { createDatabase, PLATFORM_DOMAIN_ID, type PrismaClient } from "../src";

export function connectTestDatabase(): PrismaClient {
  return createDatabase({ connectionString: process.env.TEST_DATABASE_URL ?? "", poolMax: 20 });
}

/** Removes everything except the platform domain created by the migration. */
export async function resetDatabase(db: PrismaClient): Promise<void> {
  await db.$transaction([
    db.clickEvent.deleteMany(),
    db.urlMapping.deleteMany(),
    db.customDomain.deleteMany({ where: { id: { not: PLATFORM_DOMAIN_ID } } }),
    db.user.deleteMany(),
    db.idRangeCounter.deleteMany(),
  ]);
}

export async function createUser(db: PrismaClient): Promise<string> {
  const { id } = await db.user.create({
    data: { email: `${randomUUID()}@example.com`, passwordHash: "!" },
  });
  return id;
}
