import { runPrisma, startTemporaryPostgres, type TemporaryPostgres } from "./temporary-postgres";

declare global {
  var temporaryPostgres: TemporaryPostgres | undefined;
}

export default async function globalSetup(): Promise<void> {
  // Only TEST_DATABASE_URL is honoured, never DATABASE_URL: tests delete data.
  if (!process.env.TEST_DATABASE_URL) {
    globalThis.temporaryPostgres = await startTemporaryPostgres();
    process.env.TEST_DATABASE_URL = globalThis.temporaryPostgres.url;
  }
  runPrisma(["migrate", "deploy"], process.env.TEST_DATABASE_URL);
}
