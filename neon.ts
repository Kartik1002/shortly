import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  auth: false,
  functions: {
    api: {
      name: "Shortly API",
      source: "./app/server/neon/api.mts",
      env: {
        JWT_SECRET: { value: process.env.JWT_SECRET, required: true },
        // Neon has no Redis. Without a URL, redirects read PostgreSQL.
        REDIS_URL: { value: process.env.REDIS_URL, required: false },
      },
    },
  },
  // New development branches delete themselves after a week.
  branch: (branch) => (!branch.isDefault && !branch.exists ? { ttl: "7d" } : {}),
});
