/** Settings that follow from Vercel's own variables. Explicit values win. */
export function vercelDefaults(env: NodeJS.ProcessEnv): Record<string, string> {
  const { VERCEL_ENV, VERCEL_URL, VERCEL_BRANCH_URL, VERCEL_PROJECT_PRODUCTION_URL } = env;
  const publicHost = VERCEL_ENV === "production" ? VERCEL_PROJECT_PRODUCTION_URL : VERCEL_URL;
  const hosts = [VERCEL_PROJECT_PRODUCTION_URL, VERCEL_BRANCH_URL, VERCEL_URL].filter((host) => host);
  return {
    // Many instances can run at once, so each keeps few connections.
    DATABASE_POOL_MAX: "5",
    // Includes the time to connect, because instances start often.
    REDIS_TIMEOUT_MS: "250",
    // Vercel overwrites X-Forwarded-For, so clients cannot fake it.
    TRUST_PROXY_HOPS: "1",
    ...(publicHost ? { PUBLIC_BASE_URL: `https://${publicHost}` } : {}),
    ...(hosts.length > 0 ? { PLATFORM_HOSTNAMES: hosts.join(",") } : {}),
  };
}
