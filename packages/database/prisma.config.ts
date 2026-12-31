import path from "node:path";
import { config } from "dotenv";
import { defineConfig } from "prisma/config";

const root = path.join(__dirname, "../..");
config({ path: [path.join(root, ".env.local"), path.join(root, ".env")], quiet: true });

// Migrations need a direct connection: they use session-level advisory locks,
// which do not work through Neon's transaction-mode pooler.
// The value may be missing, because `prisma generate` needs no database.
const url = process.env.DATABASE_URL_UNPOOLED;

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  ...(url ? { datasource: { url } } : {}),
});
