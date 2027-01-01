import {
  type PrismaClient,
  PrismaIdempotencyStore,
  PrismaSessionRepository,
  PrismaUrlMappingRepository,
} from "@shortly/database";

const EXPIRY_BATCH = 1_000;

/** Removes old rows and marks expired links. Safe to run at any time. */
export async function cleanUp(db: PrismaClient, now = new Date()) {
  const sessions = await new PrismaSessionRepository(db).deleteExpired(now);
  const idempotencyKeys = await new PrismaIdempotencyStore(db).deleteExpired(now);
  const urls = new PrismaUrlMappingRepository(db);
  let expiredUrls = 0;
  // Redirects check the date themselves. This only updates the stored status.
  for (let batch = EXPIRY_BATCH; batch === EXPIRY_BATCH; expiredUrls += batch) {
    batch = (await urls.markExpired(now, EXPIRY_BATCH)).length;
  }
  return { sessions, idempotencyKeys, expiredUrls };
}
