/**
 * Captures query plans and index write costs on a temporary local PostgreSQL.
 * Usage: npm run db:explain
 */
import { Client } from "pg";
import { PLATFORM_DOMAIN_ID } from "../src";
import { runPrisma, startTemporaryPostgres } from "../test/temporary-postgres";

const URLS = 500_000;
const OWNERS = 1_000;
const INSERT_ROWS = 50_000;
const RUNS = 3;
const OWNER_ID = "00000000-0000-7000-8000-000000000007";
const KEY = `domain_id = '${PLATFORM_DOMAIN_ID}' AND short_code = 'c000777'`;

async function load(db: Client): Promise<void> {
  await db.query(`
    INSERT INTO users (id, email, password_hash)
    SELECT ('00000000-0000-7000-8000-' || lpad(i::text, 12, '0'))::uuid, 'user' || i || '@example.com', '!'
    FROM generate_series(0, ${OWNERS - 1}) i`);
  // Scattered insert order, like random codes. 10% of URLs have an expiry date.
  await db.query(`
    INSERT INTO url_mappings (domain_id, short_code, destination_url, owner_id, expires_at, created_at)
    SELECT '${PLATFORM_DOMAIN_ID}', 'c' || lpad(i::text, 6, '0'), 'https://example.com/articles/' || i,
           ('00000000-0000-7000-8000-' || lpad((i % ${OWNERS})::text, 12, '0'))::uuid,
           CASE WHEN i % 10 = 0 THEN now() + ((i % 3650) - 5) * interval '1 day' END,
           now() - i * interval '1 minute'
    FROM generate_series(0, ${URLS - 1}) i
    ORDER BY md5(i::text)`);
  await db.query(`
    INSERT INTO url_analytics (domain_id, short_code, date, click_count)
    SELECT '${PLATFORM_DOMAIN_ID}', 'c' || lpad(i::text, 6, '0'), current_date - d, i % 100
    FROM generate_series(0, 1999) i, generate_series(0, 89) d`);
  await db.query(`
    INSERT INTO custom_domains (id, owner_id, hostname)
    SELECT gen_random_uuid(), ('00000000-0000-7000-8000-' || lpad((i % ${OWNERS})::text, 12, '0'))::uuid,
           'd' || i || '.example.com'
    FROM generate_series(0, 4999) i`);
  await db.query("VACUUM ANALYZE");
}

async function explain(db: Client, title: string, sql: string): Promise<void> {
  const run = async () =>
    (await db.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`)).rows;
  await run(); // Warm the cache so plans show in-memory cost.
  console.log(`\n### ${title}\n${sql.trim()}\n`);
  console.log((await run()).map((row) => row["QUERY PLAN"]).join("\n"));
}

async function measureWriteCost(db: Client, title: string, indexes: string[]): Promise<void> {
  const milliseconds: number[] = [];
  const walBytes: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    await db.query("DROP TABLE IF EXISTS write_test");
    await db.query("CREATE TABLE write_test (LIKE url_mappings INCLUDING DEFAULTS)");
    await db.query("INSERT INTO write_test SELECT * FROM url_mappings");
    await db.query("ALTER TABLE write_test ADD PRIMARY KEY (domain_id, short_code)");
    for (const index of indexes) await db.query(`CREATE INDEX ON write_test ${index}`);
    await db.query("CHECKPOINT");

    const before = (await db.query("SELECT pg_current_wal_insert_lsn() AS lsn")).rows[0].lsn;
    const startedAt = performance.now();
    await db.query(`
      INSERT INTO write_test (domain_id, short_code, destination_url, owner_id, expires_at)
      SELECT domain_id, 'n' || short_code, destination_url, owner_id, expires_at
      FROM url_mappings WHERE short_code < 'c${String(INSERT_ROWS).padStart(6, "0")}'
      ORDER BY md5(short_code)`);
    milliseconds.push(performance.now() - startedAt);
    const { rows } = await db.query("SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(), $1) AS bytes", [before]);
    walBytes.push(Number(rows[0].bytes) / INSERT_ROWS);
  }
  const show = (values: number[]) => values.map((value) => value.toFixed(0)).join(" / ");
  console.log(`${title}: ${show(milliseconds)} ms; WAL bytes per row ${show(walBytes)}`);
}

async function main(): Promise<void> {
  const server = await startTemporaryPostgres();
  const db = new Client({ connectionString: server.url });
  try {
    runPrisma(["migrate", "deploy"], server.url);
    await db.connect();
    console.log((await db.query("SELECT version()")).rows[0].version);
    await load(db);

    await explain(db, "Redirect lookup", `SELECT * FROM url_mappings WHERE ${KEY}`);
    const list = (cursor: string) => `
SELECT * FROM url_mappings
WHERE owner_id = '${OWNER_ID}' AND status <> 'DELETED' ${cursor}
ORDER BY created_at DESC, domain_id DESC, short_code DESC
LIMIT 21`;
    await explain(db, "List by owner, first page", list(""));
    const { rows } = await db.query<{ at: string; code: string }>(`
      SELECT created_at::text AS at, short_code AS code FROM url_mappings
      WHERE owner_id = '${OWNER_ID}' ORDER BY created_at DESC OFFSET 400 LIMIT 1`);
    const cursor = rows[0];
    if (!cursor) throw new Error("Not enough data for a deep page");
    await explain(
      db,
      "List by owner, after 400 URLs (cursor)",
      list(`AND (created_at, domain_id, short_code) < ('${cursor.at}', '${PLATFORM_DOMAIN_ID}', '${cursor.code}')`),
    );
    await explain(db, "List by owner, after 400 URLs (OFFSET)", `${list("")} OFFSET 400`);
    await explain(db, "Daily analytics for 30 days", `
SELECT date, click_count FROM url_analytics
WHERE ${KEY} AND date BETWEEN current_date - 29 AND current_date
ORDER BY date`);
    const expired = `
SELECT domain_id, short_code FROM url_mappings
WHERE status = 'ACTIVE' AND expires_at <= now()
ORDER BY expires_at LIMIT 100`;
    await explain(db, "Overdue URLs", expired);
    await explain(db, "Custom domains by owner", `SELECT * FROM custom_domains WHERE owner_id = '${OWNER_ID}'`);

    await db.query("BEGIN");
    await db.query("DROP INDEX url_mappings_owner_id_created_at_idx, url_mappings_active_expires_at_idx");
    await explain(db, "List by owner WITHOUT the index", list(""));
    await explain(db, "Overdue URLs WITHOUT the index", expired);
    await db.query("ROLLBACK");

    console.log("\n### Index sizes");
    const sizes = await db.query(`
      SELECT indexrelname AS index, pg_size_pretty(pg_relation_size(indexrelid)) AS size
      FROM pg_stat_user_indexes WHERE relname = 'url_mappings' ORDER BY 1`);
    console.table(sizes.rows);

    console.log(`\n### Cost of inserting ${INSERT_ROWS} rows into a ${URLS}-row table (${RUNS} runs)`);
    // Page images after a checkpoint would otherwise dominate the WAL volume.
    await db.query("ALTER SYSTEM SET full_page_writes = off");
    await db.query("ALTER SYSTEM SET autovacuum = off");
    await db.query("SELECT pg_reload_conf()");
    const owner = "(owner_id, created_at DESC)";
    const expiry = "(expires_at) WHERE status = 'ACTIVE' AND expires_at IS NOT NULL";
    await measureWriteCost(db, "Primary key only", []);
    await measureWriteCost(db, "+ owner index", [owner]);
    await measureWriteCost(db, "+ partial expiry index", [expiry]);
    await measureWriteCost(db, "+ full expiry index (for comparison)", ["(expires_at)"]);
    await measureWriteCost(db, "Both real indexes", [owner, expiry]);
  } finally {
    await db.end();
    await server.stop();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
