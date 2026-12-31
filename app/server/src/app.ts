import {
  createDatabase,
  type DatabaseOptions,
  PrismaCustomDomainRepository,
  PrismaUrlMappingRepository,
} from "@shortly/database";
import express, { type Express } from "express";
import { type Logger, pino } from "pino";
import { pinoHttp } from "pino-http";
import type { Config } from "./config/env";
import { authenticate } from "./middleware/authenticate";
import { errorHandler, notFoundHandler } from "./middleware/error-handler";
import { healthRoutes } from "./modules/health/health.routes";
import { redirectRoutes } from "./modules/redirect/redirect.routes";
import { RedirectService } from "./modules/redirect/redirect.service";
import { SecureRandomBase62Generator } from "./modules/short-code";
import { CachedUrlLookup, noUrlCache, RedisUrlCache } from "./modules/url-cache";
import { DomainResolver } from "./modules/urls/domain-resolver";
import { urlRoutes } from "./modules/urls/url.routes";
import { UrlService } from "./modules/urls/url.service";
import { createCacheRedis } from "./shared/redis";

export interface Application {
  http: Express;
  logger: Logger;
  close(): Promise<void>;
}

export function createApplication(
  config: Config,
  options: Pick<DatabaseOptions, "onPool"> = {},
): Application {
  const logger = pino({ level: config.LOG_LEVEL });
  const db = createDatabase({
    connectionString: config.DATABASE_URL,
    poolMax: config.DATABASE_POOL_MAX,
    ...options,
  });
  const urls = new PrismaUrlMappingRepository(db);
  const domains = new PrismaCustomDomainRepository(db);
  const domainResolver = new DomainResolver(domains, config.PLATFORM_HOSTNAMES);

  const redis = config.REDIS_URL
    ? createCacheRedis(config.REDIS_URL, config.REDIS_TIMEOUT_MS, logger)
    : undefined;
  const cache = redis
    ? new RedisUrlCache(redis, {
        ttlSeconds: config.CACHE_TTL_SECONDS,
        negativeTtlSeconds: config.CACHE_NEGATIVE_TTL_SECONDS,
        onError: (err, operation) => logger.debug({ err, operation }, "Cache operation failed"),
      })
    : noUrlCache;
  const lookup = new CachedUrlLookup(cache, async (key) => {
    const target = await urls.findRedirectTarget(key);
    return target && { ...target, expiresAt: target.expiresAt?.getTime() ?? null };
  });

  const urlService = new UrlService({
    urls,
    domains,
    domainResolver,
    generator: new SecureRandomBase62Generator(),
    invalidate: (key, version) => lookup.invalidate(key, version),
    publicBaseUrl: config.PUBLIC_BASE_URL,
  });

  const http = express();
  http.disable("x-powered-by");
  http.use(
    pinoHttp({
      logger,
      // Headers are left out because they contain access tokens.
      serializers: {
        req: ({ id, method, url }) => ({ id, method, url }),
        res: ({ statusCode }) => ({ statusCode }),
      },
    }),
  );
  http.use("/health", healthRoutes(() => db.$queryRaw`SELECT 1`));
  http.use(
    "/api/v1/urls",
    authenticate(config.JWT_SECRET),
    express.json({ limit: "16kb" }),
    urlRoutes(urlService),
  );
  http.use(redirectRoutes(new RedirectService(domainResolver, lookup)));
  http.use(notFoundHandler);
  http.use(errorHandler);

  return {
    http,
    logger,
    async close() {
      redis?.disconnect();
      await db.$disconnect();
    },
  };
}
