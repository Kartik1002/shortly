/**
 * Puts failed clicks back into the queue. Run it after fixing the cause.
 * Usage: npm run replay:dead
 */
import path from "node:path";
import { config as loadEnvFile } from "dotenv";
import { Redis } from "ioredis";
import { replayDeadLetters } from "../src/modules/clicks";

const root = path.join(__dirname, "../..");
loadEnvFile({ path: [path.join(root, ".env.local"), path.join(root, ".env")], quiet: true });

async function main(): Promise<void> {
  if (!process.env.REDIS_URL) throw new Error("REDIS_URL is not set");
  const redis = new Redis(process.env.REDIS_URL);
  try {
    console.log(`Requeued ${await replayDeadLetters(redis)} events`);
  } finally {
    redis.disconnect();
  }
}
main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
