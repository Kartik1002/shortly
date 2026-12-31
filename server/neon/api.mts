import { functionBaseUrl } from "@neon/env";
import { attachDatabasePool } from "@neon/functions";
import { createApplication } from "../src/app.js";
import { loadConfig } from "../src/config/env.js";
import { toFetchHandler } from "../src/shared/fetch-adapter.js";

/** Entry point on Neon Functions. Everything else runs the same Express app. */
const baseUrl = functionBaseUrl("api");

const app = createApplication(
  loadConfig({
    NODE_ENV: "production",
    PUBLIC_BASE_URL: baseUrl,
    PLATFORM_HOSTNAMES: new URL(baseUrl).hostname,
    // Every isolate has its own pool, so each one stays small.
    DATABASE_POOL_MAX: "5",
    ...process.env,
  }),
  { onPool: (pool) => attachDatabasePool(pool) },
);

export default { fetch: toFetchHandler(app.http) };
