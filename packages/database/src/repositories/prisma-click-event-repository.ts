import type { PrismaClient } from "../generated/prisma/client";
import type { ClickEventRepository, NewClickEvent } from "./interfaces";

export class PrismaClickEventRepository implements ClickEventRepository {
  constructor(private readonly db: PrismaClient) {}

  async record(events: readonly NewClickEvent[]): Promise<number> {
    // One statement, so the events and the totals commit together or not at
    // all. Totals are built only from rows that were really inserted, which is
    // what makes a redelivered event harmless. Sorting makes concurrent workers
    // lock rows in the same order.
    const [row] = await this.db.$queryRaw<Array<{ inserted: number }>>`
      WITH new_events AS (
        INSERT INTO click_events (id, domain_id, short_code, occurred_at, referrer, device_type)
        SELECT id, "domainId", "shortCode", "occurredAt", referrer, "deviceType"
        FROM jsonb_to_recordset(${JSON.stringify(events)}::jsonb) AS e(
          id uuid, "domainId" uuid, "shortCode" text, "occurredAt" timestamptz,
          referrer text, "deviceType" text)
        ORDER BY id
        ON CONFLICT (id) DO NOTHING
        RETURNING domain_id, short_code, (occurred_at AT TIME ZONE 'UTC')::date AS date,
                  referrer, device_type
      ), daily AS (
        INSERT INTO url_analytics AS a (domain_id, short_code, date, click_count)
        SELECT domain_id, short_code, date, count(*)
        FROM new_events GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
        ON CONFLICT (domain_id, short_code, date) DO UPDATE
          SET click_count = a.click_count + EXCLUDED.click_count, updated_at = now()
      ), breakdown AS (
        INSERT INTO click_breakdowns AS b (domain_id, short_code, date, dimension, value, click_count)
        SELECT domain_id, short_code, date, d.dimension, d.value, count(*)
        FROM new_events
        CROSS JOIN LATERAL (VALUES
          ('device', device_type), ('referrer', coalesce(referrer, 'direct'))) AS d(dimension, value)
        GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 4, 5
        ON CONFLICT (domain_id, short_code, date, dimension, value) DO UPDATE
          SET click_count = b.click_count + EXCLUDED.click_count
      )
      SELECT count(*)::int AS inserted FROM new_events`;
    return row?.inserted ?? 0;
  }
}
