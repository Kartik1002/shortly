import type { PrismaClient } from "../generated/prisma/client";
import type {
  IdempotencyClaim,
  IdempotencyResult,
  IdempotencyStore,
  UrlMappingRepository,
} from "./interfaces";
import { PrismaUrlMappingRepository } from "./prisma-url-mapping-repository";

export class PrismaIdempotencyStore implements IdempotencyStore {
  constructor(private readonly db: PrismaClient) {}

  run<T>(
    { ownerId, key, requestHash, expiresAt }: IdempotencyClaim,
    work: (urls: UrlMappingRepository) => Promise<T>,
  ): Promise<IdempotencyResult<T>> {
    return this.db.$transaction(async (tx) => {
      // If another request holds this key, PostgreSQL waits here until that
      // request commits (then we replay) or rolls back (then we do the work).
      const claimed = await tx.$executeRaw`
        INSERT INTO idempotency_keys AS k (owner_id, key, request_hash, expires_at)
        VALUES (${ownerId}::uuid, ${key}, ${requestHash}, ${expiresAt}::timestamptz)
        ON CONFLICT (owner_id, key) DO UPDATE
          SET request_hash = EXCLUDED.request_hash, expires_at = EXCLUDED.expires_at,
              response_status = NULL, response_body = NULL, created_at = now()
          WHERE k.expires_at <= now()`;
      const where = { ownerId_key: { ownerId, key } };

      if (claimed === 0) {
        const saved = await tx.idempotencyKey.findUniqueOrThrow({ where });
        return Buffer.compare(saved.requestHash, requestHash) === 0
          ? { outcome: "replayed" as const, body: saved.responseBody as T }
          : { outcome: "mismatch" as const };
      }
      const body = await work(new PrismaUrlMappingRepository(tx));
      await tx.idempotencyKey.update({
        where,
        data: { responseStatus: 201, responseBody: JSON.parse(JSON.stringify(body)) },
      });
      return { outcome: "created" as const, body };
    });
  }

  async deleteExpired(now: Date): Promise<number> {
    return (await this.db.idempotencyKey.deleteMany({ where: { expiresAt: { lt: now } } })).count;
  }
}
