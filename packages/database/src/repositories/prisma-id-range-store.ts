import type { PrismaClient } from "../generated/prisma/client";

/**
 * Reserves blocks of IDs from a counter that only increases.
 *
 * Takes the root client, never a transaction client: if a caller's transaction
 * rolled back after IDs were handed out, the same block would be leased again.
 */
export class PrismaIdRangeStore {
  constructor(
    private readonly db: PrismaClient,
    private readonly counterName: string,
  ) {}

  /** Returns the first ID of a block of `size` IDs. */
  async lease(size: number): Promise<bigint> {
    // One statement is one transaction. The row lock makes concurrent leases
    // queue up, so blocks never overlap.
    const [row] = await this.db.$queryRaw<Array<{ start: bigint }>>`
      INSERT INTO id_range_counters AS c (name, next_id)
      VALUES (${this.counterName}, ${size}::bigint)
      ON CONFLICT (name) DO UPDATE SET next_id = c.next_id + EXCLUDED.next_id
      RETURNING c.next_id - ${size}::bigint AS start`;
    if (!row) throw new Error("ID range lease returned no row");
    return row.start;
  }
}
