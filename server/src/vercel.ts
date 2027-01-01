import { attachDatabasePool, waitUntil } from "@vercel/functions";
import { createApplication } from "./app";
import { loadConfig } from "./config/env";
import { vercelDefaults } from "./config/vercel";

/**
 * Entry point on Vercel. There is no permanent process here, so clicks are
 * stored after each response and a daily cron job does the clean-up.
 */
const app = createApplication(loadConfig({ ...vercelDefaults(process.env), ...process.env, NODE_ENV: "production" }), {
  onPool: attachDatabasePool,
  runInBackground: waitUntil,
});

export default app.http;
