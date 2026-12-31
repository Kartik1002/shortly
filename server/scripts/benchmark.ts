/**
 * Runs the k6 tests with and without the URL cache on temporary local servers.
 * Usage: npm run build:server && npm run bench -- <path-to-k6>
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import path from "node:path";
import { PLATFORM_DOMAIN_ID, PrismaClickEventRepository, createDatabase } from "@shortly/database";
import { Redis } from "ioredis";
import { Client } from "pg";
import { pino } from "pino";
import { runPrisma, startTemporaryPostgres } from "../../packages/database/test/temporary-postgres";
import { startTemporaryRedis } from "../../test/temporary-redis";
import { signAccessToken } from "../src/modules/auth/access-token";
import { CLICK_STREAM, ClickWorker, createClickEvent } from "../src/modules/clicks";

const LINKS = 100_000;
const POPULAR = 5_000;
const POOL_MAX = 10;
const DURATION = "15s";
const WARM_UP = "10s";
const RUNS = 3;
const PORT = 3457;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const JWT_SECRET = "benchmark-only-secret-not-used-anywhere-else";
const root = path.join(__dirname, "../..");
const k6 = process.argv[2] ?? "k6";

const TESTS = [
  { file: "redirect.js", vus: 10 },
  { file: "redirect.js", vus: 50 },
  { file: "concurrent.js", vus: 200 },
  { file: "hot-url.js", vus: 50 },
  { file: "read-heavy.js", vus: 50 },
  { file: "create-url.js", vus: 20 },
];

async function main(): Promise<void> {
  const postgres = await startTemporaryPostgres([
    "shared_preload_libraries=pg_stat_statements", "pg_stat_statements.track=top",
  ]);
  const redisServer = await startTemporaryRedis();
  const db = new Client(postgres.url);
  const redis = new Redis(redisServer.url);
  const results: Record<string, string | number | null>[] = [];
  try {
    runPrisma(["migrate", "deploy"], postgres.url);
    await db.connect();
    await db.query("CREATE EXTENSION pg_stat_statements");
    await db.query("INSERT INTO users (id, email, password_hash) VALUES ($1, 'bench@example.com', '!')", [PLATFORM_DOMAIN_ID]);
    await db.query(
      `INSERT INTO url_mappings (domain_id, short_code, destination_url, owner_id)
       SELECT $1, 'b' || lpad(i::text, 6, '0'), 'https://example.com/articles/' || i, $1
       FROM generate_series(0, ${LINKS - 1}) i ORDER BY md5(i::text)`,
      [PLATFORM_DOMAIN_ID],
    );
    await db.query("VACUUM ANALYZE");

    for (let run = 1; run <= RUNS; run++) {
      for (const test of TESTS) {
        // Alternating the order spreads effects such as a warming laptop.
        for (const cache of run % 2 ? [false, true] : [true, false]) {
          await redis.flushall();
          await db.query("CHECKPOINT");
          const backgroundCpuPercent = await cpuPercent(3_000);
          const server = await startServer(postgres.url, redisServer.url, cache);
          try {
            runK6(test, WARM_UP);
            await db.query("SELECT pg_stat_statements_reset()");
            const hitsBefore = await redisHits(redis);
            const metrics = runK6(test, DURATION);
            const hits = (await redisHits(redis)) - hitsBefore;
            const { rows } = await db.query(
              `SELECT coalesce(sum(calls), 0)::int AS calls FROM pg_stat_statements
               WHERE query NOT LIKE '%pg_stat_statements%'`,
            );
            const duration = metrics.http_req_duration;
            const requests: number = metrics.http_reqs.count;
            const redirects: number = metrics.redirects?.count ?? 0;
            const row = {
              test: test.file, vus: test.vus, scenario: cache ? "B: Redis + PostgreSQL" : "A: PostgreSQL only", run,
              rps: Math.round(metrics.http_reqs.rate),
              p50: round(duration.med), p95: round(duration["p(95)"]), p99: round(duration["p(99)"]),
              errorPercent: round(100 * (1 - metrics.checks.value)),
              requests, redirects, backgroundCpuPercent,
              databaseQueries: rows[0].calls,
              // Each API request also reads its rate-limit bucket, which Redis
              // counts as a hit. Redirects have no bucket.
              cacheHitPercent: cache && redirects ? round((100 * (hits - (requests - redirects))) / redirects) : null,
            };
            results.push(row);
            console.log(JSON.stringify(row));
          } finally {
            server.kill();
            await new Promise((resolve) => server.once("exit", resolve));
          }
        }
      }
    }

    const worker = await measureWorker(postgres.url, redis);
    console.log(JSON.stringify(worker));
    const environment = {
      date: new Date().toISOString(),
      cpu: cpus()[0]?.model.trim(),
      logicalCpus: cpus().length,
      memoryGb: round(totalmem() / 2 ** 30),
      node: process.version,
      postgres: (await db.query("SHOW server_version")).rows[0].server_version,
      redisCompatible: /redis_version:(\S+)/.exec(await redis.info("server"))?.[1],
      k6: spawnSync(k6, ["version"], { encoding: "utf8" }).stdout.trim(),
      links: LINKS, visitedLinks: POPULAR, poolMax: POOL_MAX, duration: DURATION, warmUp: WARM_UP,
    };
    const directory = path.join(root, "docs/evidence");
    mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `${environment.date.slice(0, 10)}-load-tests.json`);
    writeFileSync(file, `${JSON.stringify({ environment, results, worker }, null, 2)}\n`);
    console.log(`Saved ${file}`);
  } finally {
    redis.disconnect();
    await db.end();
    await redisServer.stop();
    await postgres.stop();
  }
}

/** How fast one worker empties a full stream. No other load at the same time. */
async function measureWorker(databaseUrl: string, redis: Redis) {
  const EVENTS = 100_000;
  await redis.flushall();
  for (let sent = 0; sent < EVENTS; sent += 1_000) {
    const pipeline = redis.pipeline();
    for (let i = 0; i < 1_000; i++) {
      const shortCode = `b${String(Math.floor(POPULAR * Math.random() ** 3)).padStart(6, "0")}`;
      const event = createClickEvent({ domainId: PLATFORM_DOMAIN_ID, shortCode }, { userAgent: "", referrer: "" });
      pipeline.xadd(CLICK_STREAM, "*", "event", JSON.stringify(event));
    }
    await pipeline.exec();
  }
  const database = createDatabase({ connectionString: databaseUrl, poolMax: 3 });
  const worker = new ClickWorker({
    redis, events: new PrismaClickEventRepository(database), isDatabaseUp: async () => true,
    logger: pino({ level: "error" }), consumer: "benchmark",
  });
  await worker.createGroup();
  const started = performance.now();
  while ((await redis.xlen(CLICK_STREAM)) > 0) await worker.runOnce();
  const seconds = (performance.now() - started) / 1_000;
  const stored = await database.clickEvent.count();
  await database.$disconnect();
  return { events: EVENTS, stored, seconds: round(seconds), eventsPerSecond: Math.round(EVENTS / seconds) };
}

/** Runs the production build in its own process, like a real deployment. */
async function startServer(databaseUrl: string, redisUrl: string, cache: boolean) {
  const server = spawn(process.execPath, [path.join(root, "server/dist/main.js")], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      LOG_LEVEL: "error",
      PORT: String(PORT),
      DATABASE_URL: databaseUrl,
      DATABASE_POOL_MAX: String(POOL_MAX),
      REDIS_URL: redisUrl,
      URL_CACHE_ENABLED: String(cache),
      RATE_LIMIT_PRO: "1000000000",
      JWT_SECRET,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    const ready = await fetch(`${BASE_URL}/ready`).then((r) => r.ok, () => false);
    if (ready) return server;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  server.kill();
  throw new Error("The server did not become ready");
}

function runK6({ file, vus }: (typeof TESTS)[number], duration: string) {
  const summary = path.join(tmpdir(), "shortly-k6-summary.json");
  const env = {
    BASE_URL, CODES: POPULAR, VUS: vus, DURATION: duration,
    TOKEN: signAccessToken({ id: PLATFORM_DOMAIN_ID, plan: "PRO" }, JWT_SECRET),
  };
  const args = ["run", "--quiet", "--summary-export", summary];
  for (const [name, value] of Object.entries(env)) args.push("-e", `${name}=${value}`);
  const result = spawnSync(k6, [...args, path.join(root, "load-tests", file)], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`k6 failed: ${result.error ?? result.stderr}`);
  return JSON.parse(readFileSync(summary, "utf8")).metrics;
}

/** CPU used by the whole computer while the benchmark itself is idle. */
async function cpuPercent(ms: number): Promise<number> {
  const read = () =>
    cpus().reduce(
      (sum, { times }) => {
        const total = times.user + times.nice + times.sys + times.idle + times.irq;
        return { idle: sum.idle + times.idle, total: sum.total + total };
      },
      { idle: 0, total: 0 },
    );
  const before = read();
  await new Promise((resolve) => setTimeout(resolve, ms));
  const after = read();
  return Math.round(100 * (1 - (after.idle - before.idle) / (after.total - before.total)));
}

async function redisHits(redis: Redis): Promise<number> {
  return Number(/keyspace_hits:(\d+)/.exec(await redis.info("stats"))?.[1] ?? 0);
}

const round = (value: number) => Math.round(value * 100) / 100;

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
