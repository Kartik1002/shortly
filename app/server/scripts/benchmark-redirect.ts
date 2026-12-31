/**
 * Compares redirects with and without Redis on temporary local servers.
 * Usage: npm run build && npm run bench -- <path-to-k6>
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import path from "node:path";
import { PLATFORM_DOMAIN_ID } from "@shortly/database";
import { Redis } from "ioredis";
import { Client } from "pg";
import { runPrisma, startTemporaryPostgres } from "../../../packages/database/test/temporary-postgres";
import { startTemporaryRedis } from "../../../test/temporary-redis";

const LINKS = 100_000;
const POOL_MAX = 10;
const DURATION = "15s";
const WARM_UP = "10s";
const RUNS = 3;
const PORT = 3457;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const root = path.join(__dirname, "../../..");
const k6 = process.argv[2] ?? "k6";

interface Scenario {
  name: string;
  redis: boolean;
  traffic: "normal" | "hot";
  vus: number;
  /** How many of the links receive visits. */
  visited: number;
}
const POPULAR = 5_000;
const scenarios: Scenario[] = [10, 50, 200].flatMap((vus) => [
  { name: `PostgreSQL only, ${vus} VUs`, redis: false, traffic: "normal" as const, vus, visited: POPULAR },
  { name: `Redis + PostgreSQL, ${vus} VUs`, redis: true, traffic: "normal" as const, vus, visited: POPULAR },
]);
scenarios.push(
  { name: "PostgreSQL only, all links, 50 VUs", redis: false, traffic: "normal", vus: 50, visited: LINKS },
  { name: "Redis + PostgreSQL, all links, 50 VUs", redis: true, traffic: "normal", vus: 50, visited: LINKS },
  { name: "PostgreSQL only, hot link, 50 VUs", redis: false, traffic: "hot", vus: 50, visited: POPULAR },
  { name: "Redis + PostgreSQL, hot link, 50 VUs", redis: true, traffic: "hot", vus: 50, visited: POPULAR },
);

async function main(): Promise<void> {
  const postgres = await startTemporaryPostgres();
  const redisServer = await startTemporaryRedis();
  const db = new Client(postgres.url);
  const redis = new Redis(redisServer.url);
  const results: Record<string, string | number>[] = [];
  try {
    runPrisma(["migrate", "deploy"], postgres.url);
    await db.connect();
    await db.query("INSERT INTO users (id, email, password_hash) VALUES ($1, 'bench@example.com', '!')", [PLATFORM_DOMAIN_ID]);
    await db.query(
      `INSERT INTO url_mappings (domain_id, short_code, destination_url, owner_id)
       SELECT $1, 'b' || lpad(i::text, 6, '0'), 'https://example.com/articles/' || i, $1
       FROM generate_series(0, ${LINKS - 1}) i ORDER BY md5(i::text)`,
      [PLATFORM_DOMAIN_ID],
    );
    await db.query("VACUUM ANALYZE");

    for (let run = 1; run <= RUNS; run++) {
      for (const scenario of scenarios) {
        await redis.flushall();
        const server = await startServer(postgres.url, scenario.redis ? redisServer.url : "");
        try {
          runK6(scenario, WARM_UP);
          const [readsBefore, hitsBefore] = [await linkReads(db), await redisHits(redis)];
          const metrics = runK6(scenario, DURATION);
          await new Promise((resolve) => setTimeout(resolve, 1_500)); // Statistics lag slightly.
          const [readsAfter, hitsAfter] = [await linkReads(db), await redisHits(redis)];
          const duration = metrics.http_req_duration;
          const row = {
            scenario: scenario.name,
            run,
            rps: Math.round(metrics.http_reqs.rate),
            p50: round(duration.med),
            p95: round(duration["p(95)"]),
            p99: round(duration["p(99)"]),
            errorPercent: round(100 * (1 - metrics.checks.value)),
            requests: metrics.http_reqs.count,
            databaseReads: readsAfter - readsBefore,
            redisHitPercent: scenario.redis
              ? round((100 * (hitsAfter - hitsBefore)) / metrics.http_reqs.count)
              : "-",
          };
          results.push(row);
          console.log(JSON.stringify(row));
        } finally {
          server.kill();
        }
      }
    }

    const environment = {
      date: new Date().toISOString(),
      cpu: cpus()[0]?.model.trim(),
      logicalCpus: cpus().length,
      memoryGb: round(totalmem() / 2 ** 30),
      node: process.version,
      postgres: (await db.query("SHOW server_version")).rows[0].server_version,
      redisCompatible: /redis_version:(\S+)/.exec(await redis.info("server"))?.[1],
      links: LINKS, poolMax: POOL_MAX, duration: DURATION, warmUp: WARM_UP,
    };
    const directory = path.join(root, "docs/evidence");
    mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `${environment.date.slice(0, 10)}-redirect-benchmark.json`);
    writeFileSync(file, `${JSON.stringify({ environment, results }, null, 2)}\n`);
    console.log(`Saved ${file}`);
  } finally {
    redis.disconnect();
    await db.end();
    await redisServer.stop();
    await postgres.stop();
  }
}

/** Runs the production build in its own process, like a real deployment. */
async function startServer(databaseUrl: string, redisUrl: string) {
  const server = spawn(process.execPath, [path.join(root, "app/server/dist/main.js")], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      LOG_LEVEL: "error",
      PORT: String(PORT),
      DATABASE_URL: databaseUrl,
      DATABASE_POOL_MAX: String(POOL_MAX),
      REDIS_URL: redisUrl,
      JWT_SECRET: "benchmark-only-secret-not-used-anywhere-else",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    const ready = await fetch(`${BASE_URL}/health/ready`).then((r) => r.ok, () => false);
    if (ready) return server;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  server.kill();
  throw new Error("The server did not become ready");
}

function runK6({ vus, traffic, visited }: Scenario, duration: string) {
  const summary = path.join(root, "node_modules/.cache-k6-summary.json");
  const env = { BASE_URL, CODES: visited, VUS: vus, TRAFFIC: traffic, DURATION: duration };
  const args = ["run", "--quiet", "--summary-export", summary];
  for (const [name, value] of Object.entries(env)) args.push("-e", `${name}=${value}`);
  const result = spawnSync(k6, [...args, path.join(root, "load-tests/redirect.js")], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`k6 failed: ${result.error ?? result.stderr}`);
  return JSON.parse(readFileSync(summary, "utf8")).metrics;
}

/** Rows fetched from url_mappings through its primary key. */
async function linkReads(db: Client): Promise<number> {
  const { rows } = await db.query(
    "SELECT idx_scan FROM pg_stat_user_indexes WHERE indexrelname = 'url_mappings_pkey'",
  );
  return Number(rows[0].idx_scan);
}

/**
 * Redis hits so far. Only hits are used: the GET inside the write script counts
 * every miss a second time, so hits / (hits + misses) would be far too low.
 */
async function redisHits(redis: Redis): Promise<number> {
  return Number(/keyspace_hits:(\d+)/.exec(await redis.info("stats"))?.[1] ?? 0);
}

const round = (value: number) => Math.round(value * 100) / 100;

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
