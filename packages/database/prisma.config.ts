import path from "node:path";
import { config } from "dotenv";
import { defineConfig } from "prisma/config";

config({ path: path.join(__dirname, "../../.env"), quiet: true });

// Migrations need a direct connection: they use session-level advisory locks,
// which do not work through Neon's transaction-mode pooler.
// The value may be missing, because `prisma generate` needs no database.
const url = process.env.DIRECT_URL;

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  ...(url ? { datasource: { url } } : {}),
});
