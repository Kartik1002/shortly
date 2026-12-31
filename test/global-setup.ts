import {
  runPrisma,
  startTemporaryPostgres,
  type TemporaryPostgres,
} from "../packages/database/test/temporary-postgres";
import { startTemporaryRedis, type TemporaryRedis } from "./temporary-redis";

declare global {
  var temporaryPostgres: TemporaryPostgres | undefined;
  var temporaryRedis: TemporaryRedis | undefined;
}

export default async function globalSetup(): Promise<void> {
  // Only TEST_* variables are honoured, never the real ones: tests delete data.
  if (!process.env.TEST_DATABASE_URL) {
    globalThis.temporaryPostgres = await startTemporaryPostgres();
    process.env.TEST_DATABASE_URL = globalThis.temporaryPostgres.url;
  }
  if (!process.env.TEST_REDIS_URL) {
    globalThis.temporaryRedis = await startTemporaryRedis();
    process.env.TEST_REDIS_URL = globalThis.temporaryRedis.url;
  }
  runPrisma(["migrate", "deploy"], process.env.TEST_DATABASE_URL);
}
