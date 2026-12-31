import { z } from "zod";

const hostnames = z
  .string()
  .transform((value) => value.split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));

// An empty assignment in a .env file (`REDIS_URL=`) means "not set".
const optionalUrl = z.preprocess((value) => (value === "" ? undefined : value), z.url().optional());

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(0).max(65_535).default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.url(),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  /** Optional: without it, redirects read PostgreSQL directly. */
  REDIS_URL: optionalUrl,
  REDIS_TIMEOUT_MS: z.coerce.number().int().positive().default(100),
  CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  CACHE_NEGATIVE_TTL_SECONDS: z.coerce.number().int().positive().default(30),
  JWT_SECRET: z.string().min(32, "must be at least 32 characters"),
  /** Hostnames that serve Shortly's own short links. */
  PLATFORM_HOSTNAMES: hostnames.default(["localhost", "127.0.0.1"]),
  /** Used to build short links on the platform domain. */
  PUBLIC_BASE_URL: z.url().default("http://localhost:3000"),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = schema.safeParse(env);
  // Names and reasons only: values may be secrets.
  if (!result.success) throw new Error(`Invalid configuration\n${z.prettifyError(result.error)}`);
  return result.data;
}
