import { Prisma, type PrismaClient, UrlStatus } from "../generated/prisma/client";
import type {
  NewUrlMapping,
  RedirectTarget,
  UrlCursor,
  UrlKey,
  UrlMapping,
  UrlMappingChanges,
  UrlMappingRepository,
  UrlPage,
} from "./interfaces";

export class PrismaUrlMappingRepository implements UrlMappingRepository {
  constructor(private readonly db: PrismaClient | Prisma.TransactionClient) {}

  async insertIfAbsent(mapping: NewUrlMapping): Promise<UrlMapping | null> {
    // skipDuplicates becomes ON CONFLICT DO NOTHING. Unlike catching a unique
    // violation, it leaves a surrounding transaction usable after a collision.
    const [created] = await this.db.urlMapping.createManyAndReturn({
      data: [mapping],
      skipDuplicates: true,
    });
    return created ?? null;
  }

  findByKey({ domainId, shortCode }: UrlKey): Promise<UrlMapping | null> {
    return this.db.urlMapping.findUnique({
      where: { domainId_shortCode: { domainId, shortCode } },
    });
  }

  findRedirectTarget({ domainId, shortCode }: UrlKey): Promise<RedirectTarget | null> {
    return this.db.urlMapping.findUnique({
      where: { domainId_shortCode: { domainId, shortCode } },
      select: {
        destinationUrl: true,
        redirectStatus: true,
        status: true,
        expiresAt: true,
        version: true,
      },
    });
  }

  async listByOwner(ownerId: string, limit: number, cursor?: UrlCursor): Promise<UrlPage> {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be positive");

    // Raw SQL because Prisma has no row comparison. domain_id and short_code
    // break ties between URLs created in the same millisecond.
    const afterCursor = cursor
      ? Prisma.sql`AND (created_at, domain_id, short_code)
          < (${cursor.createdAt}::timestamptz, ${cursor.domainId}::uuid, ${cursor.shortCode})`
      : Prisma.empty;

    const rows = await this.db.$queryRaw<UrlMapping[]>`
      SELECT domain_id AS "domainId", short_code AS "shortCode",
             destination_url AS "destinationUrl", owner_id AS "ownerId", status,
             redirect_status AS "redirectStatus", version, expires_at AS "expiresAt",
             created_at AS "createdAt", updated_at AS "updatedAt"
      FROM url_mappings
      WHERE owner_id = ${ownerId}::uuid AND status <> 'DELETED' ${afterCursor}
      ORDER BY created_at DESC, domain_id DESC, short_code DESC
      LIMIT ${limit + 1}`;

    // The extra row only tells us whether another page exists.
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > limit && last
          ? { createdAt: last.createdAt, domainId: last.domainId, shortCode: last.shortCode }
          : null,
    };
  }

  async update(
    { domainId, shortCode }: UrlKey,
    ownerId: string,
    expectedVersion: number,
    changes: UrlMappingChanges,
  ): Promise<UrlMapping | null> {
    const [updated] = await this.db.urlMapping.updateManyAndReturn({
      where: {
        domainId,
        shortCode,
        ownerId,
        version: expectedVersion,
        status: { not: UrlStatus.DELETED },
      },
      data: { ...changes, version: { increment: 1 } },
    });
    return updated ?? null;
  }

  markExpired(now: Date, limit: number): Promise<UrlKey[]> {
    // 'ACTIVE' is a literal so the planner can match the partial index.
    // SKIP LOCKED lets several workers run this without waiting for each other.
    return this.db.$queryRaw<UrlKey[]>`
      WITH overdue AS (
        SELECT domain_id, short_code
        FROM url_mappings
        WHERE status = 'ACTIVE' AND expires_at <= ${now}::timestamptz
        ORDER BY expires_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE url_mappings AS u
      SET status = 'EXPIRED', version = u.version + 1, updated_at = now()
      FROM overdue
      WHERE u.domain_id = overdue.domain_id AND u.short_code = overdue.short_code
      RETURNING u.domain_id AS "domainId", u.short_code AS "shortCode"`;
  }
}
