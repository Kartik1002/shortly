import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { PrismaClient } from "./generated/prisma/client";

export interface DatabaseOptions {
  /** Neon: use the pooled ("-pooler") connection string. */
  connectionString: string;
  /** Maximum connections held by this process. */
  poolMax?: number;
  /** How long a request may wait for a connection before failing. */
  connectionTimeoutMs?: number;
  /** Receives the pool, for hosts that must manage its idle connections. */
  onPool?: (pool: Pool) => void;
}

/**
 * Creates the client and its connection pool. Call once per process and share
 * the result. Call `$disconnect()` on shutdown to close the pool.
 */
export function createDatabase({
  connectionString,
  poolMax = 10,
  connectionTimeoutMs = 5_000,
  onPool,
}: DatabaseOptions): PrismaClient {
  if (!connectionString) throw new Error("A database connection string is required");
  if (!Number.isInteger(poolMax) || poolMax < 1) {
    throw new Error("poolMax must be a positive integer");
  }
  const pool = new Pool({
    connectionString,
    max: poolMax,
    connectionTimeoutMillis: connectionTimeoutMs,
  });
  onPool?.(pool);
  return new PrismaClient({ adapter: new PrismaPg(pool, { disposeExternalPool: true }) });
}
