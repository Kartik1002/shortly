import path from "node:path";
import { config as loadEnvFile } from "dotenv";
import { createApplication } from "./app";
import { loadConfig } from "./config/env";

const root = path.join(__dirname, "../..");
loadEnvFile({ path: [path.join(root, ".env.local"), path.join(root, ".env")], quiet: true });

const config = loadConfig(process.env);
const app = createApplication(config);
const server = app.http.listen(config.PORT, (error) => {
  if (error) throw error;
  app.logger.info({ port: config.PORT, redis: Boolean(config.REDIS_URL) }, "Server started");
});

const SHUTDOWN_TIMEOUT_MS = 10_000;
let stopping = false;

/** Finish current requests first, then close the connections they need. */
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  app.logger.info({ signal }, "Shutting down");
  app.drain();
  setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
  server.close(() => {
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
