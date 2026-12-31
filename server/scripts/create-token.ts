/**
 * Creates a user without a password if needed and prints an access token.
 * For scripts and load tests; people use /api/v1/auth/login.
 * Usage: npm run token -- you@example.com
 */
import path from "node:path";
import { createDatabase } from "@shortly/database";
import { config as loadEnvFile } from "dotenv";
import { loadConfig } from "../src/config/env";
import { signAccessToken } from "../src/modules/auth/access-token";

async function main(): Promise<void> {
  const email = process.argv[2]?.toLowerCase();
  if (!email?.includes("@")) throw new Error("Usage: npm run token -- <email>");
  const root = path.join(__dirname, "../..");
  loadEnvFile({ path: [path.join(root, ".env.local"), path.join(root, ".env")], quiet: true });
  const config = loadConfig(process.env);
  const db = createDatabase({ connectionString: config.DATABASE_URL });
  try {
    // "!" is not a valid password hash, so this account cannot log in later.
    const user = await db.user.upsert({ where: { email }, update: {}, create: { email, passwordHash: "!" } });
    console.log(signAccessToken(user, config.JWT_SECRET));
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
