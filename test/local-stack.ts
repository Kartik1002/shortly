/**
 * Runs the built app with temporary databases: PostgreSQL, Redis, the API, the
 * worker and the website. No Docker needed. All data is gone after stopping.
 * Usage: npm run demo
 */
import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import { runPrisma, startTemporaryPostgres } from "../packages/database/test/temporary-postgres";
import { startTemporaryRedis } from "./temporary-redis";

const root = path.join(__dirname, "..");
const API = "http://localhost:3000";
const WEB = "http://localhost:3001";

async function main(): Promise<void> {
  const [postgres, redis] = await Promise.all([startTemporaryPostgres(), startTemporaryRedis()]);
  const children: ChildProcess[] = [];
  let stopping = false;
  const stop = async (code: number) => {
    if (stopping) return;
    stopping = true;
    children.forEach((child) => child.kill());
    await redis.stop();
    await postgres.stop();
    process.exit(code);
  };
  process.once("SIGINT", () => void stop(0));
  process.once("SIGTERM", () => void stop(0));

  try {
    runPrisma(["migrate", "deploy"], postgres.url);
    const env = {
      ...process.env,
      LOG_LEVEL: process.env.LOG_LEVEL ?? "warn",
      PORT: "3000",
      DATABASE_URL: postgres.url,
      REDIS_URL: redis.url,
      JWT_SECRET: "local-demo-secret-that-protects-nothing",
      PUBLIC_BASE_URL: API,
      PLATFORM_HOSTNAMES: "localhost",
      // Browser tests register many accounts from one address.
      RATE_LIMIT_AUTH: "200",
    };
    const start = (args: string[], cwd = root) => {
      const child = spawn(process.execPath, args, { cwd, env, stdio: "inherit" });
      child.once("exit", (code) => {
        if (!stopping) console.error(`${args[0]} stopped unexpectedly (${code})`);
        void stop(1);
      });
      children.push(child);
    };
    start(["server/dist/main.js"]);
    start(["server/dist/worker.js"]);
    start([require.resolve("next/dist/bin/next"), "start", "-p", "3001"], path.join(root, "client"));
    await waitFor(`${API}/ready`);
    await waitFor(WEB);
    console.log(`\nWebsite: ${WEB}\nAPI:     ${API}\nPress Ctrl+C to stop.\n`);
  } catch (error) {
    console.error(error);
    await stop(1);
  }
}

async function waitFor(url: string): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await fetch(url).then((response) => response.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${url} did not start`);
}

void main();
