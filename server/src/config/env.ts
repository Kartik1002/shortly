import { z } from "zod";

const hostnames = z
  .string()
  .transform((value) => value.split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));

const origins = z
  .string()
  .transform((value) => value.split(",").map((origin) => origin.trim()).filter(Boolean))
  .pipe(z.array(z.url().refine((url) => new URL(url).origin === url, "must be an origin without a path")));

const perMinute = (fallback: number) => z.coerce.number().int().positive().default(fallback);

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
  /** "false" keeps Redis for clicks and rate limits but reads links from PostgreSQL. */
  URL_CACHE_ENABLED: z.stringbool().default(true),
  CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  CACHE_NEGATIVE_TTL_SECONDS: z.coerce.number().int().positive().default(30),
  JWT_SECRET: z.string().min(32, "must be at least 32 characters"),
  /** Protects the daily maintenance route, which does not exist without it. */
  CRON_SECRET: z.preprocess((value) => (value === "" ? undefined : value), z.string().min(16).optional()),
  /** Websites that may call the API from a browser. Not needed behind the Next.js proxy. */
  CORS_ORIGINS: origins.default([]),
  /**
   * How many trusted proxies stand in front. Too high, and clients can fake
   * their IP address. Too low, and all of them share the proxy's.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  /** API requests per minute. */
  RATE_LIMIT_ANONYMOUS: perMinute(60),
  RATE_LIMIT_FREE: perMinute(120),
  RATE_LIMIT_PRO: perMinute(1_200),
  /** Password checks per minute and IP address; also per account and 15 minutes. */
  RATE_LIMIT_AUTH: perMinute(10),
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
