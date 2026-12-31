import path from "node:path";
import { config } from "dotenv";
import { createDatabase, PLATFORM_DOMAIN_ID, type PrismaClient } from "../src";

const DEMO_USER_ID = "00000000-0000-7000-8000-0000000000a1";
const DEMO_DOMAIN_ID = "00000000-0000-7000-8000-0000000000d1";
const DAY_MS = 86_400_000;

/** Development data. Safe to run repeatedly. */
export async function seed(db: PrismaClient): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.user.upsert({
      where: { id: DEMO_USER_ID },
      update: {},
      // "!" is not a valid hash, so nobody can log in as this user.
      create: { id: DEMO_USER_ID, email: "demo@example.com", passwordHash: "!" },
    });
    await tx.customDomain.upsert({
      where: { id: DEMO_DOMAIN_ID },
      update: {},
      create: {
        id: DEMO_DOMAIN_ID,
        ownerId: DEMO_USER_ID,
        hostname: "links.example.com",
        verifiedAt: new Date(),
      },
    });
    await tx.urlMapping.createMany({
      skipDuplicates: true,
      data: [
        { domainId: PLATFORM_DOMAIN_ID, shortCode: "docs", destinationUrl: "https://www.postgresql.org/docs/" },
        // Same code on another domain: allowed by the composite primary key.
        { domainId: DEMO_DOMAIN_ID, shortCode: "docs", destinationUrl: "https://www.prisma.io/docs" },
        {
          domainId: PLATFORM_DOMAIN_ID,
          shortCode: "overdue",
          destinationUrl: "https://example.com/",
          expiresAt: new Date(Date.now() - DAY_MS),
        },
      ].map((url) => ({ ...url, ownerId: DEMO_USER_ID })),
    });
    const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    await tx.urlAnalytics.createMany({
      skipDuplicates: true,
      data: Array.from({ length: 7 }, (_, daysAgo) => ({
        domainId: PLATFORM_DOMAIN_ID,
        shortCode: "docs",
        date: new Date(today - daysAgo * DAY_MS),
        clickCount: BigInt(10 * (daysAgo + 1)),
      })),
    });
  });
}

async function main(): Promise<void> {
  const root = path.join(__dirname, "../../..");
  config({ path: [path.join(root, ".env.local"), path.join(root, ".env")], quiet: true });
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to seed production");
  const db = createDatabase({ connectionString: process.env.DATABASE_URL ?? "" });
  try {
    await seed(db);
    console.log("Seed complete");
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
