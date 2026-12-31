import { Prisma, type PrismaClient } from "../generated/prisma/client";
import type { AnalyticsInterval, AnalyticsRepository, AnalyticsScope, DateRange } from "./interfaces";

/** Reads the daily totals only, never the raw events. */
export class PrismaAnalyticsRepository implements AnalyticsRepository {
  constructor(private readonly db: PrismaClient) {}

  clicksByInterval(scope: AnalyticsScope, { from, to }: DateRange, interval: AnalyticsInterval) {
    return this.db.$queryRaw<Array<{ start: string; clicks: number }>>`
      WITH clicks AS (
        SELECT date_trunc(${interval}, a.date::timestamp) AS start, sum(a.click_count) AS clicks
        FROM url_mappings m JOIN url_analytics a USING (domain_id, short_code)
        WHERE ${inScope(scope)} AND a.date BETWEEN ${from}::date AND ${to}::date
        GROUP BY 1
      )
      SELECT to_char(s.start, 'YYYY-MM-DD') AS start, coalesce(c.clicks, 0)::float8 AS clicks
      FROM generate_series(date_trunc(${interval}, ${from}::date::timestamp), ${to}::date::timestamp,
                           ('1 ' || ${interval})::interval) AS s(start)
      LEFT JOIN clicks c ON c.start = s.start
      ORDER BY s.start`;
  }

  clicksByDimension(
    scope: AnalyticsScope,
    { from, to }: DateRange,
    dimension: "device" | "referrer",
    limit: number,
  ) {
    return this.db.$queryRaw<Array<{ value: string; clicks: number }>>`
      SELECT b.value, sum(b.click_count)::float8 AS clicks
      FROM url_mappings m JOIN click_breakdowns b USING (domain_id, short_code)
      WHERE ${inScope(scope)} AND b.dimension = ${dimension}
        AND b.date BETWEEN ${from}::date AND ${to}::date
      GROUP BY b.value ORDER BY clicks DESC, b.value LIMIT ${limit}`;
  }

  topUrls(ownerId: string, { from, to }: DateRange, limit: number) {
    return this.db.$queryRaw<
      Array<{ code: string; hostname: string | null; destinationUrl: string; clicks: number }>
    >`
      SELECT m.short_code AS code,
             CASE WHEN d.owner_id IS NULL THEN NULL ELSE d.hostname END AS hostname,
             m.destination_url AS "destinationUrl", sum(a.click_count)::float8 AS clicks
      FROM url_mappings m
      JOIN url_analytics a USING (domain_id, short_code)
      JOIN custom_domains d ON d.id = m.domain_id
      WHERE m.owner_id = ${ownerId}::uuid AND m.status <> 'DELETED'
        AND a.date BETWEEN ${from}::date AND ${to}::date
      GROUP BY m.domain_id, m.short_code, m.destination_url, d.owner_id, d.hostname
      ORDER BY clicks DESC, m.short_code LIMIT ${limit}`;
  }
}

/** The owner is always part of the filter, even for a single link. */
function inScope({ ownerId, key }: AnalyticsScope): Prisma.Sql {
  const owner = Prisma.sql`m.owner_id = ${ownerId}::uuid`;
  return key
    ? Prisma.sql`${owner} AND m.domain_id = ${key.domainId}::uuid AND m.short_code = ${key.shortCode}`
    : owner;
}
