import { hostname } from "node:os";
import path from "node:path";
import { createDatabase, PrismaClickEventRepository } from "@shortly/database";
import { config as loadEnvFile } from "dotenv";
import { pino } from "pino";
import { loadConfig } from "./config/env";
import { ClickWorker } from "./modules/clicks";
import { cleanUp } from "./modules/maintenance/clean-up";
import { createWorkerRedis } from "./shared/redis";

/** Background process: click events and hourly clean-up. Serves no requests. */
const root = path.join(__dirname, "../..");
loadEnvFile({ path: [path.join(root, ".env.local"), path.join(root, ".env")], quiet: true });

const config = loadConfig(process.env);
if (!config.REDIS_URL) throw new Error("The worker needs REDIS_URL");
const logger = pino({ level: config.LOG_LEVEL, name: "worker" });
const db = createDatabase({ connectionString: config.DATABASE_URL, poolMax: 3 });
const redis = createWorkerRedis(config.REDIS_URL, logger);

const worker = new ClickWorker({
  redis,
  logger,
  events: new PrismaClickEventRepository(db),
  isDatabaseUp: () => db.$queryRaw`SELECT 1`.then(() => true, () => false),
  consumer: `${hostname()}-${process.pid}`,
});

async function runCleanUp(): Promise<void> {
  try {
    logger.info(await cleanUp(db), "Clean-up finished");
  } catch (error) {
    logger.error({ err: error }, "Clean-up failed; trying again in an hour");
  }
}
void runCleanUp();
const cleanUpTimer = setInterval(() => void runCleanUp(), 60 * 60 * 1_000);

function shutdown(signal: string): void {
  logger.info({ signal }, "Stopping after the current batch");
  clearInterval(cleanUpTimer);
  worker.stop();
  // Unfinished messages stay pending, so another worker picks them up.
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

logger.info("Worker started");
void worker.run().then(async () => {
  redis.disconnect();
  await db.$disconnect();
});
